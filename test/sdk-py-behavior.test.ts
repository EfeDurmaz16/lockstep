import { createServer } from "node:http";
import { spawnPython } from "../src/python-floor.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { seededIds } from "./helpers/reference.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { scoreDirectory } from "../bench/lab/dx-score.js";
import { startReferenceServer } from "../src/serve.js";
import { pythonEntryInDir } from "../src/py-sdk/entry.js";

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
  it("ships sync as the default import and an async client that shares types (PY-02)", () => {
    const py = generateSurfaces(ir).files["sdk.py"] ?? "";
    expect(py).toContain(`class ${className}`);
    expect(py).toContain(`class Async${className}`);
    expect(py).toMatch(/async def /);
    expect(py).toContain("Sync is the default import");
    expect(py.indexOf(`class ${className}`)).toBeLessThan(py.indexOf(`class Async${className}`));
    expect(generateSurfaces(ir).files["pyproject.toml"]).toContain("httpx");
  });

  it("treats an explicit empty token as missing auth and fails before network (N01)", async () => {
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
client = Client(${JSON.stringify(server.url)}, "")
try:
    client.customers.get("c1")
    raise SystemExit("expected missing auth")
except sdk.AuthProviderError as error:
    print(json.dumps({"type": error.type, "cause": error.__cause__ is not None}))
`,
        { LOCKSTEP_TOKEN: token },
      );
      expect(result.stderr).not.toContain(token);
      expect(JSON.parse(result.stdout)).toEqual({ type: "auth_provider_error", cause: false });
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
client = Client(${JSON.stringify(server.url)}, "SECRET")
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

  it("throws NotFoundError on 404 against a real HTTP status", async () => {
    const dir = writeHarborPy();
    const missing = await listen((_req, res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "gone" }));
    });
    try {
      const result = await runPy(dir, `
client = Client(${JSON.stringify(missing.url)}, "t", max_retries=0)
try:
    client.customers.get("c1")
    raise SystemExit("expected not found")
except sdk.NotFoundError as err:
    print(json.dumps({"ok": True, "status": err.status, "type": err.type}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toEqual({ ok: true, status: 404, type: "not_found" });
    } finally {
      await missing.close();
    }
  });

  it("throws AuthenticationError on 401 and RateLimitError on 429 (PY-02 errors)", async () => {
    const dir = writeHarborPy();
    const auth = await listen((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "no" }));
    });
    let hits = 0;
    const limited = await listen((_req, res) => {
      hits += 1;
      res.writeHead(429, { "retry-after-ms": "20", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "slow" }));
    });
    try {
      const denied = await runPy(dir, `
client = Client(${JSON.stringify(auth.url)}, "t", max_retries=0)
try:
    client.customers.get("c1")
    raise SystemExit("expected auth error")
except sdk.AuthenticationError as err:
    print(json.dumps({"ok": True, "status": err.status, "type": err.type}))
`);
      expect(denied.stderr, denied.stderr).toBe("");
      expect(JSON.parse(denied.stdout)).toEqual({ ok: true, status: 401, type: "authentication_error" });
      const rate = await runPy(dir, `
client = Client(${JSON.stringify(limited.url)}, "t", max_retries=0)
try:
    client.customers.get("c1")
    raise SystemExit("expected rate limit")
except sdk.RateLimitError as err:
    print(json.dumps({"ok": True, "status": err.status, "type": err.type, "retry_after": err.retry_after, "retry_after_ms": err.retry_after_ms}))
`);
      expect(rate.stderr, rate.stderr).toBe("");
      expect(JSON.parse(rate.stdout)).toEqual({ ok: true, status: 429, type: "rate_limit_error", retry_after: 0.02, retry_after_ms: 20 });
      expect(hits).toBe(1);
    } finally {
      await auth.close();
      await limited.close();
    }
  });

  it("sleeps for Retry-After before the second GET (PY-04)", async () => {
    const dir = writeHarborPy();
    let hits = 0;
    const server = await listen((_req, res) => {
      hits += 1;
      if (hits === 1) {
        res.writeHead(429, { "retry-after-ms": "80", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "slow" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "c1", email: "a@b.c", name: "A", created_at: "t", phone: null }));
    });
    try {
      const result = await runPy(dir, `
client = Client(${JSON.stringify(server.url)}, "t")
started = time.time()
row = client.customers.get("c1")
print(json.dumps({"elapsed_ms": int((time.time() - started) * 1000), "phone": row.get("phone")}))
`);
      expect(result.stderr, result.stderr).toBe("");
      const body = JSON.parse(result.stdout) as { elapsed_ms: number; phone: null };
      expect(body.elapsed_ms).toBeGreaterThanOrEqual(80);
      expect(body.phone).toBe(null);
      expect(hits).toBe(2);
    } finally {
      await server.close();
    }
  });

  it("carries the caller key across a retry and invents none without it", async () => {
    const dir = writeHarborPy();
    const keys: string[] = [];
    const server = await listen((req, res) => {
      keys.push(String(req.headers["idempotency-key"] ?? ""));
      if (keys.length <= 2) {
        res.writeHead(429, { "retry-after-ms": "20", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "slow" }));
        return;
      }
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `c${keys.length}`, email: "a@b.c", name: "A", created_at: "t", phone: null }));
    });
    try {
      const result = await runPy(dir, `
client = Client(${JSON.stringify(server.url)}, "t")
try:
    client.customers.create(email="a@b.c", name="A")
    raise SystemExit("keyless POST must not be replayed")
except sdk.RateLimitError:
    pass
client.customers.create(email="b@c.d", name="B", idempotency_key="evt-9")
print(json.dumps({"ok": True}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(keys).toEqual(["", "evt-9", "evt-9"]);
    } finally {
      await server.close();
    }
  });

  it("aborts a hung GET when timeout elapses", async () => {
    const dir = writeHarborPy();
    const server = await listen(() => undefined);
    try {
      const result = await runPy(dir, `
client = Client(${JSON.stringify(server.url)}, "t", timeout=0.08, max_retries=0)
started = time.time()
try:
    client.customers.get("c1")
    raise SystemExit("expected timeout")
except sdk.TimeoutError as err:
    print(json.dumps({"elapsed_ms": int((time.time() - started) * 1000), "status": err.status}))
`);
      expect(result.stderr, result.stderr).toBe("");
      const body = JSON.parse(result.stdout) as { elapsed_ms: number; status: number };
      expect(body.status).toBe(0);
      expect(body.elapsed_ms).toBeGreaterThanOrEqual(80);
      expect(body.elapsed_ms).toBeLessThan(2000);
    } finally {
      await server.close();
    }
  });

  it("exposes last_response after a Harbor GET (PY-07)", async () => {
    const dir = writeHarborPy();
    const server = await startReferenceServer(ir);
    const [id] = await seededIds(server, "/v1/customers");
    try {
      const result = await runPy(dir, `
client = Client(${JSON.stringify(server.url)}, ${JSON.stringify(server.token)})
client.customers.get(${JSON.stringify(id)})
print(json.dumps(client.last_response))
`);
      expect(result.stderr, result.stderr).toBe("");
      const body = JSON.parse(result.stdout) as { status: number; headers: Record<string, string> };
      expect(body.status).toBe(200);
      expect(JSON.stringify(body.headers).toLowerCase()).toMatch(/json/);
    } finally {
      await server.close();
    }
  });

  it("reads HARBOR_API_KEY when the constructor omits token (PY-08)", async () => {
    const dir = writeHarborPy();
    const server = await startReferenceServer(ir);
    const [id] = await seededIds(server, "/v1/customers");
    try {
      const result = await runPy(
        dir,
        `
client = Client(${JSON.stringify(server.url)})
row = client.customers.get(${JSON.stringify(id)})
print(json.dumps({"id": row.get("id")}))
`,
        { HARBOR_API_KEY: server.token },
      );
      expect(result.stderr, result.stderr).toBe("");
      expect(JSON.parse(result.stdout).id).toBe(id);
    } finally {
      await server.close();
    }
  });

  it("never reads the generator's LOCKSTEP_TOKEN, so another vendor's key stays home", async () => {
    const dir = writeHarborPy();
    const server = await startReferenceServer(ir);
    try {
      const result = await runPy(
        dir,
        `
client = Client(${JSON.stringify(server.url)})
try:
    client.customers.get("customer_1")
    raise SystemExit("expected missing auth")
except sdk.AuthProviderError as error:
    print(json.dumps({"message": str(error), "sent": client.last_request is not None and "authorization" in client.last_request["headers"]}))
`,
        { LOCKSTEP_TOKEN: server.token, HARBOR_API_KEY: "" },
      );
      expect(result.stderr, result.stderr).toBe("");
      const body = JSON.parse(result.stdout) as { message: string; sent: boolean };
      expect(body.message).toContain("HARBOR_API_KEY");
      expect(body.sent).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("encodes path params the same way TypeScript does", async () => {
    const dir = writeHarborPy();
    const server = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "ok" }));
    });
    try {
      const result = await runPy(
        dir,
        `
client = Client(${JSON.stringify(server.url)}, "t", max_retries=0)
try:
    client.customers.get("$pokemon_id")
except Exception:
    pass
print(json.dumps(client.last_request["url"]))
`,
      );
      expect(result.stderr, result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toMatch(/\/customers\/%24pokemon_id/);
    } finally {
      await server.close();
    }
  });

  it("throws the same named errors from the async client (PY-02 errors)", async () => {
    const dir = writeHarborPy();
    const auth = await listen((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "no" }));
    });
    let hits = 0;
    const limited = await listen((_req, res) => {
      hits += 1;
      res.writeHead(429, { "retry-after-ms": "20", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "slow" }));
    });
    try {
      const denied = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(auth.url)}, "t", max_retries=0)
    try:
        await client.customers.get("c1")
        raise SystemExit("expected auth error")
    except sdk.AuthenticationError as err:
        print(json.dumps({"ok": True, "status": err.status}))
asyncio.run(_main())
`,
      );
      expect(denied.stderr, denied.stderr).toBe("");
      expect(JSON.parse(denied.stdout)).toEqual({ ok: true, status: 401 });
      const rate = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(limited.url)}, "t", max_retries=0)
    try:
        await client.customers.get("c1")
        raise SystemExit("expected rate limit")
    except sdk.RateLimitError as err:
        print(json.dumps({"ok": True, "status": err.status}))
asyncio.run(_main())
`,
      );
      expect(rate.stderr, rate.stderr).toBe("");
      expect(JSON.parse(rate.stdout)).toEqual({ ok: true, status: 429 });
      expect(hits).toBe(1);
    } finally {
      await auth.close();
      await limited.close();
    }
  });

  it("sleeps for Retry-After on the async client before the second GET (PY-04)", async () => {
    const dir = writeHarborPy();
    let hits = 0;
    const server = await listen((_req, res) => {
      hits += 1;
      if (hits === 1) {
        res.writeHead(429, { "retry-after-ms": "80", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "slow" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "c1", email: "a@b.c", name: "A", created_at: "t", phone: null }));
    });
    try {
      const result = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(server.url)}, "t")
    started = time.time()
    row = await client.customers.get("c1")
    print(json.dumps({"elapsed_ms": int((time.time() - started) * 1000), "phone": row.get("phone")}))
asyncio.run(_main())
`,
      );
      expect(result.stderr, result.stderr).toBe("");
      const body = JSON.parse(result.stdout) as { elapsed_ms: number; phone: null };
      expect(body.elapsed_ms).toBeGreaterThanOrEqual(80);
      expect(body.phone).toBe(null);
      expect(hits).toBe(2);
    } finally {
      await server.close();
    }
  });

  it("carries the caller key across an async retry and invents none without it", async () => {
    const dir = writeHarborPy();
    const keys: string[] = [];
    const server = await listen((req, res) => {
      keys.push(String(req.headers["idempotency-key"] ?? ""));
      if (keys.length <= 2) {
        res.writeHead(429, { "retry-after-ms": "20", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "slow" }));
        return;
      }
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `c${keys.length}`, email: "a@b.c", name: "A", created_at: "t", phone: null }));
    });
    try {
      const result = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(server.url)}, "t")
    try:
        await client.customers.create(email="a@b.c", name="A")
        raise SystemExit("keyless POST must not be replayed")
    except sdk.RateLimitError:
        pass
    await client.customers.create(email="b@c.d", name="B", idempotency_key="evt-9")
    print(json.dumps({"ok": True}))
asyncio.run(_main())
`,
      );
      expect(result.stderr, result.stderr).toBe("");
      expect(keys).toEqual(["", "evt-9", "evt-9"]);
    } finally {
      await server.close();
    }
  });

  it("aborts a hung async GET when timeout elapses and when the task is cancelled", async () => {
    const dir = writeHarborPy();
    const server = await listen(() => undefined);
    try {
      const timed = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(server.url)}, "t", timeout=0.08, max_retries=0)
    started = time.time()
    try:
        await client.customers.get("c1")
        raise SystemExit("expected timeout")
    except sdk.TimeoutError as err:
        print(json.dumps({"elapsed_ms": int((time.time() - started) * 1000), "status": err.status}))
asyncio.run(_main())
`,
      );
      expect(timed.stderr, timed.stderr).toBe("");
      const body = JSON.parse(timed.stdout) as { elapsed_ms: number; status: number };
      expect(body.status).toBe(0);
      expect(body.elapsed_ms).toBeGreaterThanOrEqual(80);
      expect(body.elapsed_ms).toBeLessThan(2000);
      const cancelled = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(server.url)}, "t", timeout=5)
    started = time.time()
    try:
        await asyncio.wait_for(client.customers.get("c1"), 0.08)
        raise SystemExit("expected cancel")
    except sdk.RequestAbortedError as error:
        print(json.dumps({"elapsed_ms": int((time.time() - started) * 1000), "cancelled": error.aborted, "type": error.type}))
asyncio.run(_main())
`,
      );
      expect(cancelled.stderr, cancelled.stderr).toBe("");
      const cancelBody = JSON.parse(cancelled.stdout) as { elapsed_ms: number; cancelled: boolean; type: string };
      expect(cancelBody.cancelled).toBe(true);
      expect(cancelBody.type).toBe("request_aborted");
      expect(cancelBody.elapsed_ms).toBeGreaterThanOrEqual(80);
      expect(cancelBody.elapsed_ms).toBeLessThan(2000);
    } finally {
      await server.close();
    }
  });

  it("exposes last_response after an async Harbor GET (PY-07)", async () => {
    const dir = writeHarborPy();
    const server = await startReferenceServer(ir);
    const [id] = await seededIds(server, "/v1/customers");
    try {
      const result = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(server.url)}, ${JSON.stringify(server.token)})
    await client.customers.get(${JSON.stringify(id)})
    print(json.dumps(client.last_response))
asyncio.run(_main())
`,
      );
      expect(result.stderr, result.stderr).toBe("");
      const body = JSON.parse(result.stdout) as { status: number; headers: Record<string, string> };
      expect(body.status).toBe(200);
      expect(JSON.stringify(body.headers).toLowerCase()).toMatch(/json/);
    } finally {
      await server.close();
    }
  });

  it("reads HARBOR_API_KEY on the async constructor (PY-08)", async () => {
    const dir = writeHarborPy();
    const server = await startReferenceServer(ir);
    const [id] = await seededIds(server, "/v1/customers");
    try {
      const result = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(server.url)})
    row = await client.customers.get(${JSON.stringify(id)})
    print(json.dumps({"id": row.get("id")}))
asyncio.run(_main())
`,
        { HARBOR_API_KEY: server.token },
      );
      expect(result.stderr, result.stderr).toBe("");
      expect(JSON.parse(result.stdout).id).toBe(id);
    } finally {
      await server.close();
    }
  });

  it("encodes async path params the same way TypeScript does", async () => {
    const dir = writeHarborPy();
    const server = await listen((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "ok" }));
    });
    try {
      const result = await runPy(
        dir,
        `
import asyncio
AsyncClient = sdk.Async${className}
async def _main():
    client = AsyncClient(${JSON.stringify(server.url)}, "t", max_retries=0)
    try:
        await client.customers.get("$pokemon_id")
    except Exception:
        pass
    print(json.dumps(client.last_request["url"]))
asyncio.run(_main())
`,
      );
      expect(result.stderr, result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toMatch(/\/customers\/%24pokemon_id/);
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
