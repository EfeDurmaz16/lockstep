import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { spawnPython } from "../src/python-floor.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PYTHON_WIRE_PRELUDE } from "./helpers/legacy/py-wire.js";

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
  it("uses the same canonical credential equality tags for strings, booleans, and objects", async () => {
    const script = join(tmpdir(), `lockstep-python-wire-hmac-${Date.now()}.py`);
    writeFileSync(script, `import json, os
os.environ["LOCKSTEP_WIRE_KEY"] = "shared-key"
${PYTHON_WIRE_PRELUDE}
print(json.dumps(_safe_wire({"auth_token": "foo", "api_key": True, "private_key": {"b": 2, "a": 1}})))
`);
    const run = await runPython(script);
    expect(run.status, run.stderr).toBe(0);
    const value = JSON.parse(run.stdout.trim()) as Record<string, string>;
    const tag = (canonical: string) => `<credential:${createHmac("sha256", "shared-key").update(canonical).digest("hex")}>`;
    expect(value).toEqual({
      auth_token: tag('"foo"'),
      api_key: tag("true"),
      private_key: tag('{"a":1,"b":2}'),
    });
  });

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
      expect(post?.requestBody).toEqual({ default_payment_method: "pm_456" });
    } finally {
      await site.close();
    }
  });

  it("records urllib Authorization shape without the credential", async () => {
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
      // A tag, not one shared constant: equal secrets compare equal, different ones do not.
      expect(headers.authorization).toMatch(/^<credential:[a-f0-9]{64}>$/);
      expect(run.stdout).not.toContain("Bearer secret");
    } finally {
      await site.close();
    }
  });

  it("redacts secret-shaped trace keys and preserves repeated multipart evidence", async () => {
    const script = join(tmpdir(), `lockstep-python-wire-canonical-${Date.now()}.py`);
    writeFileSync(
      script,
      `import json, os
os.environ["LOCKSTEP_CLIENT_TOKEN"] = "known-token"
${PYTHON_WIRE_PRELUDE}
boundary = "test-boundary"
body = (b"--test-boundary\\r\\nContent-Disposition: form-data; name=\\\"tag\\\"\\r\\n\\r\\na\\r\\n"
        b"--test-boundary\\r\\nContent-Disposition: form-data; name=\\\"tag\\\"\\r\\n\\r\\nb\\r\\n"
        b"--test-boundary\\r\\nContent-Disposition: form-data; name=\\\"file\\\"; filename=\\\"sample.bin\\\"\\r\\nContent-Type: application/octet-stream\\r\\n\\r\\n\\x00\\xff\\x01\\r\\n"
        b"--test-boundary--\\r\\n")
decoded = _decode_wire_body(body, {"content-type": "multipart/form-data; boundary=test-boundary"})
_record("POST", "https://api.example/upload?access_token=query-secret", {"x-api-key": "request-key"}, decoded, 200, {"x-auth-token": "response-key"}, {"nested": {"client_secret": "response-body-secret"}}, 1)
_record("GET", "https://api.example/binary", {}, None, 200, {"content-type": "application/octet-stream"}, _wire_response_body(b"binary-response-secret", {"content-type": "application/octet-stream"}), 1)
print(json.dumps(WIRE))
`,
    );
    const run = await runPython(script);
    expect(run.status, run.stderr).toBe(0);
    const traces = JSON.parse(run.stdout.trim()) as Array<Record<string, unknown>>;
    expect(traces[0]?.url).toMatch(/access_token=%3Ccredential%3A[a-f0-9]{64}%3E/);
    expect(traces[0]?.requestBody).toMatchObject({
      tag: ["a", "b"],
      file: {
        filename: "sample.bin",
        contentType: "application/octet-stream",
        bytes: 3,
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    expect(JSON.stringify(traces)).not.toMatch(/query-secret|request-key|response-key|response-body-secret/);
    expect(traces[1]?.responseBody).toMatchObject({
      bytes: Buffer.byteLength("binary-response-secret"),
      contentType: "application/octet-stream",
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(traces)).not.toContain("binary-response-secret");
  });
});
