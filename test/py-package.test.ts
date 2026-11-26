/**
 * The Python package a kit ships, now from the native pack (design-pr6 6.4 F.2, 6.8). Rewritten from the legacy
 * file: every assertion runs the generated package in a real interpreter, a type checker or over a real socket.
 * The linker, the brand helper and the legacy template's text are gone with their code (6.7); wire behavior they
 * pinned is in runtime/vectors (the classification list is in the flip-py stage report).
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { asyncClientClassName, clientClassName, surfacePlanFromFiles } from "../src/legacy-emit/plan.js";
import { operationRef } from "../src/ir.js";
import { runPython } from "../src/harness.js";
import { pythonEntryInDir, pythonEntryOf, pythonEntryPath } from "../src/emit/python/layout.js";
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

const UV_DEPS = ["--with", "typing-extensions", "--with", "httpx", "--with", "pydantic>=2.11,<2.14"];

/** Run Python with the SDK's runtime dependencies, importing the package from `src/`. */
function python(dir: string, code: string, options: { floor?: string; env?: NodeJS.ProcessEnv; extra?: string[] } = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const script = join(dir, "_probe_pkg.py");
  writeFileSync(script, `import json, sys\nsys.path.insert(0, ${JSON.stringify(join(dir, "src"))})\n${code}\n`);
  const args = ["run", "--no-project", "--python", options.floor ?? "3.9", ...UV_DEPS, ...(options.extra ?? []), "python", script];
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

/** The interpreter uv resolves with the runtime dependencies, for pyright's --pythonpath. */
function interpreterIn(dir: string): string {
  // Run in the kit folder, as the Harbor check does: uv installs the kit's dependencies into its .venv.
  const run = spawnSync("uv", ["run", "--python", "3.9", ...UV_DEPS, "python", "-c", "import sys; print(sys.executable)"], { cwd: dir, encoding: "utf8" });
  const executable = run.stdout.trim();
  expect(executable, run.stderr).not.toBe("");
  return executable;
}

function pyrightErrors(dir: string, extra: string[] = []): { errors: string[]; stdout: string } {
  const result = spawnSync(resolve("node_modules/.bin/pyright"), ["--pythonpath", interpreterIn(dir), ...extra], { cwd: dir, encoding: "utf8" });
  return { errors: result.stdout.trim().split("\n").filter((line) => / - error: /.test(line)).slice(0, 10), stdout: result.stdout };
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

describe("generated python package", () => {
  it("ships a typed module layout with the runtime vendored under it, and both clients import from the root", async () => {
    for (const file of ["__init__.py", "_client.py", "_types.py", "_resource.py", "py.typed", "types/__init__.py", "resources/__init__.py", "resources/customers.py", "resources/orders.py", "_runtime/__init__.py", "_runtime/_constants.py", "_runtime/py.typed", "lib/hooks.py"]) {
      expect(harborFiles[`${pkg}/${file}`], file).toBeDefined();
    }
    const result = await python(kitDir(), `
import harbor
client = harbor.${clientClassName(harbor)}(base_url="http://127.0.0.1:1", api_key="t")
print(json.dumps({
    "sync": harbor.${clientClassName(harbor)}.__module__,
    "async": harbor.${asyncClientClassName(harbor)}.__module__,
    "customers": type(client.customers).__name__,
    "orders": type(client.orders).__name__,
}))
`);
    expect(result.stderr).not.toMatch(/Traceback/);
    expect(JSON.parse(result.stdout)).toEqual({ sync: "harbor._client", async: "harbor._client", customers: "CustomersResource", orders: "OrdersResource" });
  }, 90_000);

  it("carries the customer's brand: env names, user agent and logger; the generator is named only in each file's header line", async () => {
    // docs/N1: no generator name outside one "Generated by" line. The vendored runtime carries none at all; the
    // contract's schema id in the constants data is a data key, not prose.
    for (const [file, text] of Object.entries(harborFiles)) {
      if (!file.startsWith(`${pkg}/`)) continue;
      const mentions = text.split("\n").map((line, index) => ({ line, index })).filter(({ line }) => /Lockstep/.test(line));
      expect(mentions.map(({ index, line }) => `${index}: ${line}`), file).toEqual(mentions.length ? ["0: # Generated by Lockstep. Do not edit by hand."] : []);
    }
    const result = await python(kitDir(), `
from harbor._runtime._constants import CONSTANTS
print(json.dumps({"key": CONSTANTS.credential_env, "base": CONSTANTS.base_url_env, "agent": CONSTANTS.user_agent, "log": CONSTANTS.log_env, "slug": CONSTANTS.slug}))
`);
    expect(result.stderr).not.toMatch(/Traceback/);
    expect(JSON.parse(result.stdout)).toEqual({ key: "HARBOR_API_KEY", base: "HARBOR_BASE_URL", agent: "harbor-python/0.1.0", log: "HARBOR_LOG", slug: "harbor" });
  }, 90_000);

  it("reads the credential variable lockstep.yaml names, and refuses the harness variable", () => {
    const constantsOf = (files: Record<string, string>) => {
      const path = Object.keys(files).find((name) => name.endsWith("/_runtime/_constants.py"))!;
      return files[path] ?? "";
    };
    expect(constantsOf(generateSurfaces(harbor, { tokenEnv: "HARBOR_SECRET" }).files)).toContain('"credentialEnv": "HARBOR_SECRET"');
    expect(constantsOf(generateSurfaces(harbor, { tokenEnv: "LOCKSTEP_TOKEN" }).files)).toContain('"credentialEnv": "HARBOR_API_KEY"');
    // The prefix is the kit identity's (src/client/identity.ts), the one every surface reads: digits first get API_.
    const digits = parseOpenApi("3d.yaml", "openapi: 3.0.0\ninfo: { title: 3D Prints, version: '1' }\npaths: {}\n");
    expect(constantsOf(generateSurfaces(digits).files)).toContain('"credentialEnv": "API_3D_PRINTS_API_KEY"');
  });

  it("points check at the package entry", () => {
    expect(pythonEntryOf(harborFiles)).toBe(`${pkg}/__init__.py`);
    expect(pythonEntryOf({ "sdk.py": "" })).toBe("sdk.py");
    // The behavior suites pick the shipped package the same way from a folder on disk.
    expect(pythonEntryInDir(kitDir())).toMatch(/\/src\/harbor\/__init__\.py$/);
    expect(pythonEntryInDir(kitDir({ "sdk.py": "" }))).toMatch(/\/sdk\.py$/);
  });

  it("keeps sdk.py as a re-export of the package (decision D4)", async () => {
    const dir = kitDir();
    const result = await python(dir, `
sys.path.insert(0, ${JSON.stringify(dir)})
import sdk, harbor, harbor.types
print(json.dumps({"client": sdk.${clientClassName(harbor)} is harbor.${clientClassName(harbor)}, "type": sdk.CustomerType is harbor.types.CustomerType}))
`);
    expect(result.stderr).not.toMatch(/Traceback/);
    expect(JSON.parse(result.stdout)).toEqual({ client: true, type: true });
  }, 90_000);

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
        const observed = await runPython(pythonEntryPath(dir, harborFiles), className, harbor, steps, { baseUrl: server.url, token: server.token, target: "generated-semantic", surfacePlan });
        expect(observed.map((row) => [row.ok, row.status, row.error]), className).toEqual([[true, 200, undefined]]);
      }
    } finally {
      await server.close();
    }
  }, 60_000);

  for (const floor of ["3.9", "3.13"]) {
    it(`imports cleanly on Python ${floor}: snake_case public names, no builtin shadowed by a star import`, async () => {
      const result = await python(kitDir(), `
import harbor
client = harbor.${clientClassName(harbor)}(base_url="http://127.0.0.1:1", api_key="t")
public = [name for name in dir(client) if not name.startswith("_")]
print(json.dumps({
    "version": harbor.__version__,
    "camel": [name for name in public if any(c.isupper() for c in name)],
    "star_shadows_builtin": [name for name in harbor.__all__ if name in ("TimeoutError", "ConnectionError")],
    "timeout_is_connection": issubclass(harbor.ApiTimeoutError, harbor.ApiConnectionError),
}))
`, { floor });
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ version: "0.1.0", camel: [], star_shadows_builtin: [], timeout_is_connection: true });
    }, 90_000);
  }

  it("refuses a misspelled client option instead of reading it as a credential", async () => {
    const result = await python(kitDir(), `
import harbor
try:
    harbor.${clientClassName(harbor)}(base_url="http://127.0.0.1:1", api_key="t", maxRetries=0)
    print(json.dumps("accepted"))
except TypeError as error:
    print(json.dumps(str(error)))
`);
    expect(result.stderr).not.toMatch(/Traceback/);
    expect(JSON.parse(result.stdout)).toMatch(/unexpected keyword argument 'maxRetries'/);
  }, 90_000);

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
client = ledger.LedgerClient(base_url="http://127.0.0.1:1", api_key="t")
print(json.dumps(sorted(type(getattr(client, name + "_")).__name__ for name in ${JSON.stringify(keywords)})))
`);
    expect(result.stderr).not.toMatch(/Traceback|SyntaxError/);
    expect(JSON.parse(result.stdout)).toEqual(["AsyncResource", "ClassResource", "GlobalResource", "ImportResource", "LambdaResource", "MatchResource"]);
  }, 90_000);

  it("keeps with_options callable when a resource is named after it", async () => {
    const op = (tag: string) => `  /${tag}:\n    get:\n      operationId: list_${tag}\n      tags: [${tag}]\n      responses:\n        "200": { description: ok, content: { application/json: { schema: { type: array, items: { type: object } } } } }\n`;
    const spec = `openapi: 3.1.0\ninfo: { title: Hostile, version: 1.0.0 }\nservers: [{ url: "http://127.0.0.1:1" }]\npaths:\n${["copy", "with_options"].map(op).join("")}`;
    const files = generateSurfaces(parseOpenApi("hostile", spec)).files;
    const dir = kitDir(files);
    const result = await python(dir, `
import hostile
client = hostile.HostileClient(base_url="http://127.0.0.1:1", api_key="t")
derived = client.with_options(max_retries=3)
print(json.dumps({
    "derived": type(derived).__name__,
    "resources": sorted(name for name in dir(client) if not name.startswith("_") and type(getattr(client, name)).__name__.endswith("Resource")),
}))
`);
    expect(result.stderr).not.toMatch(/Traceback/);
    const out = JSON.parse(result.stdout) as { derived: string; resources: string[] };
    expect(out.derived).toBe("HostileClient");
    expect(out.resources).toHaveLength(2);
    expect(out.resources).toContain("copy");
    expect(out.resources).not.toContain("with_options");
  }, 90_000);

  it("passes mypy --strict on the generated package", async () => {
    const dir = kitDir();
    const result = spawnSync("uv", ["run", "--no-project", "--python", "3.9", "--with", "mypy==1.18.2", ...UV_DEPS, "mypy", "--strict", "--python-version", "3.9", "-p", "harbor"], { cwd: join(dir, "src"), encoding: "utf8" });
    expect(result.stdout + result.stderr).toContain("Success: no issues found");
  }, 180_000);

  it("passes pyright strict under the pyproject config it ships", () => {
    const dir = kitDir();
    const pyproject = harborFiles["pyproject.toml"] ?? "";
    expect(pyproject).toMatch(/\[tool\.pyright\]\ninclude = \["src\/harbor"\]\ntypeCheckingMode = "strict"\npythonVersion = "3\.9"/);
    // The only relaxations are the two hand-maintained SDKs make; anything else would hide a defect.
    expect([...pyproject.matchAll(/^(report\w+) = false$/gm)].map((match) => match[1])).toEqual(["reportPrivateUsage", "reportImportCycles"]);
    const result = pyrightErrors(dir);
    expect(result.errors).toEqual([]);
    expect(result.stdout).toContain("0 errors");
  }, 180_000);

  it("passes pyright strict when a parameter shares a name with a method local, and on a nullable union body", () => {
    const kits = {
      shadow: generateSurfaces(parseOpenApi("shadow", shadowSpec)).files,
      union: generateSurfaces(parseOpenApi("union-body", readFileSync(resolve("test/fixtures/union-body.yaml"), "utf8"))).files,
    };
    for (const [name, files] of Object.entries(kits)) {
      const result = pyrightErrors(kitDir(files));
      expect(result.errors, name).toEqual([]);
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
client = shadow.ShadowClient(base_url=${JSON.stringify(server.url)}, api_key="k")
wrapped = client.sessions.with_raw_response.create(token="tok_1", data="d")
print(json.dumps({"data": wrapped.parse().to_dict(), "status": wrapped.status_code}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ data: { token: "tok_1", data: "d" }, status: 200 });
      expect(bodies.map((body) => JSON.parse(body) as unknown)).toEqual([{ token: "tok_1", data: "d" }]);
    } finally {
      await server.close();
    }
  }, 90_000);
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
client = harbor.HarborClient(base_url=${JSON.stringify(server.url)}, api_key="t")
try:
    client.customers.get("missing")
except harbor.NotFoundError as error:
    print(json.dumps({"str": str(error), "status": error.status, "code": error.code, "request_id": error.request_id}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ str: "404 resource_missing: No such customer: missing (request id req_123)", status: 404, code: "resource_missing", request_id: "req_123" });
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
    harbor.HarborClient(base_url=${JSON.stringify(server.url)}, api_key="t").customers.get("missing")
except harbor.NotFoundError as error:
    original = error
def row(error):
    return {"type": type(error).__name__, "str": str(error), "status": error.status, "request_id": error.request_id}
print(json.dumps({"copy": row(copy.copy(original)), "pickle": row(pickle.loads(pickle.dumps(original)))}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      const expected = { type: "NotFoundError", str: "404: x (request id req_9)", status: 404, request_id: "req_9" };
      expect(JSON.parse(result.stdout)).toEqual({ copy: expected, pickle: expected });
    } finally {
      await server.close();
    }
  }, 90_000);

  it("follows a same-origin 302 after a POST as a GET without the body headers", async () => {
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
client = items.ItemsClient(base_url=${JSON.stringify(server.url)}, api_key="t")
print(json.dumps({"created": client.items.create(name="x").to_dict(), "dotted": client.items.get("a.b").to_dict()}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ created: { ok: true }, dotted: { ok: true } });
      expect(seen).toEqual([
        { method: "POST", url: "/items", type: "application/json" },
        { method: "GET", url: "/items/landing", type: "" },
        { method: "GET", url: "/items/a.b", type: "" },
      ]);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("derives a client with with_options without changing the original", async () => {
    const dir = kitDir();
    const seen: string[] = [];
    const server = await listen((req, res) => {
      seen.push(String(req.headers["x-extra"] ?? ""));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([]));
    });
    try {
      const result = await python(dir, `
import harbor
client = harbor.HarborClient(base_url=${JSON.stringify(server.url)}, api_key="t")
quick = client.with_options(default_headers={"x-extra": "1"})
quick.customers.list()
client.customers.list()
print(json.dumps({"same": quick is client}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      expect(JSON.parse(result.stdout)).toEqual({ same: false });
      expect(seen).toEqual(["1", ""]);
    } finally {
      await server.close();
    }
  }, 90_000);

  it("logs requests under the kit's logger with the credential kept out", async () => {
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
handler.setFormatter(logging.Formatter("%(name)s %(message)s"))
logging.getLogger("harbor").addHandler(handler)
harbor.HarborClient(base_url=${JSON.stringify(server.url)}, api_key="sk_live_should_not_log", log_level="debug").customers.list()
text = buffer.getvalue()
print(json.dumps({"lines": len([line for line in text.splitlines() if line.startswith("harbor")]), "route": "/v1/customers" in text, "leak": "sk_live_should_not_log" in text}))
`);
      expect(result.stderr).not.toMatch(/Traceback/);
      const body = JSON.parse(result.stdout) as { lines: number; route: boolean; leak: boolean };
      expect(body.leak).toBe(false);
      expect(body.route).toBe(true);
      expect(body.lines).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  }, 90_000);
});
