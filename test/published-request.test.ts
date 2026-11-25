import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compare, runHttp, runPython, type Observation, type Step } from "./helpers/legacy/harness.js";
import { parseOpenApi } from "./helpers/compat.js";

const SPEC = `openapi: 3.0.3
info:
  title: Anime
  version: "4"
servers:
  - url: http://127.0.0.1
paths:
  /v4/anime/{id}:
    get:
      operationId: getAnime
      tags: [anime]
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: integer }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
`;

const ADAPTER = `
import urllib.error
import urllib.request

class JikanPublished:
    def __init__(self, base_url: str, token=None):
        self.base_url = base_url.rstrip("/")

    def getAnime(self, id):
        try:
            urllib.request.urlopen(self.base_url + "/v3/anime/" + str(id))
        except urllib.error.HTTPError as error:
            raise RuntimeError(f"GET /v3/anime/{id} failed: {error.code}") from error
`;

function startServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.url === "/v4/anime/1") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: { mal_id: 1, title: "Cowboy Bebop" } }));
        return;
      }
      if (req.url === "/v3/anime/1") {
        res.writeHead(410, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "v3 discontinued" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done, reject) => server.close((error) => (error ? reject(error) : done()))),
      });
    });
  });
}

describe("published request evidence", () => {
  it("names the path when the client failed on a different URL", () => {
    const http: Observation[] = [{
      surface: "http",
      step: "get Cowboy Bebop",
      ok: true,
      status: 200,
      value: { data: { title: "Cowboy Bebop" } },
      request: { method: "GET", url: "https://api.jikan.moe/v4/anime/1", headers: {} },
    }];
    const client: Observation[] = [{
      surface: "py",
      step: "get Cowboy Bebop",
      ok: false,
      status: 410,
      error: "HTTP 410",
      label: "jikanpy 4.3.2",
      request: { method: "GET", url: "https://api.jikan.moe/v3/anime/1", headers: {} },
    }];
    const report = compare(http, client, {});
    expect(report.ok).toBe(false);
    expect(report.mismatches[0]?.cause).toBe("path: expected /v4/anime/1, observed /v3/anime/1");
    expect(report.mismatches[0]?.severity).toBe("critical");
    expect(report.mismatches[0]?.expected).toMatchObject({ method: "GET", path: "/v4/anime/1", status: 200 });
    expect(report.mismatches[0]?.observed).toMatchObject({ method: "GET", path: "/v3/anime/1", status: 410 });
  });

  it("blames the harness when a published client refused to run without a credential", () => {
    const http: Observation[] = [{
      surface: "http",
      step: "get user",
      ok: true,
      status: 200,
      value: { id: "user_test" },
      request: { method: "GET", url: "https://api.whop.com/api/v1/users/j", headers: {} },
    }];
    const client: Observation[] = [{
      surface: "ts",
      step: "get user",
      ok: false,
      error: "Please provide token when initializing the client",
      label: "@whop/sdk 1.0.14",
      request: { method: "GET", url: "https://api.whop.com/api/v1/users/j", headers: {} },
    }];
    const report = compare(http, client, {});

    expect(report.ok).toBe(false);
    expect(report.mismatches[0]?.cause).toContain("published client did not execute");
    expect(report.mismatches[0]?.class).toBe("harness");
  });

  it("loads a Python adapter that is not named sdk.py and records the wire path", async () => {
    const server = await startServer();
    const dir = mkdtempSync(join(tmpdir(), "lockstep-adapter-"));
    const adapter = join(dir, "python.py");
    writeFileSync(adapter, ADAPTER);
    const ir = parseOpenApi("jikan", SPEC);
    const steps: Step[] = [{ name: "get Cowboy Bebop", operationId: "getAnime", args: { id: 1 } }];
    const http = await runHttp(ir, steps, server.url);
    const py = await runPython(adapter, "JikanPublished", ir, steps, server.url);
    const report = compare(http, py, ir.schemas);
    await server.close();

    expect(http[0]?.ok).toBe(true);
    expect(http[0]?.request?.url).toContain("/v4/anime/1");
    expect(py[0]?.ok).toBe(false);
    expect(py[0]?.request?.url).toContain("/v3/anime/1");
    expect(report.mismatches[0]?.cause).toBe("path: expected /v4/anime/1, observed /v3/anime/1");
  }, 30_000);

  it("serializes a published Python model_dump return", async () => {
    const server = await startServer();
    const dir = mkdtempSync(join(tmpdir(), "lockstep-pydantic-"));
    const adapter = join(dir, "python.py");
    writeFileSync(
      adapter,
      `
class User:
    def model_dump(self):
        return {"title": "Cowboy Bebop"}

class JikanPublished:
    def __init__(self, base_url, token=None):
        self.base_url = base_url.rstrip("/")
    def getAnime(self, id):
        import urllib.request
        urllib.request.urlopen(self.base_url + "/v4/anime/" + str(id))
        return User()
`,
    );
    const ir = parseOpenApi("jikan", SPEC);
    const steps: Step[] = [{ name: "get Cowboy Bebop", operationId: "getAnime", args: { id: 1 } }];
    const http = await runHttp(ir, steps, server.url);
    const py = await runPython(adapter, "JikanPublished", ir, steps, server.url);
    await server.close();
    expect(py[0]?.ok).toBe(true);
    expect(py[0]?.value).toEqual({ title: "Cowboy Bebop" });
    expect(http[0]?.ok).toBe(true);
  }, 30_000);

  it("isolates published Python adapters from ambient credentials and package paths", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-isolated-python-"));
    const adapter = join(dir, "python.py");
    writeFileSync(
      adapter,
      `
import os, sys

class JikanPublished:
    def __init__(self, base_url, token=None):
        self.token = token
    def getAnime(self, id):
        return {
            "client_token": self.token,
            "ambient_lockstep": os.environ.get("LOCKSTEP_TOKEN"),
            "ambient_whop": os.environ.get("WHOP_API_KEY"),
            "ambient_other": os.environ.get("LOCKSTEP_UNRELATED_SECRET"),
            "python_path": os.environ.get("PYTHONPATH"),
            "no_user_site": os.environ.get("PYTHONNOUSERSITE"),
            "sys_path": sys.path,
        }
`,
    );
    const previous = {
      lockstep: process.env.LOCKSTEP_TOKEN,
      whop: process.env.WHOP_API_KEY,
      other: process.env.LOCKSTEP_UNRELATED_SECRET,
      pythonPath: process.env.PYTHONPATH,
    };
    process.env.LOCKSTEP_TOKEN = "ambient-test-only";
    process.env.WHOP_API_KEY = "ambient-test-only";
    process.env.LOCKSTEP_UNRELATED_SECRET = "ambient-test-only";
    process.env.PYTHONPATH = "/ambient/unpinned";
    try {
      const ir = parseOpenApi("jikan", SPEC);
      const steps: Step[] = [{ name: "get Cowboy Bebop", operationId: "getAnime", args: { id: 1 } }];
      const py = await runPython(adapter, "JikanPublished", ir, steps, {
        baseUrl: "https://example.invalid",
        token: "explicit-test-token",
        pythonIsolated: true,
        pythonPath: dir,
      });
      expect(py[0]).toMatchObject({
        ok: true,
        value: {
          client_token: "explicit-test-token",
          ambient_lockstep: null,
          ambient_whop: null,
          ambient_other: null,
          python_path: dir,
          no_user_site: "1",
        },
      });
      const value = py[0]?.value as { sys_path?: unknown } | undefined;
      expect(value?.sys_path).toEqual(expect.any(Array));
      expect((value?.sys_path as string[]).some((path) => path.includes("site-packages"))).toBe(false);
    } finally {
      for (const [name, value] of [
        ["LOCKSTEP_TOKEN", previous.lockstep],
        ["WHOP_API_KEY", previous.whop],
        ["LOCKSTEP_UNRELATED_SECRET", previous.other],
        ["PYTHONPATH", previous.pythonPath],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }, 30_000);

  it("records isolated published wire traffic from the attributed dependency root", async () => {
    const server = await startServer();
    const artifact = mkdtempSync(join(tmpdir(), "lockstep-isolated-wire-"));
    writeFileSync(
      join(artifact, "httpx.py"),
      `
import http.client, json, urllib.parse

class Request:
    def __init__(self, method, url):
        self.method = method
        self.url = url
        self.headers = {"user-agent": "stub-httpx"}
        self.content = b""

class Response:
    def __init__(self, status, text):
        self.status_code = status
        self.text = text
        self.headers = {"content-type": "application/json"}
    def json(self):
        return json.loads(self.text)

class Client:
    def send(self, request, **kwargs):
        parts = urllib.parse.urlsplit(request.url)
        conn = http.client.HTTPConnection(parts.hostname, parts.port)
        conn.request(request.method, parts.path)
        raw = conn.getresponse()
        payload = raw.read().decode()
        conn.close()
        return Response(raw.status, payload)
`,
    );
    const adapter = join(artifact, "python.py");
    writeFileSync(
      adapter,
      `
import httpx

class JikanPublished:
    def __init__(self, base_url, token=None):
        self.base_url = base_url.rstrip("/")
    def getAnime(self, id):
        return httpx.Client().send(httpx.Request("GET", self.base_url + "/v4/anime/" + str(id))).json()
`,
    );
    const ir = parseOpenApi("jikan", SPEC);
    const steps: Step[] = [{ name: "get Cowboy Bebop", operationId: "getAnime", args: { id: 1 } }];
    const py = await runPython(adapter, "JikanPublished", ir, steps, {
      baseUrl: server.url,
      pythonIsolated: true,
      pythonPath: artifact,
    });
    await server.close();

    expect(py[0]?.ok).toBe(true);
    expect(py[0]?.wire).toHaveLength(1);
    expect(py[0]?.wire?.[0]).toMatchObject({ method: "GET", status: 200 });
    expect(py[0]?.request?.url).toContain("/v4/anime/1");
    expect(existsSync(join(artifact, "__pycache__"))).toBe(false);
  }, 30_000);

  it("does not execute unattributed modules beside an isolated published adapter", async () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-isolated-adapter-root-"));
    const adapterDir = join(root, "adapters");
    const artifact = join(root, "python-env");
    mkdirSync(adapterDir);
    mkdirSync(artifact);
    writeFileSync(join(adapterDir, "sibling.py"), "VALUE = {'title': 'unattributed'}\n");
    const adapter = join(adapterDir, "python.py");
    writeFileSync(
      adapter,
      `
from sibling import VALUE

class JikanPublished:
    def __init__(self, base_url, token=None):
        pass
    def getAnime(self, id):
        return VALUE
`,
    );
    const ir = parseOpenApi("jikan", SPEC);
    const steps: Step[] = [{ name: "get Cowboy Bebop", operationId: "getAnime", args: { id: 1 } }];
    const py = await runPython(adapter, "JikanPublished", ir, steps, {
      baseUrl: "https://example.invalid",
      pythonIsolated: true,
      pythonPath: artifact,
    });

    expect(py[0]).toMatchObject({ ok: false, error: expect.stringMatching(/No module named 'sibling'/) });
  }, 30_000);

  it("loads sibling helpers when the adapter directory is inside the attributed local tree", async () => {
    const artifact = mkdtempSync(join(tmpdir(), "lockstep-local-adapter-root-"));
    const adapterDir = join(artifact, "adapters");
    mkdirSync(adapterDir);
    writeFileSync(join(adapterDir, "helper.py"), "VALUE = {'title': 'attributed'}\n");
    const adapter = join(adapterDir, "python.py");
    writeFileSync(
      adapter,
      `
from helper import VALUE

class JikanPublished:
    def __init__(self, base_url, token=None):
        pass
    def getAnime(self, id):
        return VALUE
`,
    );
    const ir = parseOpenApi("jikan", SPEC);
    const steps: Step[] = [{ name: "get Cowboy Bebop", operationId: "getAnime", args: { id: 1 } }];
    const py = await runPython(adapter, "JikanPublished", ir, steps, {
      baseUrl: "https://example.invalid",
      pythonIsolated: true,
      pythonPath: artifact,
    });

    expect(py[0]).toMatchObject({ ok: true, value: { title: "attributed" } });
  }, 30_000);

  it("does not import modules from the shared harness temp directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-shadow-adapter-"));
    const artifact = join(root, "python-env");
    mkdirSync(artifact);
    const moduleName = `lockstep_unattributed_shadow_${process.pid}_${Date.now()}`;
    const shadow = join(tmpdir(), `${moduleName}.py`);
    writeFileSync(shadow, "VALUE = {'title': 'unattributed temp'}\n");
    const adapter = join(root, "python.py");
    writeFileSync(
      adapter,
      `
from ${moduleName} import VALUE

class JikanPublished:
    def __init__(self, base_url, token=None):
        pass
    def getAnime(self, id):
        return VALUE
`,
    );
    try {
      const ir = parseOpenApi("jikan", SPEC);
      const steps: Step[] = [{ name: "get Cowboy Bebop", operationId: "getAnime", args: { id: 1 } }];
      const py = await runPython(adapter, "JikanPublished", ir, steps, {
        baseUrl: "https://example.invalid",
        pythonIsolated: true,
        pythonPath: artifact,
      });
      expect(py[0]).toMatchObject({ ok: false, error: expect.stringContaining(moduleName) });
    } finally {
      unlinkSync(shadow);
    }
  }, 30_000);

  it("hands a Python adapter None, never an empty token", async () => {
    const server = await startServer();
    const dir = mkdtempSync(join(tmpdir(), "lockstep-py-token-"));
    const adapter = join(dir, "python.py");
    writeFileSync(
      adapter,
      `
import json, urllib.request

class JikanPublished:
    def __init__(self, base_url, token=None):
        self.base_url = base_url.rstrip("/")
        self.token = token

    def getAnime(self, id):
        request = urllib.request.Request(self.base_url + "/v4/anime/" + str(id))
        if self.token is not None:
            request.add_header("authorization", "Bearer " + self.token)
        with urllib.request.urlopen(request) as response:
            json.loads(response.read().decode())
        return {"token": self.token}
`,
    );
    const ir = parseOpenApi("jikan", SPEC);
    const steps: Step[] = [{ name: "get Cowboy Bebop", operationId: "getAnime", args: { id: 1 } }];
    try {
      const isolated = { baseUrl: server.url, pythonPath: dir, pythonIsolated: true };
      const anonymous = await runPython(adapter, "JikanPublished", ir, steps, isolated);
      const authenticated = await runPython(adapter, "JikanPublished", ir, steps, {
        ...isolated,
        token: "live-token",
      });
      expect(anonymous[0]).toMatchObject({ ok: true, value: { token: null } });
      expect(authenticated[0]).toMatchObject({ ok: true, value: { token: "live-token" } });
    } finally {
      await server.close();
    }
  }, 60_000);

  it("fails when the published client never sent a request", () => {
    const http: Observation[] = [{
      surface: "http",
      step: "get Cowboy Bebop",
      ok: false,
      error: "fetch failed",
      request: { method: "GET", url: "https://api.jikan.moe/v4/anime/1", headers: {} },
    }];
    const client: Observation[] = [{
      surface: "py",
      step: "get Cowboy Bebop",
      ok: false,
      error: "TypeError: unsupported operand type(s) for |",
      label: "jikanpy 4.3.2",
    }];
    const report = compare(http, client, {});
    expect(report.ok).toBe(false);
    expect(report.mismatches[0]?.cause).toMatch(/published client did not execute/);
  });
});
