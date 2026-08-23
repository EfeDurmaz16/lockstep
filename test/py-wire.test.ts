import { createServer } from "node:http";
import { spawnPython } from "../src/python-floor.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PYTHON_WIRE_PRELUDE } from "../src/py-wire.js";

function runPython(script: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnPython([script], {
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("python timed out"));
    }, 30_000);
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
      resolve({ status, stdout, stderr });
    });
  });
}

function serveJson(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, path: req.url, echoed: raw }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("bind failed"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}

const REQUESTS_STUB = `from urllib.parse import urlencode
import urllib.request

class Session:
    def send(self, request, **kwargs):
        data = request.body
        if isinstance(data, str):
            data = data.encode()
        req = urllib.request.Request(
            request.url,
            data=data,
            headers=request.headers or {},
            method=request.method,
        )
        with urllib.request.urlopen(req) as resp:
            raw = resp.read()
            class Response:
                def __init__(self):
                    self.status_code = getattr(resp, "status", 200)
                    self.url = request.url
                    self.headers = dict(resp.headers)
                    self.text = raw.decode()
                def json(self):
                    import json
                    return json.loads(self.text)
            return Response()

def post(url, data=None, headers=None, **kwargs):
    body = urlencode(data) if isinstance(data, dict) else data
    request = type("Prepared", (), {})()
    request.method = "POST"
    request.url = url
    request.headers = headers or {}
    request.body = body
    return Session().send(request)
`;

describe("python wire", () => {
  it("records a requests POST body", async () => {
    const site = await serveJson();
    const dir = join(tmpdir(), `lockstep-req-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "requests.py"), REQUESTS_STUB);
    const script = join(dir, "probe.py");
    writeFileSync(
      script,
      `import json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
${PYTHON_WIRE_PRELUDE}
import requests
requests.post(${JSON.stringify(`${site.url}/v1/customers`)}, data={"default_payment_method": "pm_456"}, headers={"content-type": "application/x-www-form-urlencoded"})
print(json.dumps(WIRE))
`,
    );
    try {
      const run = await runPython(script);
      expect(run.status).toBe(0);
      expect(run.stderr).toBe("");
      const traces = JSON.parse(run.stdout.trim()) as Array<{
        method: string;
        url: string;
        requestBody: unknown;
        status: number;
      }>;
      const post = traces.find((row) => row.method === "POST" && row.url.includes("/v1/customers"));
      expect(post).toBeTruthy();
      expect(post?.status).toBe(200);
      expect(String(post?.requestBody)).toMatch(/default_payment_method=pm_456/);
    } finally {
      await site.close();
    }
  });

  it("records urllib Authorization from unredirected_hdrs", async () => {
    const site = await serveJson();
    const script = join(tmpdir(), `lockstep-urllib-auth-${Date.now()}.py`);
    writeFileSync(
      script,
      `import json, urllib.request
${PYTHON_WIRE_PRELUDE}
req = urllib.request.Request(${JSON.stringify(`${site.url}/v1/health`)}, headers={"authorization": "Bearer secret", "accept": "application/json"}, method="GET")
urllib.request.urlopen(req).read()
print(json.dumps(WIRE))
`,
    );
    try {
      const run = await runPython(script);
      expect(run.status).toBe(0);
      const traces = JSON.parse(run.stdout.trim()) as Array<{ requestHeaders?: Record<string, string> }>;
      const headers = Object.fromEntries(
        Object.entries(traces[0]?.requestHeaders ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
      );
      expect(headers.authorization).toBe("Bearer secret");
    } finally {
      await site.close();
    }
  });
});
