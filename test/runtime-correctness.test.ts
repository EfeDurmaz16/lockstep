import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { compare, runHttp, runTs, type Step } from "./helpers/legacy/harness.js";
import { MultipartUpload } from "../src/formbody.js";
import { pythonArgv } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";

const run = promisify(execFile);

const SECURITY_SPEC = `openapi: 3.0.0
info: { title: Secrets, version: "1" }
components:
  securitySchemes:
    queryKey: { type: apiKey, in: query, name: credential }
security: [{ queryKey: [] }]
paths:
  /items:
    get:
      operationId: listItems
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { type: object } }
`;

const BINARY_SPEC = `openapi: 3.0.0
info: { title: Binary, version: "1" }
components:
  schemas:
    ReferencedFile: { type: string, format: binary }
paths:
  /files:
    post:
      operationId: createFile
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              required: [inline_file, referenced_file]
              properties:
                inline_file: { type: string, format: binary }
                referenced_file: { $ref: '#/components/schemas/ReferencedFile' }
                purpose: { type: string }
                auth_token: { type: string }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: object }
`;

const RETRY_SPEC = `openapi: 3.0.0
info: { title: Retry, version: "1" }
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { name: case, in: query, schema: { type: string } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { type: object } }
`;

function makeKit(spec: string) {
  const ir = parseOpenApi("runtime", spec);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-runtime-"));
  const files = generateSurfaces(ir, { sanitizeIds: true }).files;
  writeGenerated(dir, files);
  const source = files["sdk.ts"] ?? "";
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  const jsPath = join(dir, "sdk.mjs");
  writeFileSync(jsPath, js);
  return { ir, dir, files, jsPath };
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function runPy(dir: string, source: string) {
  const python = pythonArgv();
  const result = await run(python.command, [...python.args, "-c", source], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", SDK_PATH: join(dir, "sdk.py") },
    timeout: 15_000,
  });
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

describe("generated runtime correctness", () => {
  it("scrubs response credentials from public reports without hiding a real mismatch", async () => {
    const kit = makeKit(SECURITY_SPEC);
    let call = 0;
    const sentinels = ["opaque-body-secret-123456", "opaque-body-secret-654321"];
    const server = await listen((_req, res) => {
      const sentinel = sentinels[Math.min(call, sentinels.length - 1)]!;
      call += 1;
      res.writeHead(200, {
        "content-type": "application/json",
        authorization: `Bearer ${sentinel}`,
        "x-api-key": sentinel,
        "set-cookie": `session=${sentinel}`,
      });
      res.end(JSON.stringify([{ message: sentinel }]));
    });
    try {
      const steps: Step[] = [{ name: "list items", operationId: "listItems", args: {} }];
      const options = { baseUrl: server.url, token: "request-secret" };
      const http = await runHttp(kit.ir, steps, options);
      const client = await runTs(join(kit.dir, "sdk.ts"), clientClassName(kit.ir), kit.ir, steps, options);
      const report = compare(http, client, kit.ir.schemas);
      const serialized = JSON.stringify(report);

      // The two calls intentionally receive different secret values. Comparison
      // must happen before public scrubbing, so this remains a real mismatch.
      expect(report.ok).toBe(false);
      expect(report.mismatches).toHaveLength(1);
      expect(serialized).not.toMatch(/opaque-body-secret-(?:123456|654321)/);
      expect(serialized).not.toContain("request-secret");
      expect(report.observations[0]?.response?.headers).toMatchObject({
        authorization: "[REDACTED]",
        "x-api-key": "[REDACTED]",
        "set-cookie": "[REDACTED]",
      });
      expect(report.observations[0]?.value).toEqual([{ message: "<string>" }]);
      expect(report.mismatches[0]).toMatchObject({
        expected: [{ message: "<string>" }],
        observed: [{ message: "<string>" }],
      });
    } finally {
      await server.close();
    }
  });

  it("sends credentials but redacts public TypeScript and Python diagnostics and errors", async () => {
    const kit = makeKit(SECURITY_SPEC);
    const observed: Array<{ url: string; headers: IncomingMessage["headers"] }> = [];
    const server = await listen((req, res) => {
      observed.push({ url: req.url ?? "", headers: req.headers });
      res.writeHead(401, {
        "content-type": "application/json",
        authorization: "Bearer response-secret",
        "x-api-key": "response-api-secret",
        "set-cookie": "response_cookie=secret",
      });
      res.end(JSON.stringify({ error: "denied", auth_token: "response-body-secret", nested: { client_secret: "nested-secret" } }));
    });
    try {
      const mod = await import(pathToFileURL(kit.jsPath).href);
      const Client = mod[clientClassName(kit.ir)] as new (options: object) => unknown;
      const client = new Client({
        baseUrl: server.url,
        token: "query-secret",
        maxRetries: 0,
        headers: { Authorization: "Bearer header-secret", Cookie: "session=cookie-secret", "X-API-Key": "header-api-secret" },
      }) as { items: { list: () => Promise<unknown> }; lastRequest?: { url: string; headers: Record<string, string> } };
      let errorHeaders: Record<string, string> = {};
      let errorBody: Record<string, unknown> = {};
      try {
        await client.items.list();
      } catch (error) {
        errorHeaders = (error as { headers: Record<string, string> }).headers;
        errorBody = (error as { body: Record<string, unknown> }).body;
      }
      expect(client.lastRequest?.url).not.toContain("query-secret");
      expect(client.lastRequest?.url).toContain("credential=%5BREDACTED%5D");
      expect(client.lastRequest?.headers).toMatchObject({
        authorization: "[REDACTED]",
        cookie: "[REDACTED]",
        "x-api-key": "[REDACTED]",
      });
      expect(errorHeaders.authorization).toBe("[REDACTED]");
      expect(errorHeaders["x-api-key"]).toBe("[REDACTED]");
      expect(errorBody).toMatchObject({ auth_token: "[REDACTED]", nested: { client_secret: "[REDACTED]" } });

      const py = await runPy(kit.dir, `
import importlib.util, json, os
spec = importlib.util.spec_from_file_location("sdk", os.environ["SDK_PATH"])
sdk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sdk)
client = sdk.SecretsClient(${JSON.stringify(server.url)}, "query-secret", max_retries=0, headers={"Authorization": "Bearer header-secret", "Cookie": "session=cookie-secret", "X-API-Key": "header-api-secret"})
try:
    client.items.list()
except sdk.AuthenticationError as error:
    print(json.dumps({"request": client.last_request, "error_headers": error.headers, "error_body": error.body}))
`);
      const request = py.request as { url: string; headers: Record<string, string> };
      expect(request.url).not.toContain("query-secret");
      expect(request.url).toContain("credential=%5BREDACTED%5D");
      expect(Object.values(request.headers)).not.toContain("Bearer header-secret");
      expect(Object.values(request.headers)).not.toContain("session=cookie-secret");
      expect(Object.values(py.error_headers as Record<string, string>)).not.toContain("response-api-secret");
      expect(py.error_body).toMatchObject({ auth_token: "[REDACTED]", nested: { client_secret: "[REDACTED]" } });
      expect(JSON.stringify(py)).not.toContain("response-body-secret");

      expect(observed).toHaveLength(2);
      for (const requestOnWire of observed) {
        expect(requestOnWire.url).toContain("credential=query-secret");
        expect(requestOnWire.headers.authorization).toBe("Bearer header-secret");
        expect(requestOnWire.headers.cookie).toBe("session=cookie-secret");
        expect(requestOnWire.headers["x-api-key"]).toBe("header-api-secret");
      }
    } finally {
      await server.close();
    }
  });

  it("preserves inline and referenced upload bytes, filenames, and content types", async () => {
    const kit = makeKit(BINARY_SPEC);
    const bodies: Buffer[] = [];
    const contentTypes: string[] = [];
    const server = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on("end", () => {
        bodies.push(Buffer.concat(chunks));
        contentTypes.push(String(req.headers["content-type"] ?? ""));
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    try {
      expect(kit.files["sdk.ts"]).toMatch(/inline_file: UploadValue/);
      expect(kit.files["sdk.ts"]).toMatch(/referenced_file: UploadValue/);
      expect(kit.files["sdk.py"]).toMatch(/inline_file: Upload/);
      expect(kit.files["sdk.py"]).toMatch(/referenced_file: Upload/);
      expect(kit.files["cli.ts"]).toContain("binary multipart uploads are not accepted as JSON");
      expect(kit.files["mcp.ts"]).toContain('"binaryUpload": true');
      expect(kit.files["mcp.ts"]).toContain("the worker bridge forwards their bytes unchanged");
      // A binary upload has no output claim 4 can predict, so both fences carry the label.
      expect(kit.files["README.md"]).toContain("```ts\n// unrunnable\n");
      expect(kit.files["README.md"]).toContain("```python\n# unrunnable\n");
      const classicMcp = generateSurfaces(kit.ir, { sanitizeIds: true, mcpMode: "classic" }).files["mcp.ts"] ?? "";
      expect(classicMcp).toContain("binary multipart uploads require the direct TypeScript or Python SDK");
      expect(classicMcp).toContain("throw new Error");

      const mod = await import(pathToFileURL(kit.jsPath).href);
      const Upload = mod.Upload as new (data: Uint8Array, filename: string, contentType?: string) => unknown;
      const Client = mod[clientClassName(kit.ir)] as new (options: object) => { files: { create: (body: object) => Promise<unknown> } };
      const client = new Client({ baseUrl: server.url, headers: { "content-type": "application/json" } });
      await client.files.create({
        inline_file: new Upload(new Uint8Array([0, 255, 1]), "inline.bin", "application/x-inline"),
        referenced_file: new Upload(new Uint8Array([2, 254, 3]), "ref.bin", "application/x-ref"),
        purpose: "archive",
        auth_token: "body-secret",
      });

      const py = await runPy(kit.dir, `
import importlib.util, json, os
spec = importlib.util.spec_from_file_location("sdk", os.environ["SDK_PATH"])
sdk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sdk)
client = sdk.BinaryClient(${JSON.stringify(server.url)}, headers={"content-type": "application/json"})
tokens = iter(["collision", "safe"])
sdk.secrets.token_hex = lambda _: next(tokens, "safe2")
client.files.create(
    inline_file=sdk.Upload(b"prefix----boundary-collision-suffix" + bytes([0, 255, 1]), "inline.bin", "application/x-inline"),
    referenced_file=sdk.Upload(bytes([2, 254, 3]), "ref.bin", "application/x-ref"),
    purpose="archive",
    auth_token="body-secret",
)
rejected = False
try:
    client.files.create(
        inline_file=sdk.Upload(b"x", "bad\\r\\nX-Injected: yes", "application/octet-stream"),
        referenced_file=sdk.Upload(b"y", "ref.bin", "application/octet-stream"),
        purpose="archive",
    )
except ValueError:
    rejected = True
print(json.dumps({"request": client.last_request, "metadata_rejected": rejected}))
`);
      expect(((py.request as Record<string, unknown>).body as Record<string, unknown>).auth_token).toBe("[REDACTED]");
      expect(py.metadata_rejected).toBe(true);
      expect(JSON.stringify(py)).not.toContain("body-secret");

      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body.includes(Buffer.from([0, 255, 1]))).toBe(true);
        expect(body.includes(Buffer.from([2, 254, 3]))).toBe(true);
        expect(body.toString("latin1")).toContain('filename="inline.bin"');
        expect(body.toString("latin1")).toContain("Content-Type: application/x-inline");
        expect(body.toString("latin1")).toContain('filename="ref.bin"');
        expect(body.toString("latin1")).toContain("Content-Type: application/x-ref");
        expect(body.toString("latin1")).toContain("body-secret");
      }
      expect(bodies[1]?.includes(Buffer.from("prefix----boundary-collision-suffix"))).toBe(true);
      expect(contentTypes[1]).toContain("boundary=----boundary-safe");
      expect(contentTypes.every((value) => /^multipart\/form-data; boundary=/.test(value))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("canonicalizes binary oracle requests and keeps in-memory observations credential-safe", async () => {
    const kit = makeKit(BINARY_SPEC);
    const server = await listen((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    const body = {
      inline_file: new MultipartUpload(new Uint8Array([0, 255, 1]), "inline.bin", "application/x-inline"),
      referenced_file: new MultipartUpload(new Uint8Array([2, 254, 3]), "ref.bin", "application/x-ref"),
      purpose: "archive",
      auth_token: "body-secret",
    };
    const steps: Step[] = [{ name: "create file", operationId: "createFile", args: {}, body }];
    try {
      const options = { baseUrl: server.url, headers: { "x-api-key": "header-secret" } };
      const http = await runHttp(kit.ir, steps, options);
      const client = await runTs(join(kit.dir, "sdk.ts"), clientClassName(kit.ir), kit.ir, steps, options);
      const report = compare(http, client, kit.ir.schemas);
      expect(report.ok).toBe(true);
      expect(JSON.stringify(report)).not.toMatch(/<credential:[a-f0-9]{64}>/);
      expect(JSON.stringify(report)).not.toMatch(/body-secret|header-secret/);
      const serialized = JSON.stringify({ http, client });
      expect(serialized).not.toMatch(/body-secret|header-secret/);
      expect(http[0]?.request?.body).toMatchObject({
        inline_file: { filename: "inline.bin", contentType: "application/x-inline", bytes: 3 },
        referenced_file: { filename: "ref.bin", contentType: "application/x-ref", bytes: 3 },
        auth_token: expect.stringMatching(/^<credential:[a-f0-9]{64}>$/),
      });
      expect(http[0]?.request?.headers["x-api-key"]).toMatch(/^<credential:[a-f0-9]{64}>$/);

      const sdkPath = join(kit.dir, "sdk.ts");
      const honestSource = kit.files["sdk.ts"] ?? "";
      const lie = honestSource.replace(
        "appendMultipartBody(fd, payload);",
        'appendMultipartBody(fd, { ...(payload as Record<string, unknown>), auth_token: "client-wrong" });',
      );
      expect(lie).not.toBe(honestSource);
      writeFileSync(sdkPath, lie);
      const dishonest = await runTs(sdkPath, clientClassName(kit.ir), kit.ir, steps, options);
      expect(compare(http, dishonest, kit.ir.schemas).ok).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("uses backoff when Retry-After-Ms is absent and honors zero, seconds, and HTTP dates", async () => {
    const kit = makeKit(RETRY_SPEC);
    const hits = new Map<string, number>();
    const server = await listen((req, res) => {
      const path = new URL(req.url ?? "/", "http://local").searchParams.get("case") ?? "absent";
      const count = (hits.get(path) ?? 0) + 1;
      hits.set(path, count);
      if (count === 1) {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (path === "zero") headers["retry-after-ms"] = "0";
        if (path === "seconds") headers["retry-after"] = "0.08";
        if (path === "date") headers["retry-after"] = new Date(Date.now() + 1_500).toUTCString();
        if (path === "negative") headers["retry-after"] = "-1";
        res.writeHead(503, headers);
        res.end(JSON.stringify({ error: "retry" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });
    try {
      const mod = await import(pathToFileURL(kit.jsPath).href);
      const Client = mod[clientClassName(kit.ir)] as new (options: object) => { items: { list: (query: object, opts: object) => Promise<unknown> } };
      const client = new Client({ baseUrl: server.url });
      const absentStarted = Date.now();
      await client.items.list({ case: "absent" }, { maxRetries: 1 });
      const absentElapsed = Date.now() - absentStarted;
      expect(absentElapsed).toBeGreaterThanOrEqual(700);
      const zeroStarted = Date.now();
      await client.items.list({ case: "zero" }, { maxRetries: 1 });
      expect(Date.now() - zeroStarted).toBeLessThan(absentElapsed);
      const secondsStarted = Date.now();
      await client.items.list({ case: "seconds" }, { maxRetries: 1 });
      expect(Date.now() - secondsStarted).toBeGreaterThanOrEqual(60);
      const dateStarted = Date.now();
      await client.items.list({ case: "date" }, { maxRetries: 1 });
      expect(Date.now() - dateStarted).toBeGreaterThanOrEqual(300);
      const negativeStarted = Date.now();
      await client.items.list({ case: "negative" }, { maxRetries: 1 });
      expect(Date.now() - negativeStarted).toBeGreaterThanOrEqual(700);
    } finally {
      await server.close();
    }
  });

  it("parses Python Retry-After zero, malformed, negative, and HTTP-date values through one policy", async () => {
    const kit = makeKit(RETRY_SPEC);
    const parsed = await runPy(kit.dir, `
import datetime, email.utils, importlib.util, json, os
spec = importlib.util.spec_from_file_location("sdk", os.environ["SDK_PATH"])
sdk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sdk)
now = 1700000000.0
sdk.time.time = lambda: now
http_date = email.utils.format_datetime(datetime.datetime.fromtimestamp(now + 5, datetime.timezone.utc), usegmt=True)
print(json.dumps({
    "zero": sdk._retry_after_ms({"Retry-After-Ms": "0"}),
    "malformed": sdk._retry_after_ms({"Retry-After": "not-a-date"}),
    "negative": sdk._retry_after_ms({"Retry-After": "-1"}),
    "infinite_ms": sdk._retry_after_ms({"Retry-After-Ms": "Infinity"}),
    "infinite_seconds": sdk._retry_after_ms({"Retry-After": "Infinity"}),
    "date": sdk._retry_after_ms({"Retry-After": http_date}),
    "invalid_ms_date": sdk._retry_after_ms({"Retry-After-Ms": "bad", "Retry-After": http_date}),
    "malformed_delay": sdk._retry_delay(0, {"Retry-After": "not-a-date"}),
    "negative_delay": sdk._retry_delay(0, {"Retry-After": "-1"}),
}))
`);
    expect(parsed).toMatchObject({
      zero: 0,
      malformed: null,
      negative: null,
      infinite_ms: null,
      infinite_seconds: null,
      date: 5_000,
      invalid_ms_date: 5_000,
    });
    expect(parsed.malformed_delay as number).toBeGreaterThanOrEqual(0.8);
    expect(parsed.negative_delay as number).toBeGreaterThanOrEqual(0.8);
  });
});
