import { tsSdkSource } from "./helpers/kit-source.js";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { seededIds } from "./helpers/reference.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { validateValue } from "../src/legacy-emit/shared.js";
import { writeGenerated } from "../src/write.js";
import { scoreDirectory } from "../bench/lab/dx-score.js";
import { startReferenceServer } from "../src/serve.js";

const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const ir = parseOpenApi("harbor", spec);

type RequestOpts = { maxRetries?: number; timeout?: number; signal?: AbortSignal; idempotencyKey?: string };
type HarborClient = {
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  lastRequest?: { headers: Record<string, string> };
  customers: {
    get: (id: string, opts?: RequestOpts) => Promise<{ phone: string | null }>;
    create: (body: { email: string; name: string }, opts?: RequestOpts) => Promise<unknown>;
  };
};

async function loadHarborClient() {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-sdk-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  const source = readFileSync(join(dir, "sdk.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  const out = join(dir, ".sdk.js");
  writeFileSync(out, js);
  const mod = await import(pathToFileURL(out).href);
  return {
    dir,
    source,
    AuthenticationError: mod.AuthenticationError as typeof Error,
    RateLimitError: mod.RateLimitError as typeof Error,
    TimeoutError: mod.TimeoutError as typeof Error,
    NotFoundError: mod.NotFoundError as typeof Error,
    ConflictError: mod.ConflictError as typeof Error,
    Client: mod[clientClassName(ir)] as new (opts: { baseUrl: string; apiKey?: string; maxRetries?: number; timeout?: number }) => HarborClient,
  };
}

async function serve429(afterMs: number): Promise<{ url: string; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits += 1;
    if (hits === 1) {
      res.writeHead(429, { "retry-after-ms": String(afterMs), "content-type": "application/json" });
      res.end(JSON.stringify({ error: "slow" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "c1", email: "a@b.c", name: "A", created_at: "t", phone: null }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("need a TCP port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    hits: () => hits,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

describe("generated TypeScript client behavior", () => {
  it("emits nullable IR fields as string | null", () => {
    const phone = ir.schemas.Customer;
    expect(phone?.kind).toBe("object");
    if (phone?.kind !== "object") throw new Error("Customer missing");
    expect(phone.properties.phone).toEqual({ kind: "string", nullable: true });
    expect(validateValue(phone.properties.phone!, null)).toBe(null);
    expect(() => validateValue({ kind: "string", nullable: false }, null)).toThrow(/expected string/);
    const files = generateSurfaces(ir).files;
    expect(files["sdk/models/customers.ts"]).toMatch(/phone\??: string \| null/);
    expect(files["src/harbor/types/customers.py"]).toMatch(/phone: Optional\[str\]|phone: NotRequired\[Optional\[str\]\]|phone: str \| None|phone: NotRequired\[str \| None\]/);
  });

  it("sleeps for Retry-After before the second GET (TS-03, IR-01)", async () => {
    const { Client } = await loadHarborClient();
    const server = await serve429(80);
    try {
      const client = new Client({ baseUrl: server.url, apiKey: "t" });
      const started = Date.now();
      const row = await client.customers.get("c1");
      expect(Date.now() - started).toBeGreaterThanOrEqual(80);
      expect(server.hits()).toBe(2);
      expect(row.phone).toBe(null);
    } finally {
      await server.close();
    }
  });

  it("maxRetries 0 does not retry a 429 (TS-04)", async () => {
    const { Client } = await loadHarborClient();
    const server = await serve429(80);
    try {
      const client = new Client({ baseUrl: server.url, apiKey: "t", maxRetries: 0 });
      await expect(client.customers.get("c1")).rejects.toMatchObject({ status: 429 });
      expect(server.hits()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("per-request maxRetries 0 overrides the client default (TS-04)", async () => {
    const { Client } = await loadHarborClient();
    const server = await serve429(80);
    try {
      const client = new Client({ baseUrl: server.url, apiKey: "t", maxRetries: 3 });
      await expect(client.customers.get("c1", { maxRetries: 0 })).rejects.toMatchObject({ status: 429 });
      expect(server.hits()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("throws NotFoundError on 404 and ConflictError on 409 against a reference server", async () => {
    const { Client, NotFoundError, ConflictError } = await loadHarborClient();
    const missing = await serveStatus(404);
    const clash = await serveStatus(409);
    try {
      const gone = new Client({ baseUrl: missing.url, apiKey: "t", maxRetries: 0 });
      await expect(gone.customers.get("c1")).rejects.toBeInstanceOf(NotFoundError);
      const client = new Client({ baseUrl: clash.url, apiKey: "t", maxRetries: 0 });
      await expect(client.customers.get("c1")).rejects.toBeInstanceOf(ConflictError);
    } finally {
      await missing.close();
      await clash.close();
    }
  });

  it("throws AuthenticationError on 401 and RateLimitError on 429 (TS-02)", async () => {
    const { Client, AuthenticationError, RateLimitError } = await loadHarborClient();
    const auth = await serveStatus(401);
    const limited = await serve429(20);
    try {
      const denied = new Client({ baseUrl: auth.url, apiKey: "t", maxRetries: 0 });
      await expect(denied.customers.get("c1")).rejects.toBeInstanceOf(AuthenticationError);
      const client = new Client({ baseUrl: limited.url, apiKey: "t", maxRetries: 0 });
      await expect(client.customers.get("c1")).rejects.toBeInstanceOf(RateLimitError);
    } finally {
      await auth.close();
      await limited.close();
    }
  });

  it("exposes branchable fields on typed errors from live HTTP (TS-17 TS-18)", async () => {
    const { Client, AuthenticationError, RateLimitError } = await loadHarborClient();
    const auth = await serveStatus(401);
    const limited = await serve429(20);
    try {
      const denied = new Client({ baseUrl: auth.url, apiKey: "t", maxRetries: 0 });
      await denied.customers.get("c1").then(
        () => {
          throw new Error("expected 401");
        },
        (err: { kind?: string; headers?: Headers; body?: unknown }) => {
          expect(err).toBeInstanceOf(AuthenticationError);
          // The native runtime names the kind from runtime/contract.json (design-pr6 5.6).
          expect(err.kind).toBe("authentication");
          expect(err.headers?.get("content-type")).toMatch(/json/);
          expect(err.body).toEqual({ error: "no" });
        },
      );
      const client = new Client({ baseUrl: limited.url, apiKey: "t", maxRetries: 0 });
      await client.customers.get("c1").then(
        () => {
          throw new Error("expected 429");
        },
        (err: { kind?: string; retryable?: boolean; headers?: Headers }) => {
          expect(err).toBeInstanceOf(RateLimitError);
          expect(err.kind).toBe("rate-limit");
          expect(err.retryable).toBe(true);
          // The native error has no retryAfter field: the wait the server asked for stays on the headers.
          expect(err.headers?.get("retry-after-ms")).toBe("20");
        },
      );
    } finally {
      await auth.close();
      await limited.close();
    }
  });

  it("carries the caller key across a retry and invents none without it (TS-05)", async () => {
    const { Client } = await loadHarborClient();
    const keys: string[] = [];
    const server = createServer((req, res) => {
      keys.push(String(req.headers["idempotency-key"] ?? ""));
      if (keys.length <= 2) {
        res.writeHead(429, { "retry-after-ms": "20", "content-type": "application/json" });
        res.end(JSON.stringify({ error: "slow" }));
        return;
      }
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `c${keys.length}`, email: "a@b.c", name: "A", created_at: "t", phone: null }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("need a TCP port");
    try {
      const client = new Client({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "t" });
      // No key means nothing the server could dedupe on, so the POST goes out once and the 429 comes back.
      await expect(client.customers.create({ email: "a@b.c", name: "A" })).rejects.toMatchObject({ status: 429 });
      expect(keys).toEqual([""]);
      // A caller key makes the replay safe, and it is the same key on every attempt.
      await client.customers.create({ email: "b@c.d", name: "B" }, { idempotencyKey: "evt-9" });
      expect(keys).toEqual(["", "evt-9", "evt-9"]);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it("aborts a hung GET when timeout elapses (TS-06)", async () => {
    const { Client, TimeoutError } = await loadHarborClient();
    const server = createServer(() => undefined);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("need a TCP port");
    try {
      const client = new Client({ baseUrl: `http://127.0.0.1:${address.port}`, apiKey: "t", timeout: 80, maxRetries: 0 });
      const started = Date.now();
      await expect(client.customers.get("c1")).rejects.toBeInstanceOf(TimeoutError);
      const elapsed = Date.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(80);
      expect(elapsed).toBeLessThan(2000);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it("exposes lastResponse after a Harbor GET (TS-10)", async () => {
    const { Client } = await loadHarborClient();
    const server = await startReferenceServer(ir);
    try {
      const client = new Client({ baseUrl: server.url, apiKey: server.token });
      const [id] = await seededIds(server, "/v1/customers");
      // No per-call state on the client (design-pr6 4.12): the response travels with the result.
      const call = client.customers.get(id!) as unknown as { withResponse(): Promise<{ response: Response }> };
      const { response } = await call.withResponse();
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/json/);
    } finally {
      await server.close();
    }
  });

  it("puts every spec summary on the generated method (TS-14)", () => {
    const files = generateSurfaces(ir).files;
    const source = tsSdkSource(files);
    const summaries = ir.resources.flatMap((resource) => resource.operations.map((op) => op.summary).filter((row): row is string => Boolean(row)));
    expect(summaries.length).toBeGreaterThan(3);
    for (const summary of summaries) {
      expect(source).toContain(`/** ${summary} \``);
    }
    expect((source.match(/^  \/\*\*/gm) ?? []).length).toBeGreaterThanOrEqual(summaries.length);
  });

  it("declares resource method signatures and examples instead of operation-id passthrough", () => {
    const files = generateSurfaces(ir).files;
    const source = tsSdkSource(files);
    expect(source).not.toMatch(/Parameters</);
    expect(source).not.toMatch(/ReturnType</);
    expect(source).toMatch(/^  get\(id: string, options\?: RequestOptions\): APIPromise</m);
    // Native method docs are one line (summary and route) and end with the pack's example call (LanguagePack.example).
    expect(source).toMatch(/^  \/\*\* .* @example const result = await client\.customers\.get\("[^"]+"\); \*\/\n  get\(id: string/m);
    expect(source).toMatch(/@example for await \(const item of client\.\w+\.list\([^\n]*\)\) console\.log\(item\);/);
    // The status classes carry the error body type parameter a kit with a declared error schema fills.
    expect(files["sdk/core/errors.ts"]).toMatch(/export class AuthenticationError<Body = unknown> extends ApiError<Body>/);
  });

  it("scores Harbor TS-02 through TS-06, TS-10, and TS-14 through TS-18 pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-dx-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const report = scoreDirectory(dir);
    for (const id of ["TS-02", "TS-03", "TS-04", "TS-05", "TS-06", "TS-10", "TS-14", "TS-15", "TS-16", "TS-17", "TS-18"]) {
      expect(report.results.find((row) => row.id === id)?.status, id).toBe("pass");
    }
  });
});

async function serveStatus(status: number): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "no" }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("need a TCP port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((done) => server.close(() => done())),
  };
}
