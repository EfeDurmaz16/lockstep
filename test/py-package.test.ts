import { spawn, spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { asyncClientClassName, clientClassName, surfacePlanFromFiles } from "../src/legacy-emit/plan.js";
import { operationRef } from "../src/ir.js";
import { runPython } from "./helpers/legacy/harness.js";
import { pythonPackageDrift } from "../src/publish.js";
import { linkPythonSdk, stripPythonLiterals } from "../src/py-sdk/linker.js";
import { pythonBrand } from "../src/py-sdk/brand.js";
import { pythonEntryInDir, pythonEntryOf, pythonEntryPath } from "../src/py-sdk/entry.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";

const harborSpec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const harbor = parseOpenApi("harbor", harborSpec);
const harborFiles = generateSurfaces(harbor).files;
const pkg = "src/harbor";

// A body field named like a method local (OpenAI's uploads.add_part takes `data`) and a nullable
// union body (the repo's union-body fixture) are the shapes that broke strict mode outside Harbor.
const shadowSpec = `openapi: 3.1.0
info: { title: Shadow, version: 1.0.0 }
servers: [{ url: "http://127.0.0.1:1" }]
paths:
  /uploads/{upload_id}/parts:
    post:
      operationId: addUploadPart
      tags: [uploads]
      parameters: [{ name: upload_id, in: path, required: true, schema: { type: string } }]
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema: { type: object, required: [data], properties: { data: { type: string, format: binary } } }
      responses:
        "200": { description: ok, content: { application/json: { schema: { type: object, required: [id], properties: { id: { type: string } } } } } }
  /sessions:
    post:
      operationId: createSession
      tags: [sessions]
      requestBody:
        required: true
        content:
          application/json:
            schema: { type: object, required: [token, data], properties: { token: { type: string }, data: { type: string } } }
      responses:
        "200": { description: ok, content: { application/json: { schema: { type: object, properties: { token: { type: string }, data: { type: string } } } } } }
`;

function kitDir(files: Record<string, string> = harborFiles): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-pypkg-"));
  writeGenerated(dir, files);
  return dir;
}

/** Run Python with the SDK's runtime dependencies, importing the package from `src/`. */
function python(dir: string, code: string, options: { floor?: string; env?: NodeJS.ProcessEnv; extra?: string[] } = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const script = join(dir, "_probe_pkg.py");
  writeFileSync(script, `import json, sys\nsys.path.insert(0, ${JSON.stringify(join(dir, "src"))})\n${code}\n`);
  const args = ["run", "--python", options.floor ?? "3.9", "--with", "typing-extensions", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", ...(options.extra ?? []), "python", script];
  return new Promise((resolvePromise, reject) => {
    const child = spawn("uv", args, { cwd: dir, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...options.env } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("python timed out"));
    }, 60_000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolvePromise({ status, stdout, stderr });
    });
  });
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

describe("python package linker", () => {
  it("imports a lower-layer name at runtime and an upper-layer name only for type checking", () => {
    const linked = linkPythonSdk([
      { module: "_types", code: "class Base:\n    pass" },
      { module: "resources/things", code: "class Things(Base):\n    def __init__(self, client: Client) -> None:\n        self._client = client" },
      { module: "_client", code: "class Client:\n    things: Things" },
    ], { layers: ["_types", "resources/*", "_client"] });
    const things = linked.modules["resources/things.py"] ?? "";
    expect(things).toContain("from .._types import Base");
    expect(things).toMatch(/if TYPE_CHECKING:\n {4}from \.\._client import Client/);
    expect(linked.modules["_client.py"]).toContain("from .resources.things import Things");
    expect(linked.singleFile).toContain("class Things(Base):");
  });

  it("does not import a name that appears only inside a docstring or comment", () => {
    const linked = linkPythonSdk([
      { module: "_types", code: "class Upload:\n    pass" },
      { module: "_client", code: "def f() -> None:\n    \"\"\"Takes an Upload.\"\"\"\n    # Upload again\n    return None" },
    ], { layers: ["_types", "_client"] });
    expect(linked.modules["_client.py"]).not.toContain("import Upload");
    expect(stripPythonLiterals('x = f"{Upload(a)}" + "Upload"')).toContain("Upload(a)");
  });

  it("lists a private module's helpers in __all__, so strict checkers do not call them dead", () => {
    const linked = linkPythonSdk([
      { module: "_utils", code: "def _used() -> int:\n    return 1\n\n\ndef _spare() -> int:\n    return 2" },
      { module: "resources/things", code: "class Things:\n    pass\n\n\nclass _ThingsOperations:\n    pass\n\n\ndef _local() -> int:\n    return _used()" },
      { module: "_client", code: "class Client(_ThingsOperations):\n    things: Things" },
    ], { layers: ["_utils", "resources/*", "_client"] });
    // A helper library module exports all of itself, including a helper this API never calls.
    expect(linked.modules["_utils.py"]).toContain('__all__ = [\n    "_used",\n    "_spare",\n]');
    // A public module keeps its public names and adds only the private names others import.
    expect(linked.modules["resources/things.py"]).toContain('__all__ = [\n    "Things",\n    "_ThingsOperations",\n]');
    expect(linked.singleFile).not.toContain("__all__");
    // A dunder is listed when another module imports it; a module with nothing to list gets none.
    expect(harborFiles[`${pkg}/_version.py`]).toContain('__all__ = [\n    "__title__",\n    "__version__",\n]');
    for (const [file, text] of Object.entries(harborFiles)) expect(text, file).not.toMatch(/__all__ = \[\s*\]/);
  });

  it("refuses a module path Python cannot import, instead of emitting a SyntaxError", () => {
    expect(() => linkPythonSdk([
      { module: "resources/import", code: "class ImportResource:\n    pass" },
    ], { layers: ["resources/*"] })).toThrow(/resources\/import cannot be imported: "import" is a keyword/);
  });

  it("refuses two modules defining the same name, which the single file would silently merge", () => {
    expect(() => linkPythonSdk([
      { module: "_types", code: "X = 1" },
      { module: "_client", code: "X = 2" },
    ], { layers: ["_types", "_client"] })).toThrow(/X is defined in both/);
  });
});

describe("generated python package", () => {
  it("ships a module layout, not one file", () => {
    for (const file of ["__init__.py", "_client.py", "_base_client.py", "_exceptions.py", "_types.py", "_version.py", "py.typed", "types/__init__.py", "resources/__init__.py", "resources/customers.py", "resources/orders.py"]) {
      expect(harborFiles[`${pkg}/${file}`], file).toBeDefined();
    }
    expect(harborFiles[`${pkg}/_client.py`]).toContain(`class ${clientClassName(harbor)}(SyncAPIClient):`);
    expect(harborFiles[`${pkg}/_client.py`]).toContain(`class ${asyncClientClassName(harbor)}(AsyncAPIClient):`);
    expect(harborFiles[`${pkg}/resources/customers.py`]).toContain("class CustomersResource:");
    // The single-file build carries the same classes for tools that load one module.
    expect(pythonPackageDrift(kitDir(), pkg)).toEqual([]);
  });

  it("reports a package that drifted from its single-file build", () => {
    const files = { ...harborFiles };
    files[`${pkg}/resources/customers.py`] = `${files[`${pkg}/resources/customers.py`]}\n\nclass HandEdited:\n    pass\n`;
    expect(pythonPackageDrift(kitDir(files), pkg)).toEqual([expect.stringMatching(/resources\/customers\.py:HandEdited/)]);
  });

  it("carries the customer's brand and never the generator's", () => {
    for (const [file, text] of Object.entries(harborFiles)) {
      if (!file.startsWith(`${pkg}/`)) continue;
      expect(text, file).not.toMatch(/lockstep/i);
    }
    expect(harborFiles[`${pkg}/_constants.py`]).toContain('_TOKEN_ENV = "HARBOR_API_KEY"');
    expect(harborFiles[`${pkg}/_constants.py`]).toContain('_BASE_URL_ENV = "HARBOR_BASE_URL"');
    expect(harborFiles[`${pkg}/_constants.py`]).toContain('_USER_AGENT = "Harbor/Python " + __version__');
  });

  it("reads the credential variable lockstep.yaml names, and refuses the harness variable", () => {
    const named = generateSurfaces(harbor, { tokenEnv: "HARBOR_SECRET" }).files[`${pkg}/_constants.py`];
    expect(named).toContain('_TOKEN_ENV = "HARBOR_SECRET"');
    const harness = generateSurfaces(harbor, { tokenEnv: "LOCKSTEP_TOKEN" }).files[`${pkg}/_constants.py`];
    expect(harness).toContain('_TOKEN_ENV = "HARBOR_API_KEY"');
    // The prefix is the kit identity's (src/client/identity.ts), the one every surface reads: digits first get API_.
    const digits = parseOpenApi("3d.yaml", "openapi: 3.0.0\ninfo: { title: 3D Prints, version: '1' }\npaths: {}\n");
    const digitFiles = generateSurfaces(digits).files;
    const constants = Object.keys(digitFiles).find((name) => name.endsWith("/_constants.py"))!;
    expect(digitFiles[constants]).toContain('_TOKEN_ENV = "API_3D_PRINTS_API_KEY"');
    expect(pythonBrand({ importName: "x", distribution: "x", version: "1.0.0", defaultBaseUrl: "", clientClassName: "AcmeClient", tokenEnv: "ACME_API_KEY", baseUrlEnv: "ACME_BASE_URL", envPrefix: "ACME" }).userAgentName).toBe("Acme");
    expect(() => pythonBrand({ importName: "x", distribution: "x", version: "1.0.0", defaultBaseUrl: "", clientClassName: "AcmeClient", tokenEnv: "LOCKSTEP_TOKEN", baseUrlEnv: "ACME_BASE_URL", envPrefix: "ACME" })).toThrow(/LOCKSTEP_TOKEN/);
  });

  it("points check at the package entry", () => {
    expect(pythonEntryOf(harborFiles)).toBe(`${pkg}/__init__.py`);
    expect(pythonEntryOf({ "sdk.py": "" })).toBe("sdk.py");
    // The behavior suites pick the shipped package the same way from a folder on disk.
    expect(pythonEntryInDir(kitDir())).toMatch(/\/src\/harbor\/__init__\.py$/);
    expect(pythonEntryInDir(kitDir({ "sdk.py": "" }))).toMatch(/\/sdk\.py$/);
  });

  it("matches HTTP through the package with sdk.py deleted, sync and async", async () => {
    const dir = kitDir();
    rmSync(join(dir, "sdk.py"));
    const server = await startReferenceServer(harbor);
    try {
      const list = harbor.resources.flatMap((resource) => resource.operations).find((op) => op.id === "listCustomers");
      if (!list) throw new Error("harbor has no listCustomers");
      const steps = [{ name: "list", operationId: operationRef(harbor, list), args: {} }];
      const surfacePlan = surfacePlanFromFiles(harbor, harborFiles);
      for (const className of [clientClassName(harbor), asyncClientClassName(harbor)]) {
        for (const target of ["generated-semantic", "adapter"] as const) {
          const observed = await runPython(pythonEntryPath(dir, harborFiles), className, harbor, steps, { baseUrl: server.url, token: server.token, target, surfacePlan });
          expect(observed.map((row) => [row.ok, row.status, row.error]), `${className} ${target}`).toEqual([[true, 200, undefined]]);
        }
      }
    } finally {
      await server.close();
    }
  }, 60_000);

  for (const floor of ["3.9", "3.13"]) {
    it(`imports cleanly on Python ${floor}, keeping old direct raw calls working`, async () => {
      const dir = kitDir();
      const result = await python(dir, `
import harbor
client = harbor.HarborClient("http://127.0.0.1:1", "t")
public = [name for name in dir(client) if not name.startswith("_")]
print(json.dumps({
    "version": harbor.__version__,
    "camel": [name for name in public if any(c.isupper() for c in name)],
    "legacy": callable(client.listCustomers),
    "star_shadows_builtin": "TimeoutError" in harbor.__all__,
    "timeout_is_connection": issubclass(harbor.ApiTimeoutError, harbor.ApiConnectionError),
}))
`, { floor });
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ version: "0.1.0", camel: [], legacy: true, star_shadows_builtin: false, timeout_is_connection: true });
    }, 90_000);
  }

  it("imports a package whose resources are named after Python keywords", async () => {
    const op = (tag: string) => `  /${tag}:\n    get:\n      operationId: list_${tag}\n      tags: [${tag}]\n      responses:\n        "200": { description: ok, content: { application/json: { schema: { type: array, items: { type: object } } } } }\n`;
    const keywords = ["import", "class", "async", "global", "lambda", "match"];
    const spec = `openapi: 3.1.0\ninfo: { title: Ledger, version: 1.0.0 }\nservers: [{ url: "http://127.0.0.1:1" }]\npaths:\n${keywords.map(op).join("")}`;
    const files = generateSurfaces(parseOpenApi("ledger", spec)).files;
    expect(Object.keys(files).filter((name) => name.startsWith("src/ledger/resources/")).sort()).toEqual([
      "src/ledger/resources/__init__.py", ...keywords.map((word) => `src/ledger/resources/${word}_.py`).sort(),
    ]);
    const dir = kitDir(files);
    rmSync(join(dir, "sdk.py"));
    const result = await python(dir, `
import ledger
client = ledger.LedgerClient("http://127.0.0.1:1", "t")
print(json.dumps(sorted(type(getattr(client, name + "_")).__name__ for name in ${JSON.stringify(keywords)})))
`);
    expect(result.stderr).not.toMatch(/Traceback|SyntaxError/);
    expect(JSON.parse(result.stdout)).toEqual(["AsyncResource", "ClassResource", "GlobalResource", "ImportResource", "LambdaResource", "MatchResource"]);
  }, 90_000);

  it("keeps with_options and copy callable when resources are named after them", async () => {
    const op = (tag: string) => `  /${tag}:\n    get:\n      operationId: list_${tag}\n      tags: [${tag}]\n      responses:\n        "200": { description: ok, content: { application/json: { schema: { type: array, items: { type: object } } } } }\n`;
    const spec = `openapi: 3.1.0\ninfo: { title: Hostile, version: 1.0.0 }\nservers: [{ url: "http://127.0.0.1:1" }]\npaths:\n${["copy", "with_options"].map(op).join("")}`;
    const dir = kitDir(generateSurfaces(parseOpenApi("hostile", spec)).files);
    const result = await python(dir, `
import hostile
client = hostile.HostileClient("http://127.0.0.1:1", "t")
print(json.dumps({
    "with_options": client.with_options(timeout=3.0).timeout,
    "copy": client.copy(timeout=4.0).timeout,
    "resources": sorted(type(getattr(client, name)).__name__ for name in ("copy_2", "with_options_2")),
}))
`);
    expect(result.stderr).not.toMatch(/Traceback/);
    expect(JSON.parse(result.stdout)).toEqual({ with_options: 3, copy: 4, resources: ["Copy2Resource", "WithOptions2Resource"] });
  }, 90_000);

  it("passes mypy --strict on the generated package", async () => {
    const dir = kitDir();
    const result = spawnSync("uv", ["run", "--python", "3.9", "--with", "mypy==1.18.2", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", "--with", "typing-extensions", "mypy", "--strict", "--python-version", "3.9", "-p", "harbor"], { cwd: join(dir, "src"), encoding: "utf8" });
    expect(result.stdout + result.stderr).toContain("Success: no issues found");
  }, 180_000);

  it("passes pyright strict under the pyproject config it ships", () => {
    const dir = kitDir();
    const pyproject = harborFiles["pyproject.toml"] ?? "";
    expect(pyproject).toMatch(/\[tool\.pyright\]\ninclude = \["src\/harbor"\]\ntypeCheckingMode = "strict"\npythonVersion = "3\.9"/);
    // The only relaxations are the two hand-maintained SDKs make; anything else would hide a defect.
    expect([...pyproject.matchAll(/^(report\w+) = false$/gm)].map((match) => match[1])).toEqual(["reportPrivateUsage", "reportImportCycles"]);
    const interpreter = spawnSync("uv", ["run", "--python", "3.9", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", "--with", "typing-extensions", "python", "-c", "import sys; print(sys.executable)"], { cwd: dir, encoding: "utf8" });
    const executable = interpreter.stdout.trim();
    expect(executable, interpreter.stderr).not.toBe("");
    const result = spawnSync(resolve("node_modules/.bin/pyright"), ["--pythonpath", executable], { cwd: dir, encoding: "utf8" });
    expect(result.stdout.trim().split("\n").filter((line) => / - error: /.test(line)).slice(0, 10)).toEqual([]);
    expect(result.stdout).toContain("0 errors");
  }, 180_000);


  it("passes pyright strict when a parameter shares a name with a method local, and on a nullable union body", () => {
    const kits = {
      shadow: generateSurfaces(parseOpenApi("shadow", shadowSpec)).files,
      union: generateSurfaces(parseOpenApi("union-body", readFileSync(resolve("test/fixtures/union-body.yaml"), "utf8"))).files,
    };
    for (const [name, files] of Object.entries(kits)) {
      for (const [file, text] of Object.entries(files)) {
        if (/^src\/.+\.py$/.test(file)) expect(text, `${name} ${file}`).not.toContain("_body_present = ");
      }
      const dir = kitDir(files);
      // Run in the kit folder, as the Harbor check does: uv installs the kit's dependencies into its .venv.
      const interpreter = spawnSync("uv", ["run", "--python", "3.9", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", "--with", "typing-extensions", "python", "-c", "import sys; print(sys.executable)"], { cwd: dir, encoding: "utf8" });
      const executable = interpreter.stdout.trim();
      expect(executable, interpreter.stderr).not.toBe("");
      const result = spawnSync(resolve("node_modules/.bin/pyright"), ["--pythonpath", executable], { cwd: dir, encoding: "utf8" });
      expect(result.stdout.trim().split("\n").filter((line) => / - error: /.test(line)).slice(0, 10), name).toEqual([]);
      expect(result.stdout, name).toContain("0 errors");
    }
  }, 180_000);

  it("passes a body field named token through with_raw_response unchanged", async () => {
    const dir = kitDir(generateSurfaces(parseOpenApi("shadow", shadowSpec)).files);
    const bodies: string[] = [];
    const server = await listen((req, res) => {
      let text = "";
      req.on("data", (chunk) => { text += chunk; });
      req.on("end", () => {
        bodies.push(text);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(text || "{}");
      });
    });
    try {
      const result = await python(dir, `
import shadow
client = shadow.ShadowClient(${JSON.stringify(server.url)}, "k")
wrapped = client.with_raw_response.sessions.create(token="tok_1", data="d")
print(json.dumps({"data": wrapped.data, "status": wrapped.response.status_code}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ data: { token: "tok_1", data: "d" }, status: 200 });
      expect(bodies.map((body) => JSON.parse(body) as unknown)).toEqual([{ token: "tok_1", data: "d" }]);
    } finally {
      await server.close();
    }
  }, 90_000);
});

describe("generated python docstrings", () => {
  it("name the exceptions a method raises, from its declared error statuses", () => {
    const spec = JSON.stringify({
      openapi: "3.0.3", info: { title: "Things", version: "1" }, servers: [{ url: "https://things.example" }],
      paths: {
        "/things/{id}": {
          get: {
            operationId: "getThing", summary: "Fetch a thing",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } }, "404": { description: "missing" }, "429": { description: "slow" }, "500": { description: "broke" }, "503": { description: "down" } },
          },
        },
      },
    });
    const files = generateSurfaces(parseOpenApi("things", spec)).files;
    const module = files["src/things/resources/things.py"] ?? "";
    const doc = /def get\(self, id: str[^\n]*\n {8}"""([\s\S]*?)"""/.exec(module)?.[1] ?? "";
    expect(doc).toContain([
      "        Raises:",
      "            NotFoundError: the server answered 404.",
      "            RateLimitError: the server answered 429.",
      "            InternalServerError: the server answered 500 or 503.",
      "            ApiError: any other error status. .status_code, .message and .request_id say which.",
      "            ApiConnectionError: no response arrived. ApiTimeoutError when the timeout passed.",
    ].join("\n"));
    // Raises comes before Example, and every class it names is importable from the package.
    expect(doc.indexOf("Raises:")).toBeLessThan(doc.indexOf("Example:"));
    const exported = files["src/things/__init__.py"] ?? "";
    for (const name of doc.match(/\b\w+Error\b/g) ?? []) expect(exported, name).toContain(`${name} as ${name}`);
  });
});

describe("generated python runtime", () => {
  it("says what went wrong in str(error): status, server message, request id", async () => {
    const dir = kitDir();
    const server = await listen((_req, res) => {
      res.writeHead(404, { "content-type": "application/json", "x-request-id": "req_123" });
      res.end(JSON.stringify({ error: { message: "No such customer: missing", code: "resource_missing" } }));
    });
    try {
      const result = await python(dir, `
import harbor
client = harbor.HarborClient(${JSON.stringify(server.url)}, "t")
try:
    client.customers.get("missing")
except harbor.NotFoundError as error:
    print(json.dumps({"str": str(error), "message": error.message, "status_code": error.status_code, "has_response": error.response is not None}))
try:
    harbor.HarborClient("http://127.0.0.1:1", "", max_retries=0).customers.get("x")
except harbor.AuthProviderError as error:
    print(json.dumps({"str": str(error)}))
`);
      const [notFound, missing] = result.stdout.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(notFound).toEqual({ str: "Error code: 404 - No such customer: missing (request id req_123)", message: "Error code: 404 - No such customer: missing (request id req_123)", status_code: 404, has_response: true });
      expect(String(missing?.str)).toContain("HARBOR_API_KEY");
    } finally {
      await server.close();
    }
  }, 90_000);

  it("does not sleep through a Retry-After above the cap, and obeys x-should-retry", async () => {
    const dir = kitDir();
    const hits: string[] = [];
    const server = await listen((req, res) => {
      hits.push(req.url ?? "");
      if ((req.url ?? "").includes("slow")) {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "3600" });
        res.end(JSON.stringify({ error: { message: "slow down" } }));
        return;
      }
      res.writeHead(500, { "content-type": "application/json", "x-should-retry": "false" });
      res.end(JSON.stringify({ error: { message: "do not retry" } }));
    });
    try {
      const result = await python(dir, `
import harbor
slept = []
client = harbor.HarborClient(${JSON.stringify(server.url)}, "t", max_retries=2, sleep=slept.append)
out = {}
try:
    client.customers.get("slow")
except harbor.RateLimitError as error:
    out["retry_after"] = error.retry_after
    out["retry_after_ms"] = error.retry_after_ms
try:
    client.customers.get("hint")
except harbor.InternalServerError as error:
    out["hint_status"] = error.status
out["slept"] = slept
print(json.dumps(out))
`);
      // Seconds, like timeout and every other duration the SDK takes; the millisecond value sits beside it.
      expect(JSON.parse(result.stdout)).toEqual({ retry_after: 3600, retry_after_ms: 3_600_000, hint_status: 500, slept: [] });
      expect(hits.filter((url) => url.includes("slow"))).toHaveLength(1);
      expect(hits.filter((url) => url.includes("hint"))).toHaveLength(1);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("keeps an error intact through copy and pickle, for task queues and multiprocessing", async () => {
    const dir = kitDir();
    const server = await listen((_req, res) => {
      res.writeHead(404, { "content-type": "application/json", "x-request-id": "req_9" });
      res.end(JSON.stringify({ error: { message: "x" } }));
    });
    try {
      const result = await python(dir, `
import copy, pickle, harbor
try:
    harbor.HarborClient(${JSON.stringify(server.url)}, "t").customers.get("missing")
except harbor.NotFoundError as error:
    original = error
def row(error):
    return {"type": type(error).__name__, "str": str(error), "status": error.status_code, "request_id": error.request_id, "has_response": error.response is not None}
timeout = pickle.loads(pickle.dumps(harbor.ApiTimeoutError(ValueError("slow"))))
print(json.dumps({"copy": row(copy.copy(original)), "pickle": row(pickle.loads(pickle.dumps(original))), "timeout": str(timeout)}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      const expected = { type: "NotFoundError", str: "Error code: 404 - x (request id req_9)", status: 404, request_id: "req_9", has_response: true };
      expect(JSON.parse(result.stdout)).toEqual({ copy: expected, pickle: expected, timeout: "Request timed out." });
    } finally {
      await server.close();
    }
  }, 90_000);

  it("refuses an empty or dot path parameter, and drops the body headers when a redirect drops the body", async () => {
    const spec = `openapi: 3.1.0
info: { title: Items, version: 1.0.0 }
servers: [{ url: "http://127.0.0.1:1" }]
paths:
  /items:
    post:
      operationId: createItem
      tags: [items]
      requestBody: { required: true, content: { application/json: { schema: { type: object, required: [name], properties: { name: { type: string } } } } } }
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object } } } } }
  /items/{id}:
    get:
      operationId: getItem
      tags: [items]
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object } } } } }
`;
    const dir = kitDir(generateSurfaces(parseOpenApi("items", spec)).files);
    const seen: Array<{ method: string; url: string; type: string }> = [];
    const server = await listen((req, res) => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", type: String(req.headers["content-type"] ?? "") });
      req.resume();
      if (req.method === "POST") {
        res.writeHead(302, { location: "/items/landing" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    try {
      const result = await python(dir, `
import items
client = items.ItemsClient(${JSON.stringify(server.url)}, "t")
out = {"created": client.items.create(name="x"), "dotted": client.items.get("a.b")}
for value in ("", ".", ".."):
    try:
        client.items.get(value)
        out[repr(value)] = "sent"
    except ValueError as error:
        out[repr(value)] = str(error)
print(json.dumps(out))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({
        created: { ok: true },
        dotted: { ok: true },
        "''": "path parameter id cannot be ''",
        "'.'": "path parameter id cannot be '.'",
        "'..'": "path parameter id cannot be '..'",
      });
      expect(seen).toEqual([
        { method: "POST", url: "/items", type: "application/json" },
        { method: "GET", url: "/items/landing", type: "" },
        { method: "GET", url: "/items/a.b", type: "" },
      ]);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("sends its own user agent and accepts an httpx.Timeout", async () => {
    const dir = kitDir();
    const agents: string[] = [];
    const server = await listen((req, res) => {
      agents.push(String(req.headers["user-agent"] ?? ""));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
    });
    try {
      const result = await python(dir, `
import httpx, harbor
client = harbor.HarborClient(${JSON.stringify(server.url)}, "t", timeout=httpx.Timeout(5.0, connect=1.0))
print(json.dumps(client.customers.list()))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual([]);
      expect(agents).toEqual(["Harbor/Python 0.1.0"]);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("derives a client with with_options without changing or closing the original", async () => {
    const dir = kitDir();
    const seen: Array<{ agent: string; extra: string }> = [];
    const server = await listen((req, res) => {
      seen.push({ agent: String(req.headers["user-agent"] ?? ""), extra: String(req.headers["x-extra"] ?? "") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
    });
    try {
      const result = await python(dir, `
import harbor
client = harbor.HarborClient(${JSON.stringify(server.url)}, "t", timeout=30.0)
quick = client.with_options(timeout=5.0, headers={"x-extra": "1"})
quick.customers.list()
quick.close()
client.customers.list()
print(json.dumps({"original": client.timeout, "copy": quick.timeout, "alias": harbor.HarborClient.copy is harbor.HarborClient.with_options}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ original: 30, copy: 5, alias: true });
      expect(seen.map((row) => row.extra)).toEqual(["1", ""]);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("logs requests under the package logger with the credential redacted", async () => {
    const dir = kitDir();
    const server = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
    });
    try {
      const result = await python(dir, `
import io, logging, harbor
buffer = io.StringIO()
handler = logging.StreamHandler(buffer)
logging.getLogger().addHandler(handler)
logging.getLogger().setLevel(logging.DEBUG)
harbor.HarborClient(${JSON.stringify(server.url)}, "sk_live_should_not_log").customers.list()
lines = [line for line in buffer.getvalue().splitlines() if line.startswith("harbor:")]
print(json.dumps({"lines": lines, "leak": "sk_live_should_not_log" in buffer.getvalue()}))
`);
      const body = JSON.parse(result.stdout) as { lines: string[]; leak: boolean };
      expect(body.leak).toBe(false);
      expect(body.lines).toEqual([expect.stringMatching(/^harbor: GET http:\/\/127\.0\.0\.1:\d+\/v1\/customers -> 200$/)]);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("decodes an event-stream body on a kit with no stream operations instead of raising NameError", async () => {
    const dir = kitDir();
    const server = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"id": "c1"}\n\n');
    });
    try {
      const result = await python(dir, `
import harbor
print(json.dumps(harbor.HarborClient(${JSON.stringify(server.url)}, "t").raw.listCustomers()))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual([{ id: "c1" }]);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("returns bytes for a binary response instead of failing to decode it", async () => {
    const spec = `openapi: 3.1.0
info: { title: Files, version: 1.0.0 }
servers: [{ url: "http://127.0.0.1:1" }]
paths:
  /files/{id}/content:
    get:
      operationId: downloadFile
      tags: [files]
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "200":
          description: file bytes
          content:
            application/octet-stream:
              schema: { type: string, format: binary }
`;
    const ir = parseOpenApi("files", spec);
    const files = generateSurfaces(ir).files;
    const resource = Object.entries(files).find(([name]) => /^src\/files\/resources\/.+\.py$/.test(name) && !name.endsWith("__init__.py"))?.[1] ?? "";
    expect(resource).toMatch(/def downloadFile\([^)]*\) -> bytes:/);
    const dir = kitDir(files);
    const payload = Buffer.from([0, 255, 1, 128, 10]);
    // The declared media type decides the decode, not the label a server or proxy puts on the body.
    const cases: Record<string, { type?: string; body: Buffer }> = {
      octet: { type: "application/octet-stream", body: payload },
      empty: { type: "application/octet-stream", body: Buffer.alloc(0) },
      text: { type: "text/plain", body: payload },
      csv: { type: "text/csv", body: Buffer.from("a,b\n1,2\n") },
      json: { type: "application/json", body: Buffer.from('{"a": 1}') },
      jsonl: { type: "application/jsonl", body: payload },
      unlabeled: { body: payload },
    };
    const server = await listen((req, res) => {
      const chosen = cases[(req.url ?? "").split("/")[2] ?? ""] ?? cases.octet!;
      res.writeHead(200, chosen.type ? { "content-type": chosen.type } : {});
      res.end(chosen.body);
    });
    try {
      const result = await python(dir, `
import asyncio, files
names = ${JSON.stringify(Object.keys(cases))}
client = files.FilesClient(${JSON.stringify(server.url)})
aclient = files.AsyncFilesClient(${JSON.stringify(server.url)})
def row(data):
    return {"type": type(data).__name__, "bytes": list(data) if isinstance(data, bytes) else repr(data)}
async def run_async():
    return {name: row(await aclient.files.download_content(name)) for name in names}
print(json.dumps({
    "raw": row(client.raw.downloadFile("octet")),
    "sync": {name: row(client.files.download_content(name)) for name in names},
    "async": asyncio.run(run_async()),
}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      const expected = Object.fromEntries(Object.entries(cases).map(([name, row]) => [name, { type: "bytes", bytes: [...row.body] }]));
      expect(JSON.parse(result.stdout)).toEqual({ raw: { type: "bytes", bytes: [...payload] }, sync: expected, async: expected });
    } finally {
      await server.close();
    }
  }, 90_000);

  it("walks a has_more list past page one through the last row's id, sync and async", async () => {
    // Trimmed from Resend's GET /domains: has_more plus an id cursor, no cursor field in the page.
    const spec = `openapi: 3.1.0
info: { title: Mail, version: 1.0.0 }
servers: [{ url: "http://127.0.0.1:1" }]
paths:
  /domains:
    get:
      operationId: listDomains
      tags: [domains]
      parameters:
        - { name: limit, in: query, schema: { type: integer } }
        - { name: after, in: query, schema: { type: string } }
        - { name: before, in: query, schema: { type: string } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [object, has_more, data]
                properties:
                  object: { type: string }
                  has_more: { type: boolean }
                  data: { type: array, items: { type: object, properties: { id: { type: string }, name: { type: string } } } }
`;
    const ir = parseOpenApi("mail", spec);
    const list = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "listDomains");
    expect(list?.pagination).toMatchObject({ style: "cursor", param: "after" });
    expect(list?.pagination?.cursorPath).toBeUndefined();
    const dir = kitDir(generateSurfaces(ir).files);
    rmSync(join(dir, "sdk.py"));
    const ids = ["d_1", "d_2", "d_3", "d_4", "d_5"];
    const seen: string[] = [];
    const server = await listen((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      seen.push(url.search);
      const limit = Number(url.searchParams.get("limit") ?? "2");
      const after = url.searchParams.get("after");
      const start = after ? ids.indexOf(after) + 1 : 0;
      const noIds = url.searchParams.get("before") === "noid";
      const data = ids.slice(start, start + limit).map((id) => (noIds ? { name: id } : { id, name: id }));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", has_more: start + limit < ids.length, data }));
    });
    try {
      const result = await python(dir, `
import asyncio, mail
client = mail.MailClient(${JSON.stringify(server.url)}, "k")
aclient = mail.AsyncMailClient(${JSON.stringify(server.url)}, "k")
async def walk():
    return [row["id"] async for row in aclient.domains.paginate({"limit": 2})]
out = {
    "list_all": [row["id"] for row in client.domains.list_all({"limit": 2})],
    "paginate": [row["id"] for row in client.domains.paginate({"limit": 2})],
    "async": asyncio.run(walk()),
}
try:
    client.domains.list_all({"limit": 2, "before": "noid"})
    out["no_id"] = "no error"
except mail.PaginationError as error:
    out["no_id"] = str(error)
print(json.dumps(out))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({
        list_all: ids,
        paginate: ids,
        async: ids,
        no_id: "the page says has_more but names no cursor, and its last row has no id",
      });
      // Three pages per walk, and the last page's has_more: false ends it without a fourth call.
      expect(seen.slice(0, 3)).toEqual(["?limit=2", "?limit=2&after=d_2", "?limit=2&after=d_4"]);
      expect(seen).toHaveLength(10);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("answers JSON from the plain method of an operation that also streams, and streams from .stream()", async () => {
    // Trimmed from OpenAI's POST /chat/completions: 200 declares application/json and text/event-stream.
    const event = { type: "object", properties: { id: { type: "string" }, delta: { type: "string" } } };
    const spec = JSON.stringify({
      openapi: "3.1.0", info: { title: "Chat", version: "1" }, servers: [{ url: "http://127.0.0.1:1" }],
      paths: {
        "/chat/completions": {
          post: {
            operationId: "createChatCompletion", tags: ["chat"],
            requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["model"], properties: { model: { type: "string" }, stream: { type: "boolean" } } } } } },
            responses: { "200": { description: "ok", content: {
              "application/json": { schema: { type: "object", required: ["id"], properties: { id: { type: "string" }, content: { type: "string" } } } },
              "text/event-stream": { schema: event },
            } } },
          },
        },
        "/events": {
          get: { operationId: "listEvents", tags: ["events"], responses: { "200": { description: "ok", content: { "text/event-stream": { schema: event } } } } },
        },
      },
    });
    const ir = parseOpenApi("chat", spec);
    const ops = ir.resources.flatMap((resource) => resource.operations);
    expect(ops.find((op) => op.id === "createChatCompletion")).toMatchObject({ stream: true, streamJson: true });
    expect(ops.find((op) => op.id === "listEvents")?.streamJson).toBeUndefined();
    const files = generateSurfaces(ir).files;
    const chat = files["src/chat/resources/chat_completions.py"] ?? "";
    expect(chat).toMatch(/def create\([^\n]*\) -> ChatCompletionsCreateResponse:/);
    expect(chat).not.toMatch(/def create\([^\n]*\) -> list\[object\]:/);
    const dir = kitDir(files);
    rmSync(join(dir, "sdk.py"));
    const accepts: string[] = [];
    const server = await listen((req, res) => {
      const accept = String(req.headers.accept ?? "");
      accepts.push(accept);
      if (accept.includes("text/event-stream")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end('data: {"id": "c1", "delta": "hel"}\n\ndata: {"id": "c1", "delta": "lo"}\n\n');
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "c1", content: "hello" }));
    });
    try {
      const result = await python(dir, `
import asyncio, chat
client = chat.ChatClient(${JSON.stringify(server.url)}, "k")
aclient = chat.AsyncChatClient(${JSON.stringify(server.url)}, "k")
out = {"sync": client.chat_completions.create(model="m")}
with client.chat_completions.stream(model="m", stream=True) as events:
    out["stream"] = [event["delta"] for event in events]
async def run():
    return await aclient.chat_completions.create(model="m")
out["async"] = asyncio.run(run())
print(json.dumps(out))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ sync: { id: "c1", content: "hello" }, stream: ["hel", "lo"], async: { id: "c1", content: "hello" } });
      expect(accepts).toEqual(["application/json", "text/event-stream", "application/json"]);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("documents resource methods with an example", () => {
    const customers = harborFiles[`${pkg}/resources/customers.py`] ?? "";
    expect(customers).toContain(">>> from harbor import HarborClient");
    expect(customers).toMatch(/>>> client\.customers\.get\("[^"]+"\)/);
    // An await is not valid at the top of a doctest: the async example runs a coroutine.
    expect(customers).toMatch(/>>> async def main\(\) -> None:\n {12}\.\.\. {5}client = AsyncHarborClient\(\)\n {12}\.\.\. {5}await client\.customers\.get\("[^"]+"\)\n {12}>>> asyncio\.run\(main\(\)\)/);
    expect(customers).not.toMatch(/>>> await /);
    expect(harborFiles[`${pkg}/types/__init__.py`]).toContain("defer_build=True");
  });

  it("type-checks every docstring example under pyright strict, uploads included", () => {
    /** Each Example block as the script a reader would paste: prompts stripped, indentation kept. */
    const exampleScripts = (files: Record<string, string>): string[] => {
      const scripts: string[] = [];
      for (const [file, text] of Object.entries(files)) {
        if (!/^src\/.+\.py$/.test(file)) continue;
        const lines = text.split("\n");
        lines.forEach((line, index) => {
          if (line.trim() !== "Example:") return;
          const body: string[] = [];
          for (const next of lines.slice(index + 1)) {
            const text = next.trimStart();
            if (!text.startsWith(">>> ") && !text.startsWith("... ")) break;
            body.push(text.slice(4));
          }
          scripts.push(`${body.join("\n")}\n`);
        });
      }
      return scripts;
    };
    const kits = { harbor: harborFiles, shadow: generateSurfaces(parseOpenApi("shadow", shadowSpec)).files };
    expect(exampleScripts(kits.shadow).join("\n")).toContain('client.uploads.add_part("upload_1", data=Upload(b"example", "example.bin"))');
    for (const [name, files] of Object.entries(kits)) {
      const dir = kitDir(files);
      const scripts = exampleScripts(files);
      expect(scripts.length, name).toBeGreaterThan(name === "harbor" ? 20 : 3);
      const paths = scripts.map((script, index) => {
        const path = join(dir, `example_${index}.py`);
        writeFileSync(path, script);
        return path;
      });
      const interpreter = spawnSync("uv", ["run", "--python", "3.9", "--with", "httpx", "--with", "pydantic>=2.11,<2.14", "--with", "typing-extensions", "python", "-c", "import sys; print(sys.executable)"], { cwd: dir, encoding: "utf8" });
      const executable = interpreter.stdout.trim();
      expect(executable, interpreter.stderr).not.toBe("");
      const result = spawnSync(resolve("node_modules/.bin/pyright"), ["--pythonpath", executable, ...paths], { cwd: dir, encoding: "utf8" });
      expect(result.stdout.trim().split("\n").filter((line) => / - error: /.test(line)).slice(0, 10), name).toEqual([]);
      expect(result.stdout, name).toContain("0 errors");
    }
  }, 180_000);
});
