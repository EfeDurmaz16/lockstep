import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { buildSurfacePlan } from "./helpers/compat.js";
import { runHttp } from "./helpers/legacy/harness.js";
import { writeGenerated } from "../src/write.js";

type APIResponse<T> = { data: T; response: Response; requestId?: string };
type APIPromise<T = unknown> = Promise<T> & {
  withResponse(): Promise<APIResponse<T>>;
  asResponse(): Promise<Response>;
};
type RuntimeClient = {
  raw: Record<string, (...args: unknown[]) => APIPromise>;
};
type ErrorClass = abstract new (...args: never[]) => Error;
type ClientOptions = {
  baseUrl: string;
  token?: string;
  auth?: unknown;
  headers?: Record<string, string>;
  maxRetries?: number;
  timeout?: number;
  fetch?: (input: Parameters<typeof fetch>[0] | URL, init?: RequestInit) => Promise<Response>;
  transport?: { send(request: Request, context: { attempt: number }): Promise<Response> };
  retryPolicy?: {
    backoff?: (context: { attempt: number; response?: Response; error?: unknown; retryAfter?: number }) => number;
    sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    maxElapsedTime?: number;
  };
};
type Runtime = {
  Client: new (options: ClientOptions) => RuntimeClient;
  raw: Record<string, string>;
  errors: Record<string, ErrorClass>;
};

const authFixture = JSON.parse(readFileSync(resolve("test/fixtures/auth-authority.openapi.json"), "utf8")) as Record<string, unknown>;
const paths = authFixture.paths as Record<string, unknown>;
paths["/and"] = {
  get: {
    operationId: "getAnd",
    security: [{ CookieKey: [], HeaderKey: [] }],
    responses: { "200": { description: "ok" } },
  },
};
paths["/write"] = {
  post: {
    operationId: "createWrite",
    security: [{ BearerAuth: [] }],
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["value"],
            properties: { value: { type: "string" } },
          },
        },
      },
    },
    responses: { "200": { description: "ok" } },
  },
};

async function loadRuntime(): Promise<Runtime> {
  const ir = parseOpenApi("auth-authority.openapi.json", JSON.stringify(authFixture));
  const dir = mkdtempSync(join(tmpdir(), "lockstep-transport-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  const source = readFileSync(join(dir, "sdk.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  const output = join(dir, "sdk.mjs");
  writeFileSync(output, js);
  const mod = await import(pathToFileURL(output).href) as Record<string, unknown>;
  const raw = Object.fromEntries(buildSurfacePlan(ir).operations.map((operation) => [operation.operationId, operation.raw.ts]));
  const errorNames = [
    "ApiError",
    "AuthenticationError",
    "AuthProviderError",
    "TimeoutError",
    "RequestAbortedError",
    "ApiConnectionError",
    "InternalServerError",
    "ResponseDecodeError",
    "ConflictError",
  ];
  return {
    Client: mod[clientClassName(ir)] as Runtime["Client"],
    raw,
    errors: Object.fromEntries(errorNames.map((name) => [name, mod[name] as ErrorClass])),
  };
}

async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    }),
  };
}

function json(response: ServerResponse, status = 200, body: unknown = { ok: true }): void {
  response.writeHead(status, { "content-type": "application/json", "x-request-id": "req_transport" });
  response.end(JSON.stringify(body));
}

function call(runtime: Runtime, client: RuntimeClient, operationId: string, ...args: unknown[]): APIPromise {
  const method = client.raw[runtime.raw[operationId] ?? ""];
  if (!method) throw new Error(`missing generated raw method for ${operationId}`);
  return method(...args);
}

async function rejection(promise: Promise<unknown>): Promise<Error & Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error as Error & Record<string, unknown>;
    throw new Error("generated client rejected with a non-Error value");
  }
  throw new Error("expected generated client call to reject");
}

describe("generated TypeScript transport behavior", () => {
  it("keeps APIPromise accessors on one request and leaves the cloned response readable", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((_request, response) => {
      hits += 1;
      json(response, 200, { hit: hits });
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, auth: { kind: "bearer", token: "secret" } });
      const request = call(runtime, client, "getInherited");
      const [data, result] = await Promise.race([
        Promise.all([request, request.withResponse()]),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error(`APIPromise did not settle; HTTP hits=${hits}`)), 1_000)),
      ]);
      expect(data).toEqual({ hit: 1 });
      expect(result.data).toEqual(data);
      expect(result.requestId).toBe("req_transport");
      expect(await result.response.json()).toEqual(data);
      expect(hits).toBe(1);

      const rawRequest = call(runtime, client, "getInherited");
      const [rawData, response] = await Promise.all([rawRequest, rawRequest.asResponse()]);
      expect(rawData).toEqual({ hit: 2 });
      expect(await response.json()).toEqual(rawData);
      expect(hits).toBe(2);
    } finally {
      await server.close();
    }
  });

  it("returns an invalid-JSON 200 through asResponse without parsing or a second request", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((_request, response) => {
      hits += 1;
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "req_raw" });
      response.end("not-json");
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url });
      const request = call(runtime, client, "getPublic");
      expect(request).toBeInstanceOf(Promise);
      const response = await request.asResponse();
      expect(response.status).toBe(200);
      expect(response.headers.get("x-request-id")).toBe("req_raw");
      expect(await response.text()).toBe("not-json");
      expect(hits).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("transfers sole REST asResponse body ownership at headers without parsing or extending the attempt", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((_request, response) => {
      hits += 1;
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "req_owned" });
      response.flushHeaders();
      setTimeout(() => response.end(JSON.stringify({ owned: true })), 80);
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, timeout: 25, maxRetries: 0 });
      const response = await call(runtime, client, "getPublic").asResponse();
      expect(await response.json()).toEqual({ owned: true });
      expect(hits).toBe(1);
    } finally {
      await server.close();
    }
  });

  it.each(["ordinary", "withResponse"] as const)("keeps the attempt timeout active while %s access consumes a delayed body", async (surface) => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((_request, response) => {
      hits += 1;
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "req_delayed" });
      response.flushHeaders();
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, timeout: 30, maxRetries: 1 });
      const request = call(runtime, client, "getPublic");
      const pending = surface === "ordinary" ? request : request.withResponse();
      const error = await rejection(Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("delayed body did not honor the attempt timeout")), 1_000)),
      ]));
      expect(error).toBeInstanceOf(runtime.errors.TimeoutError);
      expect(hits).toBe(1);
    } finally {
      await server.close();
    }
  });

  it.each(["ordinary", "withResponse"] as const)("keeps caller cancellation through %s body consumption and removes its listener", async (surface) => {
    const runtime = await loadRuntime();
    let hits = 0;
    let headersResolve!: () => void;
    const headers = new Promise<void>((resolveHeaders) => { headersResolve = resolveHeaders; });
    const server = await listen((_request, response) => {
      hits += 1;
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "req_aborted" });
      response.flushHeaders();
      headersResolve();
    });
    const controller = new AbortController();
    const signal = controller.signal;
    const originalAdd = signal.addEventListener.bind(signal);
    const originalRemove = signal.removeEventListener.bind(signal);
    let added = 0;
    let removed = 0;
    Object.defineProperty(signal, "addEventListener", {
      configurable: true,
      value(...args: unknown[]) {
        if (args[0] === "abort") added += 1;
        return Reflect.apply(originalAdd, signal, args);
      },
    });
    Object.defineProperty(signal, "removeEventListener", {
      configurable: true,
      value(...args: unknown[]) {
        if (args[0] === "abort") removed += 1;
        return Reflect.apply(originalRemove, signal, args);
      },
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, timeout: 1_000, maxRetries: 1 });
      const request = call(runtime, client, "getPublic", { signal });
      const pending = surface === "ordinary" ? request : request.withResponse();
      const settled = rejection(Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("delayed body did not honor caller cancellation")), 1_000)),
      ]));
      await headers;
      await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 20));
      controller.abort("caller stopped after headers");
      const error = await settled;
      expect(error).toBeInstanceOf(runtime.errors.RequestAbortedError);
      expect(hits).toBe(1);
      expect(added).toBe(2);
      expect(removed).toBe(added);
    } finally {
      await server.close();
    }
  });

  it("preserves typed final error metadata and redacts response diagnostics", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((_request, response) => {
      hits += 1;
      response.writeHead(401, {
        "content-type": "application/json",
        "set-cookie": "session=server-secret",
        "x-request-id": "req_denied",
        "x-trace": "trace-safe",
      });
      response.end(JSON.stringify({ error: { message: "access denied", api_token: "server-secret" } }));
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, auth: { kind: "bearer", token: "client-secret" }, maxRetries: 0 });
      const error = await rejection(call(runtime, client, "getInherited").asResponse());
      expect(error).toBeInstanceOf(runtime.errors.AuthenticationError);
      expect(error).toMatchObject({
        status: 401,
        type: "authentication_error",
        requestId: "req_denied",
        body: { error: { message: "access denied", api_token: "[REDACTED]" } },
      });
      expect(error.message).toContain("access denied");
      expect(error.headers).toMatchObject({ "set-cookie": "[REDACTED]", "x-request-id": "req_denied", "x-trace": "trace-safe" });
      expect(JSON.stringify(error)).not.toContain("server-secret");
      expect(JSON.stringify(error)).not.toContain("client-secret");
      expect(hits).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("keeps concurrent response data and request IDs bound to their own calls", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((_request, response) => {
      const hit = ++hits;
      const send = () => {
        response.writeHead(200, { "content-type": "application/json", "x-request-id": `req_${hit}` });
        response.end(JSON.stringify({ hit }));
      };
      if (hit === 1) setTimeout(send, 40);
      else send();
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, auth: { kind: "bearer", token: "secret" } });
      const first = call(runtime, client, "getInherited").withResponse();
      const second = call(runtime, client, "getInherited").withResponse();
      const [slow, fast] = await Promise.all([first, second]);
      expect(slow.data).toEqual({ hit: 1 });
      expect(slow.requestId).toBe("req_1");
      expect(await slow.response.json()).toEqual({ hit: 1 });
      expect(fast.data).toEqual({ hit: 2 });
      expect(fast.requestId).toBe("req_2");
      expect(await fast.response.json()).toEqual({ hit: 2 });
      expect(hits).toBe(2);
    } finally {
      await server.close();
    }
  });

  it("uses an injected fetch or Transport exactly once and rejects configuring both", async () => {
    const runtime = await loadRuntime();
    const server = await listen((_request, response) => json(response));
    const fetchRequests: Request[] = [];
    const transportAttempts: number[] = [];
    try {
      const injectedFetch = async (input: Parameters<typeof fetch>[0] | URL, init?: RequestInit): Promise<Response> => {
        fetchRequests.push(input instanceof Request ? input : new Request(input, init));
        return globalThis.fetch(input, init);
      };
      const fetchClient = new runtime.Client({
        baseUrl: server.url,
        auth: { kind: "bearer", token: "fetch-token" },
        fetch: injectedFetch,
      });
      await call(runtime, fetchClient, "getInherited");
      expect(fetchRequests).toHaveLength(1);
      expect(fetchRequests[0]?.redirect).toBe("manual");

      const transportClient = new runtime.Client({
        baseUrl: server.url,
        auth: { kind: "bearer", token: "transport-token" },
        transport: {
          async send(request, context) {
            transportAttempts.push(context.attempt);
            return globalThis.fetch(request);
          },
        },
      });
      await call(runtime, transportClient, "getInherited");
      expect(transportAttempts).toEqual([0]);
      expect(() => new runtime.Client({ baseUrl: server.url, fetch: injectedFetch, transport: { send: async () => new Response() } })).toThrow(
        /fetch or transport/,
      );
    } finally {
      await server.close();
    }
  });

  it("honors inherited, AND, query, public, and OR auth authority", async () => {
    const runtime = await loadRuntime();
    const seen: Array<{ path: string; authorization?: string; apiKey?: string; cookie?: string }> = [];
    const server = await listen((request, response) => {
      const url = new URL(request.url ?? "/", "http://local");
      seen.push({
        path: url.pathname + url.search,
        authorization: request.headers.authorization,
        apiKey: request.headers["x-api-key"] as string | undefined,
        cookie: request.headers.cookie,
      });
      json(response);
    });
    try {
      const inherited = new runtime.Client({ baseUrl: server.url, auth: { kind: "bearer", token: "bearer-one" } });
      await call(runtime, inherited, "getInherited");

      const and = new runtime.Client({
        baseUrl: server.url,
        auth: {
          CookieKey: { kind: "apiKey", value: "cookie-one" },
          HeaderKey: { kind: "apiKey", value: "header-one" },
        },
      });
      await call(runtime, and, "getAnd");

      const query = new runtime.Client({ baseUrl: server.url, auth: { kind: "apiKey", value: "query-one" } });
      await call(runtime, query, "getQuery");

      let publicProviderCalls = 0;
      const publicClient = new runtime.Client({
        baseUrl: server.url,
        auth: () => {
          publicProviderCalls += 1;
          throw new Error("public auth must not resolve");
        },
      });
      await call(runtime, publicClient, "getPublic");

      const orClient = new runtime.Client({
        baseUrl: server.url,
        auth: {
          CookieKey: { kind: "apiKey", value: "cookie-or" },
          HeaderKey: { kind: "apiKey", value: "header-or" },
        },
      });
      await call(runtime, orClient, "getInherited");

      expect(seen).toEqual([
        { path: "/inherited", authorization: "Bearer bearer-one", apiKey: undefined, cookie: undefined },
        { path: "/and", authorization: undefined, apiKey: "header-one", cookie: "session=cookie-one" },
        { path: "/query?api_key=query-one", authorization: undefined, apiKey: undefined, cookie: undefined },
        { path: "/public", authorization: undefined, apiKey: undefined, cookie: undefined },
        { path: "/inherited", authorization: undefined, apiKey: "header-or", cookie: "session=cookie-or" },
      ]);
      expect(publicProviderCalls).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("authenticates optional-auth operations with supplied credentials and stays anonymous without them", async () => {
    const runtime = await loadRuntime();
    const seen: Array<string | undefined> = [];
    const server = await listen((request, response) => {
      seen.push(request.headers.authorization);
      json(response);
    });
    try {
      // getOptional declares security [{}, { BasicAuth: [] }].
      const viaToken = new runtime.Client({ baseUrl: server.url, token: "user:pw" });
      await call(runtime, viaToken, "getOptional");

      const viaAuth = new runtime.Client({ baseUrl: server.url, auth: { BasicAuth: { kind: "basic", username: "ada", password: "pw" } } });
      await call(runtime, viaAuth, "getOptional");

      const anonymous = new runtime.Client({ baseUrl: server.url });
      await call(runtime, anonymous, "getOptional");

      expect(seen).toEqual([
        `Basic ${Buffer.from("user:pw").toString("base64")}`,
        `Basic ${Buffer.from("ada:pw").toString("base64")}`,
        undefined,
      ]);
    } finally {
      await server.close();
    }
  });

  it("maps the compatibility token onto a single-scheme operation override", async () => {
    const runtime = await loadRuntime();
    const seen: string[] = [];
    const server = await listen((request, response) => {
      seen.push(request.url ?? "");
      json(response);
    });
    try {
      // getQuery overrides global security with QueryKey only; the CLI and plain
      // token-configured clients have no named auth map, so the token must flow there.
      const client = new runtime.Client({ baseUrl: server.url, token: "only-token" });
      await call(runtime, client, "getQuery");
      expect(seen).toEqual(["/query?api_key=only-token"]);
    } finally {
      await server.close();
    }
  });

  it("fails closed for missing credentials and wraps provider failures without hitting HTTP", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const server = await listen((_request, response) => {
      hits += 1;
      json(response);
    });
    try {
      const missing = new runtime.Client({ baseUrl: server.url });
      const missingError = await rejection(call(runtime, missing, "getInherited"));
      expect(missingError).toBeInstanceOf(runtime.errors.AuthProviderError);
      expect(missingError.type).toBe("auth_provider_error");

      const cause = new Error("credential backend unavailable");
      const broken = new runtime.Client({ baseUrl: server.url, auth: async () => { throw cause; } });
      const providerError = await rejection(call(runtime, broken, "getInherited"));
      expect(providerError).toBeInstanceOf(runtime.errors.AuthProviderError);
      expect(providerError.cause).toBe(cause);
      expect(hits).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("bounds a pending auth provider by caller abort and attempt timeout without reaching HTTP", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const pending = () => new Promise<never>(() => {});

    const controller = new AbortController();
    const abortedClient = new runtime.Client({
      baseUrl: "http://127.0.0.1:1",
      auth: pending,
      timeout: 1_000,
      fetch: async () => { hits += 1; return new Response(); },
    });
    const aborted = call(runtime, abortedClient, "getInherited", { signal: controller.signal });
    setTimeout(() => controller.abort("caller stopped"), 15);
    await expect(aborted).rejects.toBeInstanceOf(runtime.errors.RequestAbortedError);

    const timedClient = new runtime.Client({
      baseUrl: "http://127.0.0.1:1",
      auth: pending,
      timeout: 30,
      maxRetries: 0,
      fetch: async () => { hits += 1; return new Response(); },
    });
    await expect(call(runtime, timedClient, "getInherited")).rejects.toBeInstanceOf(runtime.errors.TimeoutError);
    expect(hits).toBe(0);
  });

  it("retries a replay-safe timeout but never retries caller abort", async () => {
    const runtime = await loadRuntime();
    let timeoutAttempts = 0;
    const timedClient = new runtime.Client({
      baseUrl: "http://127.0.0.1:1",
      auth: { kind: "bearer", token: "x" },
      timeout: 20,
      maxRetries: 1,
      fetch: async (input) => {
        timeoutAttempts += 1;
        if (timeoutAttempts === 2) return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
        const request = input instanceof Request ? input : new Request(input);
        return new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
        });
      },
      retryPolicy: { backoff: () => 0, sleep: async () => {} },
    });
    await expect(call(runtime, timedClient, "getInherited")).resolves.toEqual({ ok: true });
    expect(timeoutAttempts).toBe(2);

    let abortAttempts = 0;
    const controller = new AbortController();
    const abortedClient = new runtime.Client({
      baseUrl: "http://127.0.0.1:1",
      auth: { kind: "bearer", token: "x" },
      maxRetries: 1,
      fetch: async (input) => {
        abortAttempts += 1;
        const request = input instanceof Request ? input : new Request(input);
        return new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
        });
      },
    });
    const request = call(runtime, abortedClient, "getInherited", { signal: controller.signal });
    setTimeout(() => controller.abort("stop"), 15);
    await expect(request).rejects.toBeInstanceOf(runtime.errors.RequestAbortedError);
    expect(abortAttempts).toBe(1);
  });

  it("resolves a fresh provider credential for each retry attempt", async () => {
    const runtime = await loadRuntime();
    const authorizations: Array<string | undefined> = [];
    const server = await listen((request, response) => {
      authorizations.push(request.headers.authorization);
      json(response, authorizations.length === 1 ? 500 : 200);
    });
    let providerCalls = 0;
    const sleeps: number[] = [];
    try {
      const client = new runtime.Client({
        baseUrl: server.url,
        auth: () => ({ kind: "bearer", token: `token-${++providerCalls}` }),
        retryPolicy: { backoff: () => 0, sleep: async (milliseconds) => { sleeps.push(milliseconds); } },
      });
      await call(runtime, client, "getInherited");
      expect(authorizations).toEqual(["Bearer token-1", "Bearer token-2"]);
      expect(providerCalls).toBe(2);
      expect(sleeps).toEqual([0]);
    } finally {
      await server.close();
    }
  });

  it("lets constructor headers override generated auth without duplicating credentials", async () => {
    const runtime = await loadRuntime();
    const authorizations: Array<string | undefined> = [];
    const server = await listen((request, response) => {
      authorizations.push(request.headers.authorization);
      json(response);
    });
    try {
      const client = new runtime.Client({
        baseUrl: server.url,
        auth: { kind: "bearer", token: "provider-token" },
        headers: { Authorization: "Custom caller-token" },
      });
      await call(runtime, client, "getInherited");
      expect(authorizations).toEqual(["Custom caller-token"]);
    } finally {
      await server.close();
    }
  });

  it("exposes connection, abort, timeout, server, and decode error classes", async () => {
    const runtime = await loadRuntime();
    const connectionClient = new runtime.Client({
      baseUrl: "http://127.0.0.1:1",
      auth: { kind: "bearer", token: "x" },
      maxRetries: 0,
      fetch: async () => { throw new TypeError("offline"); },
    });
    expect(await rejection(call(runtime, connectionClient, "getInherited"))).toBeInstanceOf(runtime.errors.ApiConnectionError);

    let abortHits = 0;
    const abortController = new AbortController();
    abortController.abort("caller stopped");
    const abortClient = new runtime.Client({
      baseUrl: "http://127.0.0.1:1",
      auth: { kind: "bearer", token: "x" },
      fetch: async () => { abortHits += 1; return new Response(); },
    });
    const abortError = await rejection(call(runtime, abortClient, "getInherited", { signal: abortController.signal }));
    expect(abortError).toBeInstanceOf(runtime.errors.RequestAbortedError);
    expect(abortError.aborted).toBe(true);
    expect(abortHits).toBe(0);

    const timeoutClient = new runtime.Client({
      baseUrl: "http://127.0.0.1:1",
      auth: { kind: "bearer", token: "x" },
      timeout: 15,
      fetch: async (input) => {
        const request = input instanceof Request ? input : new Request(input);
        return new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener("abort", () => reject(request.signal.reason ?? new DOMException("aborted", "AbortError")), { once: true });
        });
      },
    });
    const timeoutError = await rejection(call(runtime, timeoutClient, "getInherited"));
    expect(timeoutError).toBeInstanceOf(runtime.errors.TimeoutError);
    expect(timeoutError.type).toBe("timeout");

    const server = await listen((request, response) => {
      if (request.url === "/public") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("not-json");
      } else {
        json(response, 500, { error: { code: "broken" } });
      }
    });
    try {
      const client = new runtime.Client({ baseUrl: server.url, auth: { kind: "bearer", token: "x" }, maxRetries: 0 });
      const serverError = await rejection(call(runtime, client, "getInherited"));
      expect(serverError).toBeInstanceOf(runtime.errors.InternalServerError);
      expect(serverError).toMatchObject({ status: 500, type: "server_error", code: "broken" });
      const decodeError = await rejection(call(runtime, client, "getPublic"));
      expect(decodeError).toBeInstanceOf(runtime.errors.ResponseDecodeError);
      expect(decodeError).toMatchObject({ status: 200, type: "response_decode_error" });
    } finally {
      await server.close();
    }
  });

  it("times out a transport that never settles and never reads the signal", async () => {
    const runtime = await loadRuntime();
    let sends = 0;
    const client = new runtime.Client({
      baseUrl: "http://127.0.0.1:1",
      auth: { kind: "bearer", token: "x" },
      timeout: 15,
      maxRetries: 0,
      transport: { send: () => { sends += 1; return new Promise<Response>(() => {}); } },
    });
    const error = await rejection(call(runtime, client, "getInherited"));
    expect(error).toBeInstanceOf(runtime.errors.TimeoutError);
    expect(sends).toBe(1);
  });

  it.each([408, 409])("retries safe GET status %s through injected backoff and sleep", async (status) => {
    const runtime = await loadRuntime();
    let hits = 0;
    const sleeps: number[] = [];
    const server = await listen((_request, response) => {
      hits += 1;
      json(response, hits === 1 ? status : 200);
    });
    try {
      const client = new runtime.Client({
        baseUrl: server.url,
        auth: { kind: "bearer", token: "x" },
        retryPolicy: { backoff: ({ attempt }) => 11 + attempt, sleep: async (milliseconds) => { sleeps.push(milliseconds); } },
      });
      await call(runtime, client, "getInherited");
      expect(hits).toBe(2);
      expect(sleeps).toEqual([11]);
    } finally {
      await server.close();
    }
  });

  it("uses the shared one-second exponential base with twenty-percent downward jitter", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const sleeps: number[] = [];
    const server = await listen((_request, response) => {
      hits += 1;
      json(response, hits === 1 ? 500 : 200);
    });
    const previousRandom = Math.random;
    Math.random = () => 0.5;
    try {
      const client = new runtime.Client({
        baseUrl: server.url,
        auth: { kind: "bearer", token: "x" },
        maxRetries: 1,
        retryPolicy: { sleep: async (milliseconds) => { sleeps.push(milliseconds); } },
      });
      await call(runtime, client, "getInherited");
      expect(hits).toBe(2);
      expect(sleeps).toEqual([900]);
    } finally {
      Math.random = previousRandom;
      await server.close();
    }
  });

  it("retries a connection failure and reports attempt context to injected transport", async () => {
    const runtime = await loadRuntime();
    const attempts: number[] = [];
    const sleeps: number[] = [];
    const client = new runtime.Client({
      baseUrl: "https://transport.invalid",
      auth: { kind: "bearer", token: "x" },
      transport: {
        async send(_request, context) {
          attempts.push(context.attempt);
          if (context.attempt === 0) throw new TypeError("socket reset");
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
        },
      },
      retryPolicy: { backoff: () => 5, sleep: async (milliseconds) => { sleeps.push(milliseconds); } },
    });
    await expect(call(runtime, client, "getInherited")).resolves.toEqual({ ok: true });
    expect(attempts).toEqual([0, 1]);
    expect(sleeps).toEqual([5]);
  });

  it("stops before sleeping when the next retry exceeds maxElapsedTime", async () => {
    const runtime = await loadRuntime();
    let hits = 0;
    const sleeps: number[] = [];
    const server = await listen((_request, response) => {
      hits += 1;
      json(response, 500);
    });
    try {
      const client = new runtime.Client({
        baseUrl: server.url,
        auth: { kind: "bearer", token: "x" },
        retryPolicy: { backoff: () => 20, sleep: async (milliseconds) => { sleeps.push(milliseconds); } },
      });
      const error = await rejection(call(runtime, client, "getInherited", { maxElapsedTime: 10 }));
      expect(error).toBeInstanceOf(runtime.errors.InternalServerError);
      expect(hits).toBe(1);
      expect(sleeps).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("retries a write only with the caller's stable idempotency key", async () => {
    const runtime = await loadRuntime();
    const keys: Array<string | undefined> = [];
    const sleeps: number[] = [];
    const server = await listen((request, response) => {
      keys.push(request.headers["idempotency-key"] as string | undefined);
      json(response, keys.length < 3 ? 409 : 200);
    });
    try {
      const client = new runtime.Client({
        baseUrl: server.url,
        auth: { kind: "bearer", token: "x" },
        retryPolicy: { backoff: () => 0, sleep: async (milliseconds) => { sleeps.push(milliseconds); } },
      });
      const noKey = await rejection(call(runtime, client, "createWrite", { value: "first" }));
      expect(noKey).toBeInstanceOf(runtime.errors.ConflictError);
      expect(keys).toEqual([undefined]);
      await call(runtime, client, "createWrite", { value: "second" }, { idempotencyKey: "stable-42" });
      expect(keys).toEqual([undefined, "stable-42", "stable-42"]);
      expect(sleeps).toEqual([0]);
    } finally {
      await server.close();
    }
  });

  it("follows same-origin redirects and refuses cross-origin redirects before credential forwarding", async () => {
    const runtime = await loadRuntime();
    let targetHits = 0;
    const target = await listen((_request, response) => {
      targetHits += 1;
      json(response);
    });
    const pathsSeen: string[] = [];
    let crossOriginQuery = false;
    const origin = await listen((request, response) => {
      pathsSeen.push(request.url ?? "");
      const pathname = new URL(request.url ?? "/", "http://local").pathname;
      if (pathname === "/inherited") {
        response.writeHead(302, { location: "/same" });
        response.end();
      } else if (pathname === "/query") {
        response.writeHead(302, { location: crossOriginQuery ? `${target.url}/capture` : "/query-final" });
        response.end();
      } else {
        json(response);
      }
    });
    try {
      const bearer = new runtime.Client({ baseUrl: origin.url, auth: { kind: "bearer", token: "secret" } });
      await expect(call(runtime, bearer, "getInherited")).resolves.toEqual({ ok: true });
      expect(pathsSeen).toEqual(["/inherited", "/same"]);

      const query = new runtime.Client({
        baseUrl: origin.url,
        auth: { kind: "apiKey", value: "secret-query" },
        maxRetries: 0,
      });
      await expect(call(runtime, query, "getQuery")).resolves.toEqual({ ok: true });
      expect(pathsSeen.slice(-2)).toEqual(["/query?api_key=secret-query", "/query-final?api_key=secret-query"]);

      crossOriginQuery = true;
      const error = await rejection(call(runtime, query, "getQuery"));
      expect(error).toBeInstanceOf(runtime.errors.ApiConnectionError);
      expect(targetHits).toBe(0);
    } finally {
      await origin.close();
      await target.close();
    }
  });
});

describe("harness named credentials", () => {
  it("sends distinct per-scheme credentials for AND requirements and keeps the token fallback", async () => {
    const ir = parseOpenApi("auth-authority.openapi.json", JSON.stringify(authFixture));
    const seen: Array<{ path: string; apiKey?: string; cookie?: string }> = [];
    const server = await listen((request, response) => {
      const url = new URL(request.url ?? "/", "http://local");
      seen.push({
        path: url.pathname + url.search,
        apiKey: request.headers["x-api-key"] as string | undefined,
        cookie: request.headers.cookie,
        ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
      });
      json(response);
    });
    try {
      const observations = await runHttp(ir, [
        { name: "and", operationId: "getAnd", args: {} },
        { name: "query", operationId: "getQuery", args: {} },
        // security [{}, { BasicAuth: [] }]: the SDK sends a configured credential, so the baseline must too.
        { name: "optional", operationId: "getOptional", args: {} },
      ], {
        baseUrl: server.url,
        token: "legacy-token",
        credentials: { CookieKey: "cookie-secret", HeaderKey: "header-secret" },
      });
      expect(seen).toEqual([
        { path: "/and", apiKey: "header-secret", cookie: "session=cookie-secret" },
        { path: "/query?api_key=legacy-token", apiKey: undefined, cookie: undefined },
        { path: "/optional", apiKey: undefined, cookie: undefined, authorization: `Basic ${Buffer.from("legacy-token:").toString("base64")}` },
      ]);
      expect(observations.every((row) => row.status === 200)).toBe(true);
      // Named credentials are secrets: none may survive into the recorded traces.
      const trace = JSON.stringify(observations);
      expect(trace).not.toContain("cookie-secret");
      expect(trace).not.toContain("header-secret");
      expect(trace).not.toContain("legacy-token");
    } finally {
      await server.close();
    }
  });
});

describe("declared scheme named kind", () => {
  it("treats a keyed auth map as a map, redacts every scheme, and documents each credential env", async () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Kind", version: "1" },
      servers: [{ url: "https://k.example" }],
      security: [{ kind: [], other: [] }],
      paths: {
        "/things": {
          get: { operationId: "listThings", responses: { "200": { description: "ok" } } },
        },
      },
      components: {
        securitySchemes: {
          kind: { type: "apiKey", in: "header", name: "X-Kind" },
          other: { type: "apiKey", in: "header", name: "X-Other" },
        },
      },
    });
    const ir = parseOpenApi("kind.json", spec);
    const files = generateSurfaces(ir).files;
    // Every declared scheme is in the redaction sets, not only the legacy projection.
    expect(files["sdk.ts"]).toContain('"x-kind"');
    expect(files["sdk.ts"]).toContain('"x-other"');
    expect(files["sdk.py"]).toContain('"x-other"');
    // The code-mode skill (emitted for large APIs) points at the AUTH_SCHEMES table in
    // mcp.ts. Kit docs carry no LOCKSTEP_ names. The table names the kit's own variables
    // (design-pr3 decision 3): the one credential name for the primary scheme, and an
    // own name for the scheme sent beside it in the AND requirement.
    const wideSpec = JSON.parse(spec) as { paths: Record<string, unknown> };
    for (let index = 1; index <= 17; index += 1) {
      wideSpec.paths[`/res${index}`] = {
        get: { operationId: `listRes${index}`, tags: [`res${index}`], responses: { "200": { description: "ok" } } },
      };
    }
    const wideFiles = generateSurfaces(parseOpenApi("kind-wide.json", JSON.stringify(wideSpec))).files;
    const skill = wideFiles["skills/kind-code-mode/SKILL.md"] ?? "";
    expect(skill).toContain("environment variables named in the `AUTH_SCHEMES` table in `mcp.ts`");
    expect(skill).not.toContain("LOCKSTEP_TOKEN");
    const table = /^const AUTH_SCHEMES: [^=]+= (\{.*\});$/m.exec(wideFiles["mcp.ts"] ?? "")?.[1] ?? "{}";
    const envs = Object.fromEntries(Object.entries(JSON.parse(table) as Record<string, { env: string }>).map(([name, row]) => [name, row.env]));
    expect(envs).toEqual({ kind: "KIND_API_KEY", other: "KIND_OTHER" });

    const dir = mkdtempSync(join(tmpdir(), "lockstep-kind-"));
    writeGenerated(dir, files);
    const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: "sdk.ts",
    }).outputText;
    writeFileSync(join(dir, "sdk.mjs"), js);
    const mod = await import(pathToFileURL(join(dir, "sdk.mjs")).href) as Record<string, unknown>;
    const Client = mod[clientClassName(ir)] as Runtime["Client"];
    const rawName = buildSurfacePlan(ir).operations.find((row) => row.operationId === "listThings")?.raw.ts ?? "";

    const seen: Array<{ kind?: string; other?: string }> = [];
    const server = await listen((request, response) => {
      seen.push({
        kind: request.headers["x-kind"] as string | undefined,
        other: request.headers["x-other"] as string | undefined,
      });
      json(response);
    });
    try {
      // The outer object has a key named kind because the SCHEME is named kind; it is
      // a provider map, not a single credential.
      const client = new Client({
        baseUrl: server.url,
        auth: {
          kind: { kind: "apiKey", value: "kind-secret" },
          other: { kind: "apiKey", value: "other-secret" },
        },
      });
      await client.raw[rawName]!();
      expect(seen).toEqual([{ kind: "kind-secret", other: "other-secret" }]);
    } finally {
      await server.close();
    }
  });
});
