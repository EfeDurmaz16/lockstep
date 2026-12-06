import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { pythonArgv } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";
import { editKit, engineCheck, kitFilesEnding } from "./helpers/engine-check.js";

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
  const ir = specView("runtime", spec);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-runtime-"));
  const files = viewKit(ir, { sanitizeIds: true }).files;
  writeGenerated(dir, files);
  // The kit's compiled TypeScript entry (design-pr6 1.3); sdk.ts is a re-export of the module tree.
  return { ir, dir, files, jsPath: join(dir, "dist/sdk/index.mjs") };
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
  const result = await run(python.command, [...python.args, "-c", `import sys\nsys.path.insert(0, ${JSON.stringify(dir)})\nimport sdk\n${source}`], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    timeout: 30_000,
  });
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

/*
 * design-pr6 6.8, the assertions this file rewrote:
 *   client.lastRequest / client.last_request redaction (b, removed: a native client keeps no call state; what the
 *     wire carried is asserted on the server, and the public diagnostics are the error's redacted headers and body)
 *   positional Python construction, token=, headers= (b, api_key= and default_headers=)
 *   sdk.ts/sdk.py upload type text (b, the kits are driven with real uploads); the multipart boundary-collision
 *     probe through a patched sdk.secrets.token_hex (c, runtime internals; the boundary rule lives in the runtime)
 *   the dishonest client made by patching sdk.ts text (b, made through the kit's own user-owned hooks file)
 *   backoff floors of the old 1 s base (b: the contract's 500 ms base with 25 percent jitter, CHANGELOG)
 *   sdk._retry_after_ms / sdk._retry_delay / sdk.time (c, private helpers; the same policy is driven through the
 *     Python client over a socket below, and by retry/retry-after-* and pure/backoff vectors (a))
 */

describe("generated runtime correctness", () => {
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
      // Body keys the contract redacts (runtime/contract.json redact.bodyKeyPattern, pure/redact-body-keys-nested).
      res.end(JSON.stringify({ error: "denied", access_token: "response-body-secret", nested: { client_secret: "nested-secret" } }));
    });
    try {
      const mod = await import(pathToFileURL(kit.jsPath).href);
      const Client = mod[clientClassName(kit.ir)] as new (options: object) => unknown;
      const client = new Client({
        baseUrl: server.url,
        apiKey: "query-secret",
        maxRetries: 0,
        defaultHeaders: { Authorization: "Bearer header-secret", Cookie: "session=cookie-secret", "X-API-Key": "header-api-secret" },
      }) as { items: { list: () => Promise<unknown> } };
      let failure: unknown;
      try {
        await client.items.list();
      } catch (error) {
        failure = error;
      }
      const tsError = failure as { headers: Headers | Record<string, string>; body: Record<string, unknown>; message: string };
      const tsHeaders = tsError.headers instanceof Headers ? Object.fromEntries(tsError.headers.entries()) : tsError.headers;
      expect(tsHeaders.authorization).toBe("[REDACTED]");
      expect(tsHeaders["x-api-key"]).toBe("[REDACTED]");
      expect(tsError.body).toMatchObject({ access_token: "[REDACTED]", nested: { client_secret: "[REDACTED]" } });
      expect(JSON.stringify({ message: tsError.message, body: tsError.body, headers: tsHeaders })).not.toMatch(/query-secret|response-body-secret|response-api-secret|nested-secret/);

      const py = await runPy(kit.dir, `
import json
client = sdk.SecretsClient(base_url=${JSON.stringify(server.url)}, api_key="query-secret", max_retries=0, default_headers={"Authorization": "Bearer header-secret", "Cookie": "session=cookie-secret", "X-API-Key": "header-api-secret"})
try:
    client.items.list()
except sdk.AuthenticationError as error:
    print(json.dumps({"message": str(error), "error_headers": error.headers, "error_body": error.body}))
`);
      expect(Object.values(py.error_headers as Record<string, string>)).not.toContain("response-api-secret");
      expect(py.error_body).toMatchObject({ access_token: "[REDACTED]", nested: { client_secret: "[REDACTED]" } });
      expect(JSON.stringify(py)).not.toMatch(/query-secret|response-body-secret|nested-secret/);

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
      // The CLI takes JSON, which carries no file object. Since the PR 7 fix-gates stage, as on the MCP server (the
      // same bridge) and in the contract (src/contract/params.ts multipartBytes), a text value of a binary field goes
      // out as a file part of those bytes, named for its field and typed application/octet-stream. Before, the CLI
      // refused it (the legacy cli.ts sent callers to the SDKs) while the legacy MCP server sent it.
      const identity = (JSON.parse(kit.files["agent/table/index.json"] ?? "{}") as { identity: { baseUrlEnv: string; bins: { cli: string } } }).identity;
      const cli = await run(process.execPath, [join(kit.dir, `bin/${identity.bins.cli}.mjs`), "files", "create", "--data", JSON.stringify({ inline_file: "abc", referenced_file: "xyz", purpose: "archive" }), "--yes", "--json"], {
        env: { PATH: process.env.PATH ?? "", HOME: kit.dir, [identity.baseUrlEnv]: server.url },
      }).then(() => ({ code: 0, stderr: "" }), (error: { code: number; stderr: string }) => error);
      expect(cli.code, cli.stderr).toBe(0);
      expect(bodies).toHaveLength(1);
      const cliBody = bodies.shift()!.toString("latin1");
      contentTypes.shift();
      expect(cliBody).toContain('name="inline_file"; filename="inline_file"\r\nContent-Type: application/octet-stream\r\n\r\nabc\r\n');
      expect(cliBody).toContain('name="referenced_file"; filename="referenced_file"\r\nContent-Type: application/octet-stream\r\n\r\nxyz\r\n');
      expect(cliBody).toContain('name="purpose"\r\n\r\narchive\r\n');
      // `bodies` ends with the SDK uploads only.
      // An upload has no example value to show, so the golden path leaves it out of the README quickstart.
      expect(kit.files["README.md"]).toContain("This API has no operation the kit can call with the spec's own values");

      const mod = await import(pathToFileURL(kit.jsPath).href);
      const Client = mod[clientClassName(kit.ir)] as new (options: object) => { files: { create: (body: object) => Promise<unknown> } };
      const client = new Client({ baseUrl: server.url, defaultHeaders: { "content-type": "application/json" } });
      await client.files.create({
        inline_file: new File([new Uint8Array([0, 255, 1])], "inline.bin", { type: "application/x-inline" }),
        referenced_file: new File([new Uint8Array([2, 254, 3])], "ref.bin", { type: "application/x-ref" }),
        purpose: "archive",
        auth_token: "body-secret",
      });

      const py = await runPy(kit.dir, `
import json
client = sdk.BinaryClient(base_url=${JSON.stringify(server.url)}, default_headers={"content-type": "application/json"})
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
except sdk.ValidationError:
    rejected = True
print(json.dumps({"metadata_rejected": rejected}))
`);
      expect(py.metadata_rejected).toBe(true);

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
      // A file that fails its metadata check never reaches the wire, and the boundary occurs in no part.
      contentTypes.forEach((value, index) => {
        const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(value)?.[1];
        expect(boundary).toBeDefined();
        const body = bodies[index]!.toString("latin1");
        expect(body.split(`--${boundary}`).length - 1).toBe(5);
      });
    } finally {
      await server.close();
    }
  });

  it("sends the multipart bodies check plans, and a planted part lie in the built kit is caught on the TypeScript SDK", async () => {
    // The evidence engine in process: cases derived from the spec, the kit's built TypeScript SDK as
    // the subject, the stand-in behind a recording proxy, and the judge comparing the decoded parts
    // with each case's input.
    const honest = await engineCheck(BINARY_SPEC, { subjects: ["ts"] });
    expect(honest.failures).toEqual([]);
    expect(honest.ok).toBe(true);
    expect(honest.verdict?.findings.filter((finding) => finding.subject === "sdk:typescript")).toEqual([]);

    // The SDK entry is dist/sdk/index.mjs; a bundle that carries the same line gets the plant too.
    const lie = await engineCheck(BINARY_SPEC, {
      subjects: ["ts"],
      edit: (dir) => {
        // The native runtime encodes every multipart body in one place (sdk/core/request.ts, built to dist).
        const call = "encodeMultipart(body, spec.files ?? [], boundary())";
        const built = kitFilesEnding(dir, "js").filter((name) => name.startsWith("dist/") && readFileSync(join(dir, name), "utf8").includes(call));
        expect(built).toContain("dist/sdk/core/request.mjs");
        for (const name of built) editKit(dir, name, (text) => text.replaceAll(call, 'encodeMultipart({ ...body, auth_token: "client-wrong" }, spec.files ?? [], boundary())'));
      },
    });
    expect(lie.ok).toBe(false);
    // A case that gave auth_token sees it changed; a case that did not sees a part the caller never gave.
    expect(lie.failures).toEqual(["LS-REQ-BODY-FIELD-ADDED sdk:typescript POST /files", "LS-REQ-BODY-FIELD-CHANGED sdk:typescript POST /files"]);
  }, 240_000);

  it("uses backoff when Retry-After-Ms is absent and honors zero, seconds, and HTTP dates", async () => {
    const kit = makeKit(RETRY_SPEC);
    const server = await retryServer();
    try {
      const mod = await import(pathToFileURL(kit.jsPath).href);
      const Client = mod[clientClassName(kit.ir)] as new (options: object) => { items: { list: (params: object, opts: object) => Promise<unknown> } };
      const client = new Client({ baseUrl: server.url });
      const timed = async (name: string): Promise<number> => {
        const started = Date.now();
        await client.items.list({ case: name }, { maxRetries: 1 });
        return Date.now() - started;
      };
      const absent = await timed("absent");
      // The contract's first backoff: 500 ms with 25 percent jitter.
      expect(absent).toBeGreaterThanOrEqual(BACKOFF_FLOOR_MS);
      expect(await timed("zero")).toBeLessThan(absent);
      expect(await timed("seconds")).toBeGreaterThanOrEqual(60);
      expect(await timed("date")).toBeGreaterThanOrEqual(300);
      // A negative or malformed Retry-After falls back to backoff, not to zero.
      expect(await timed("negative")).toBeGreaterThanOrEqual(BACKOFF_FLOOR_MS);
      expect(await timed("malformed")).toBeGreaterThanOrEqual(BACKOFF_FLOOR_MS);
    } finally {
      await server.close();
    }
  });

  it("applies the same Retry-After policy in the Python client", async () => {
    const kit = makeKit(RETRY_SPEC);
    const server = await retryServer();
    try {
      const parsed = await runPy(kit.dir, `
import json, time
client = sdk.RetryClient(base_url=${JSON.stringify(server.url)})
out = {}
for name in ("absent", "zero", "seconds", "date", "negative", "malformed"):
    started = time.monotonic()
    client.items.list(case_=name, max_retries=1)
    out[name] = int((time.monotonic() - started) * 1000)
print(json.dumps(out))
`) as Record<string, number>;
      expect(parsed.absent).toBeGreaterThanOrEqual(BACKOFF_FLOOR_MS);
      expect(parsed.zero).toBeLessThan(parsed.absent!);
      expect(parsed.seconds).toBeGreaterThanOrEqual(60);
      expect(parsed.date).toBeGreaterThanOrEqual(300);
      expect(parsed.negative).toBeGreaterThanOrEqual(BACKOFF_FLOOR_MS);
      expect(parsed.malformed).toBeGreaterThanOrEqual(BACKOFF_FLOOR_MS);
    } finally {
      await server.close();
    }
  });
});

const BACKOFF_FLOOR_MS = 375;

/** 503 once per case with the case's retry header, then 200. */
async function retryServer() {
  const hits = new Map<string, number>();
  return listen((req, res) => {
    const path = new URL(req.url ?? "/", "http://local").searchParams.get("case") ?? "absent";
    const count = (hits.get(path) ?? 0) + 1;
    hits.set(path, count);
    if (count === 1) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (path === "zero") headers["retry-after-ms"] = "0";
      if (path === "seconds") headers["retry-after"] = "0.08";
      if (path === "date") headers["retry-after"] = new Date(Date.now() + 1_500).toUTCString();
      if (path === "negative") headers["retry-after"] = "-1";
      if (path === "malformed") headers["retry-after"] = "not-a-date";
      res.writeHead(503, headers);
      res.end(JSON.stringify({ error: "retry" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end("[]");
  });
}
