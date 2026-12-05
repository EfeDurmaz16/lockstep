/**
 * Behavior of the generated Python client that no shared vector pins, run over real sockets (design-pr6 6.8).
 * Rewritten for the native pack: the status-to-class mapping, Retry-After, the idempotency key, timeouts, the
 * credential variable and path encoding moved to runtime/vectors (errors/, retry/, idempotency/, timeout/,
 * auth/, request/); `last_response` is gone by design (no per-call state on the client), replaced by the request
 * id on results and with_raw_response. The classification list is in the flip-py stage report.
 */
import { createServer } from "node:http";
import { seededIds } from "./helpers/reference.js";
import { spawnPython } from "../src/python-floor.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { scoreDirectory } from "../bench/lab/dx-score.js";
import { startReferenceServer } from "../src/serve.js";
import { pythonEntryInDir } from "../src/emit/python/layout.js";

const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const ir = parseOpenApi("harbor", spec);
const className = clientClassName(ir);

function writeHarborPy(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-py-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  return dir;
}

function runPy(
  dir: string,
  code: string,
  env: NodeJS.ProcessEnv = {},
  generatedClass = className,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const script = join(dir, "_probe.py");
  // Exercise the package the wheel ships; a folder with only sdk.py loads that.
  const entry = pythonEntryInDir(dir);
  const load = basename(entry) === "__init__.py"
    ? `sys.path.insert(0, ${JSON.stringify(dirname(dirname(entry)))})\nimport ${basename(dirname(entry))} as sdk`
    : `sys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk`;
  writeFileSync(script, `import json, os, sys, time\n${load}\nClient = sdk.${generatedClass}\n${code}\n`);
  return new Promise((resolvePromise, reject) => {
    const child = spawnPython([script], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...env },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("python timed out"));
    }, 15_000);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolvePromise({ status, stdout, stderr });
    });
  });
}

function listen(handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  return new Promise((done, fail) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        fail(new Error("need a TCP port"));
        return;
      }
      done({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((finish) => server.close(() => finish())),
      });
    });
  });
}

describe("generated Python client behavior", () => {
  it("ships sync as the default import and an async client that shares types (PY-02)", async () => {
    expect(generateSurfaces(ir).files["pyproject.toml"]).toContain("httpx");
    const result = await runPy(writeHarborPy(), `
import inspect, typing
sync = Client(base_url="http://127.0.0.1:1", api_key="t")
aclient = sdk.Async${className}(base_url="http://127.0.0.1:1", api_key="t")
sync_hints = typing.get_type_hints(type(sync.customers).get)
async_hints = typing.get_type_hints(type(aclient.customers).get)
print(json.dumps({
    "sync_is_coroutine": inspect.iscoroutinefunction(sync.customers.get),
    "async_is_coroutine": inspect.iscoroutinefunction(aclient.customers.get),
    "same_return": sync_hints["return"] is async_hints["return"],
}))
`);
    expect(result.stderr, result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({ sync_is_coroutine: false, async_is_coroutine: true, same_return: true });
  });

  it("treats an explicit empty key as missing and fails before the network, never reading LOCKSTEP_TOKEN (N01)", async () => {
    const dir = writeHarborPy();
    const seen: string[] = [];
    const token = "harbor_test_should_not_leak_xxxxxxxx";
    const server = await listen((req, res) => {
      seen.push(String(req.headers.authorization ?? ""));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "c1", email: "a@b.c", name: "A", created_at: "t", phone: null }));
    });
    try {
      const result = await runPy(
        dir,
        `
client = Client(base_url=${JSON.stringify(server.url)}, api_key="")
try:
    client.customers.get("c1")
    raise SystemExit("expected missing auth")
except sdk.MissingCredentialError as error:
    print(json.dumps({"names_env": "HARBOR_API_KEY" in str(error)}))
`,
        { LOCKSTEP_TOKEN: token, HARBOR_API_KEY: "" },
      );
      expect(result.stderr, result.stderr).toBe("");
      expect(result.stdout).not.toContain(token);
      expect(JSON.parse(result.stdout)).toEqual({ names_env: true });
      expect(seen).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("keeps a query credential when the API also exposes a token resource", async () => {
    const tokenSpec = readFileSync(resolve("test/fixtures/token-resource.yaml"), "utf8");
    const tokenIr = parseOpenApi("token-resource", tokenSpec);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-py-token-resource-"));
    writeGenerated(dir, generateSurfaces(tokenIr, { sanitizeIds: true }).files);
    const seen: string[] = [];
    const server = await listen((req, res) => {
      seen.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "token_1" }));
    });
    try {
      const result = await runPy(
        dir,
        `
client = Client(base_url=${JSON.stringify(server.url)}, api_key="SECRET")
client.token.get()
`,
        {},
        clientClassName(tokenIr),
      );
      expect(result.stderr, result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(seen).toEqual(["/token?access_token=SECRET"]);
    } finally {
      await server.close();
    }
  });

  it("hands back the raw response and the request id from a Harbor GET, sync and async (PY-07)", async () => {
    const dir = writeHarborPy();
    const server = await startReferenceServer(ir);
    // The reference server is the stand-in: an id is read from its list, not assumed.
    const [id] = await seededIds(server, "/v1/customers");
    try {
      const result = await runPy(dir, `
import asyncio
client = Client(base_url=${JSON.stringify(server.url)}, api_key=${JSON.stringify(server.token)})
raw = client.customers.with_raw_response.get(${JSON.stringify(id)})
async def main():
    aclient = sdk.Async${className}(base_url=${JSON.stringify(server.url)}, api_key=${JSON.stringify(server.token)})
    araw = await aclient.customers.with_raw_response.get(${JSON.stringify(id)})
    return araw.status_code, araw.headers.get("content-type")
astatus, atype = asyncio.run(main())
print(json.dumps({"status": raw.status_code, "type": raw.headers.get("content-type"), "id": raw.parse().id, "astatus": astatus, "atype": atype}))
`);
      expect(result.stderr, result.stderr).toBe("");
      const body = JSON.parse(result.stdout) as { status: number; type: string; id: string; astatus: number; atype: string };
      expect(body).toMatchObject({ status: 200, id, astatus: 200 });
      expect(body.type).toMatch(/json/);
      expect(body.atype).toMatch(/json/);
    } finally {
      await server.close();
    }
  });

  it("stops a hung async GET when the caller cancels the task, before the client timeout", async () => {
    const dir = writeHarborPy();
    const server = await listen(() => undefined);
    try {
      const cancelled = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(base_url=${JSON.stringify(server.url)}, api_key="t", timeout=5)
    started = time.time()
    try:
        await asyncio.wait_for(client.customers.get("c1"), 0.08)
        raise SystemExit("expected cancel")
    except (asyncio.TimeoutError, sdk.RequestAbortedError) as error:
        print(json.dumps({"elapsed_ms": int((time.time() - started) * 1000), "type": type(error).__name__}))
asyncio.run(_main())
`,
      );
      expect(cancelled.stderr, cancelled.stderr).toBe("");
      const body = JSON.parse(cancelled.stdout) as { elapsed_ms: number; type: string };
      expect(body.elapsed_ms).toBeGreaterThanOrEqual(80);
      expect(body.elapsed_ms).toBeLessThan(2000);
    } finally {
      await server.close();
    }
  });

  it("scores Harbor PY-02, PY-04, PY-07, and PY-08 pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-pydx-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const report = scoreDirectory(dir);
    for (const id of ["PY-02", "PY-04", "PY-07", "PY-08"]) {
      expect(report.results.find((row) => row.id === id)?.status, id).toBe("pass");
    }
  });
});
