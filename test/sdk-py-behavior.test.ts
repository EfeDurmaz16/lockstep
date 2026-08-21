import { createServer } from "node:http";
import { spawnPython } from "../src/python-floor.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { scoreDirectory } from "../src/dx-score.js";
import { startReferenceServer } from "../src/serve.js";

const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const ir = parseOpenApi("harbor", spec);
const className = clientClassName(ir);

function writeHarborPy(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-py-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  return dir;
}

function runPy(dir: string, code: string, env: NodeJS.ProcessEnv = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const script = join(dir, "_probe.py");
  writeFileSync(script, `import json, os, sys, time\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk\nClient = sdk.${className}\n${code}\n`);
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
  it("states that the client is sync (PY-02)", () => {
    const py = generateSurfaces(ir).files["sdk.py"] ?? "";
    expect(py).toContain("This client is sync and async is not generated");
    expect(py).not.toMatch(/class Async[A-Z]/);
    expect(py).not.toMatch(/async def /);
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
    print(json.dumps({"ok": True, "status": err.status}))
`);
      expect(denied.stderr, denied.stderr).toBe("");
      expect(JSON.parse(denied.stdout)).toEqual({ ok: true, status: 401 });
      const rate = await runPy(dir, `
client = Client(${JSON.stringify(limited.url)}, "t", max_retries=0)
try:
    client.customers.get("c1")
    raise SystemExit("expected rate limit")
except sdk.RateLimitError as err:
    print(json.dumps({"ok": True, "status": err.status}))
`);
      expect(rate.stderr, rate.stderr).toBe("");
      expect(JSON.parse(rate.stdout)).toEqual({ ok: true, status: 429 });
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

  it("keeps one Idempotency-Key per POST and honors a caller key", async () => {
    const dir = writeHarborPy();
    const keys: string[] = [];
    const server = await listen((req, res) => {
      keys.push(String(req.headers["idempotency-key"] ?? ""));
      if (keys.length === 1 || keys.length === 3) {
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
client.customers.create({"email": "a@b.c", "name": "A"})
client.customers.create({"email": "b@c.d", "name": "B"}, idempotency_key="evt-9")
print(json.dumps({"ok": True}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(keys).toEqual([keys[0], keys[0], "evt-9", "evt-9"]);
      expect(keys[0]).toMatch(/[0-9a-f-]{8,}/i);
      expect(keys[0]).not.toBe("evt-9");
    } finally {
      await server.close();
    }
  });

  it("aborts a hung GET when timeout elapses", async () => {
    const dir = writeHarborPy();
    const server = await listen(() => undefined);
    try {
      const result = await runPy(dir, `
client = Client(${JSON.stringify(server.url)}, "t", timeout=0.08)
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
    try {
      const result = await runPy(dir, `
client = Client(${JSON.stringify(server.url)}, ${JSON.stringify(server.token)})
client.customers.get("customer_1")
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

  it("reads LOCKSTEP_TOKEN when the constructor omits token (PY-08)", async () => {
    const dir = writeHarborPy();
    const server = await startReferenceServer(ir);
    try {
      const result = await runPy(
        dir,
        `
client = Client(${JSON.stringify(server.url)})
row = client.customers.get("customer_1")
print(json.dumps({"id": row.get("id")}))
`,
        { LOCKSTEP_TOKEN: server.token },
      );
      expect(result.stderr, result.stderr).toBe("");
      expect(JSON.parse(result.stdout).id).toBe("customer_1");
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

  it("scores Harbor PY-02, PY-04, PY-07, and PY-08 pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-pydx-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const report = scoreDirectory(dir);
    for (const id of ["PY-02", "PY-04", "PY-07", "PY-08"]) {
      expect(report.results.find((row) => row.id === id)?.status, id).toBe("pass");
    }
  });
});
