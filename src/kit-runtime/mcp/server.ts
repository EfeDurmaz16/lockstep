/**
 * The adapter on the official MCP server package (design-pr7 decision D2, 5.7): transports (stdio and Streamable
 * HTTP), version negotiation for both eras, `server/discover`, the legacy shim that fulfils input requests for 2025-era
 * clients. This is the only module that imports @modelcontextprotocol/server; everything it serves comes from app.ts
 * (and conformance.ts when --conformance is set), which never see the wire.
 *
 * The package ships inside the kit (agent/runtime/node_modules/), so the server starts with no install.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { randomUUID } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  CLIENT_CAPABILITIES_META_KEY,
  createMcpHandler,
  hostHeaderValidationResponse,
  inputRequired,
  isLegacyRequest,
  LOG_LEVEL_META_KEY,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
  PROTOCOL_VERSION_META_KEY,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  type ServerContext,
  UnsupportedProtocolVersionError,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { UnknownToolError, type McpApp } from "./app.js";
import type { Fixtures, FixtureContext, FixtureResult } from "./conformance.js";
import { LOOPBACK_HOSTS } from "./config.js";
import { eraFeatures, PROTOCOL_VERSIONS, type EraFeatures } from "./era.js";
import { bearerOf, checkScopes, isTokenFailure, resourceMetadataUrl, type TokenFailure, type TokenVerifier } from "./verify-token.js";

export interface ServerInfo { name: string; version: string; title?: string; instructions?: string }

/**
 * The bearer token check of the HTTP transport (design-pr7 5.15). Every request needs a token the verifier accepts;
 * a tools/call also needs the scopes of the operation it reaches. The token is never forwarded upstream: the API is
 * called with the server's own credential.
 */
export interface HttpAuth {
  readonly verifier: TokenVerifier;
  /** This server's public URL: the resource of the metadata document, and where its URL is derived from. */
  readonly publicUrl: string;
  /** The RFC 9728 document served at resourceMetadataUrl(publicUrl). */
  readonly metadata: Record<string, unknown>;
  /** The scope alternatives a tools/call needs (requiredScopes), for the tool name and arguments it carries. */
  scopesFor(tool: string, args: unknown): Promise<string[][]>;
}

export interface ServeOptions {
  transport: "stdio" | "http";
  port?: number;
  host?: string;
  log(event: Record<string, unknown>): void;
  fixtures?: Fixtures;
  /** Absent: no token is checked, and the HTTP transport listens on a loopback address only. */
  auth?: HttpAuth;
}

export interface ServerHandle {
  /** The HTTP endpoint, when serving HTTP. */
  url?: string;
  /** Settles when the transport closes (stdin ends, or close() is called). */
  closed: Promise<void>;
  close(): Promise<void>;
}

/**
 * The era of one request: the 2026-07-28 envelope when the request carries one, else the initialize handshake. An
 * envelope that names a revision this server does not speak is refused with the package's -32022 error, which lists
 * the supported ones, instead of being served under a guessed era.
 */
export function eraOf(server: Server, ctx: ServerContext): EraFeatures {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const version = envelope?.[PROTOCOL_VERSION_META_KEY];
  if (typeof version === "string") {
    if (!(PROTOCOL_VERSIONS as readonly string[]).includes(version)) throw new UnsupportedProtocolVersionError({ supported: [...PROTOCOL_VERSIONS], requested: version });
    return eraFeatures(version, envelope?.[CLIENT_CAPABILITIES_META_KEY]);
  }
  return eraFeatures(server.getNegotiatedProtocolVersion(), server.getClientCapabilities());
}

function fixtureContext(server: Server, ctx: ServerContext, era: EraFeatures, request: { params?: Record<string, unknown> }): FixtureContext {
  const meta = (request.params?._meta ?? {}) as Record<string, unknown>;
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const token = meta.progressToken;
  return {
    era,
    signal: ctx.mcpReq.signal,
    ...(typeof token === "string" || typeof token === "number" ? { progressToken: token } : {}),
    notify: async (method, params) => {
      await (ctx.mcpReq as unknown as { notify(notification: { method: string; params: Record<string, unknown> }): Promise<void> }).notify({ method, params });
    },
    log: async (level, data) => {
      await ctx.mcpReq.log(level as Parameters<ServerContext["mcpReq"]["log"]>[0], data);
    },
    elicit: (params) => ctx.mcpReq.elicitInput(params as Parameters<ServerContext["mcpReq"]["elicitInput"]>[0]) as Promise<unknown>,
    sample: (params) => ctx.mcpReq.requestSampling(params as Parameters<ServerContext["mcpReq"]["requestSampling"]>[0]) as Promise<unknown>,
    ...(ctx.mcpReq.inputResponses ? { inputResponses: ctx.mcpReq.inputResponses } : {}),
    requestState: () => {
      const state = ctx.mcpReq.requestState();
      return typeof state === "string" ? state : undefined;
    },
    clientCapabilities: () => {
      const declared = envelope?.[CLIENT_CAPABILITIES_META_KEY];
      if (typeof envelope?.[PROTOCOL_VERSION_META_KEY] === "string") return isObject(declared) ? declared : undefined;
      return server.getClientCapabilities() as Record<string, unknown> | undefined;
    },
    logLevel: () => {
      const level = envelope?.[LOG_LEVEL_META_KEY];
      return typeof level === "string" ? level : undefined;
    },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fixtureReturn(outcome: FixtureResult): Record<string, unknown> {
  if ("inputRequired" in outcome) return inputRequired(outcome.inputRequired as Parameters<typeof inputRequired>[0]) as unknown as Record<string, unknown>;
  return outcome.result;
}

/** One server instance per connection (stdio) or per request (HTTP), serving `app`. */
export function serverFactory(app: McpApp, info: ServerInfo, fixtures?: Fixtures): () => Server {
  return () => {
    const server = new Server(
      { name: info.name, version: info.version, ...(info.title ? { title: info.title } : {}) },
      {
        capabilities: { tools: { listChanged: false }, ...(fixtures?.capabilities ?? {}) },
        ...(info.instructions ? { instructions: info.instructions } : {}),
      },
    );
    server.setRequestHandler("tools/list", async (_request, ctx) => {
      const era = eraOf(server, ctx);
      const tools = await app.listTools(era);
      const listed = fixtures ? [...fixtures.tools, ...(era.resultType ? fixtures.modernTools : [])] : [];
      return { tools: [...tools, ...listed.map((tool) => ({ ...tool }))] } as never;
    });
    server.setRequestHandler("tools/call", async (request, ctx) => {
      const era = eraOf(server, ctx);
      const params = request.params as { name: string; arguments?: Record<string, unknown>; _meta?: unknown };
      const fixture = fixtures?.callTool(params.name, params.arguments, fixtureContext(server, ctx, era, request as { params?: Record<string, unknown> }));
      if (fixture) return fixtureReturn(await fixture) as never;
      try {
        const requestState = ctx.mcpReq.requestState();
        const outcome = await app.callTool(params.name, params.arguments, {
          era,
          signal: ctx.mcpReq.signal,
          ...(params._meta !== undefined ? { meta: params._meta } : ctx.mcpReq._meta !== undefined ? { meta: ctx.mcpReq._meta } : {}),
          ...(typeof requestState === "string" ? { requestState } : {}),
          ...(ctx.mcpReq.inputResponses ? { inputResponses: ctx.mcpReq.inputResponses } : {}),
        });
        if (outcome.kind === "input") {
          return inputRequired({
            inputRequests: {
              [outcome.key]: inputRequired.elicit({
                message: outcome.message,
                requestedSchema: {
                  type: "object",
                  properties: { approve: { type: "boolean", title: outcome.title, description: "True to send this exact call once." } },
                  required: ["approve"],
                },
              }),
            },
            requestState: outcome.requestState,
          }) as never;
        }
        return outcome.result as never;
      } catch (error) {
        if (error instanceof UnknownToolError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, error.message, { tool: error.tool.slice(0, 128), suggestions: error.suggestions });
        throw error;
      }
    });
    for (const [method, handler] of Object.entries(fixtures?.handlers ?? {})) {
      server.setRequestHandler(method as "ping", async (request, ctx) => fixtureReturn(await handler((request as { params?: Record<string, unknown> }).params ?? {}, fixtureContext(server, ctx, eraOf(server, ctx), request as { params?: Record<string, unknown> }))) as never);
    }
    return server;
  };
}

/* ------------------------------------------------------------------------
 * HTTP: node:http in front of the package's fetch-shaped handler
 * --------------------------------------------------------------------- */

/** The largest request body the HTTP transport reads; a larger one is refused with 413 before it is parsed. */
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
/** 2025-era sessions kept at once; opening one more closes the one idle longest. */
export const MAX_LEGACY_SESSIONS = 64;
/** A 2025-era session idle this long is closed. */
export const LEGACY_SESSION_IDLE_MS = 30 * 60_000;

class BodyTooLarge extends Error {}

/** The tool name and arguments of a JSON-RPC tools/call body, or undefined for any other body. */
function toolCallOf(body: Uint8Array<ArrayBuffer> | undefined): { name: string; args: unknown } | undefined {
  if (!body?.length) return undefined;
  let message: unknown;
  try {
    message = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    return undefined;
  }
  if (!isObject(message) || message.method !== "tools/call" || !isObject(message.params)) return undefined;
  const name = message.params.name;
  return typeof name === "string" ? { name, args: message.params.arguments } : undefined;
}

/** A 401 or 403 with the challenge that names the resource metadata (RFC 6750 3, RFC 9728 5.1). */
function refusal(auth: HttpAuth, failure: TokenFailure | undefined): Response {
  const status = failure?.status ?? 401;
  const error = failure?.error ?? "invalid_token";
  const message = failure === undefined ? "a bearer token is required" : failure.status === 403 ? `missing scope: ${failure.missing.join(" ")}` : failure.description;
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: `${error}: ${message}` }, id: null }), {
    status,
    headers: { "content-type": "application/json", "www-authenticate": auth.verifier.challenge(failure, resourceMetadataUrl(auth.publicUrl)) },
  });
}

/** The token check of one request: undefined when it may go on, else the response that refuses it. */
async function authorize(auth: HttpAuth, request: Request, body: Uint8Array<ArrayBuffer> | undefined): Promise<Response | undefined> {
  const header = request.headers.get("authorization");
  const token = bearerOf(header ?? undefined);
  if (token === undefined) return refusal(auth, header === null ? undefined : { status: 401, error: "invalid_token", description: "the Authorization header is not one bearer token" });
  const verified = await auth.verifier.verify(token);
  if (isTokenFailure(verified)) return refusal(auth, verified);
  const call = toolCallOf(body);
  const need = await auth.scopesFor(call?.name ?? "", call?.args);
  const scoped = checkScopes(verified, need);
  return isTokenFailure(scoped) ? refusal(auth, scoped) : undefined;
}

async function readBody(incoming: IncomingMessage): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const method = incoming.method ?? "GET";
  if (method === "GET" || method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += (chunk as Buffer).length;
    if (size > MAX_REQUEST_BYTES) throw new BodyTooLarge(`the request body is over ${MAX_REQUEST_BYTES} bytes`);
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function toRequest(incoming: IncomingMessage, origin: string, signal: AbortSignal, body: Uint8Array<ArrayBuffer> | undefined): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }
  const method = incoming.method ?? "GET";
  return new Request(new URL(incoming.url ?? "/", origin), { method, headers, ...(body ? { body } : {}), signal });
}

async function sendResponse(response: Response, outgoing: ServerResponse): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    const existing = headers[name];
    headers[name] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
  });
  outgoing.writeHead(response.status, headers);
  if (!response.body) {
    outgoing.end();
    return;
  }
  const reader = response.body.getReader();
  outgoing.on("close", () => {
    reader.cancel().catch(() => undefined);
  });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    outgoing.write(value);
  }
  outgoing.end();
}

/**
 * Sessionful serving of 2025-era HTTP clients: an initialize opens a session (one server instance and one transport),
 * and every later request names it in Mcp-Session-Id. At most MAX_LEGACY_SESSIONS are kept; an idle one is closed.
 */
function legacySessions(factory: () => Server, onerror: (error: Error) => void): { handle(request: Request): Promise<Response>; close(): Promise<void> } {
  interface Session { server: Server; transport: WebStandardStreamableHTTPServerTransport; seen: number }
  const sessions = new Map<string, Session>();
  const drop = (id: string): void => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    void session.server.close().catch(() => undefined);
  };
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, session] of sessions) if (now - session.seen > LEGACY_SESSION_IDLE_MS) drop(id);
  }, 60_000);
  sweep.unref();
  const notFound = (): Response => new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null }), { status: 404, headers: { "content-type": "application/json" } });
  return {
    async handle(request) {
      const id = request.headers.get("mcp-session-id");
      if (id !== null) {
        const session = sessions.get(id);
        if (!session) return notFound();
        session.seen = Date.now();
        return session.transport.handleRequest(request);
      }
      // No session yet: only an initialize opens one; the transport refuses anything else with 400.
      const server = factory();
      let opened = false;
      const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sessionId) => {
          opened = true;
          if (sessions.size >= MAX_LEGACY_SESSIONS) {
            const oldest = [...sessions].sort((a, b) => a[1].seen - b[1].seen)[0];
            if (oldest) drop(oldest[0]);
          }
          sessions.set(sessionId, { server, transport, seen: Date.now() });
        },
        onsessionclosed: (sessionId) => drop(sessionId),
      });
      transport.onerror = onerror;
      await server.connect(transport);
      const response = await transport.handleRequest(request);
      if (!opened) void server.close().catch(() => undefined);
      return response;
    },
    async close() {
      clearInterval(sweep);
      for (const id of [...sessions.keys()]) drop(id);
    },
  };
}

/** Serves `app` over stdio or Streamable HTTP until the transport closes. */
export async function serve(app: McpApp, info: ServerInfo, options: ServeOptions): Promise<ServerHandle> {
  const factory = serverFactory(app, info, options.fixtures);
  const onerror = (error: Error): void => options.log({ event: "protocol-error", message: error.message.slice(0, 500) });
  if (options.transport === "stdio") {
    const handle = serveStdio(() => factory(), { onerror });
    const closed = new Promise<void>((resolve) => {
      process.stdin.once("end", () => resolve());
      process.stdin.once("close", () => resolve());
    });
    return { closed, close: () => handle.close() };
  }
  // 2026-07-28 requests carry their own envelope and are served per request. 2025-era clients get sessions (the
  // Mcp-Session-Id header), so the server can ask them for elicitation or sampling inside a call: the package's
  // stateless fallback answers each request with a fresh instance that knows nothing of the handshake.
  const modern = createMcpHandler(() => factory(), { legacy: "reject", onerror });
  const legacy = legacySessions(factory, onerror);
  const host = options.host ?? "127.0.0.1";
  const auth = options.auth;
  const loopback = LOOPBACK_HOSTS.includes(host);
  // Fail closed (design-pr7 5.15): a host other than loopback is served only behind the bearer token check.
  if (!loopback && !auth) throw new Error(`the HTTP transport checks no bearer token, so it listens only on ${LOOPBACK_HOSTS.join(", ")}, not ${host}`);
  // DNS rebinding: a server on a loopback address answers only loopback Host and Origin values; a server behind the
  // token check also answers its public URL's.
  const publicOrigin = auth ? new URL(auth.publicUrl) : undefined;
  const allowedHosts = [...(loopback ? localhostAllowedHostnames() : [host]), ...(publicOrigin ? [publicOrigin.hostname] : [])];
  const allowedOrigins = [...(loopback ? localhostAllowedOrigins() : []), ...(publicOrigin ? [publicOrigin.origin] : [])];
  const metadataPath = auth ? new URL(resourceMetadataUrl(auth.publicUrl)).pathname : undefined;
  let origin = "";
  const http = createHttpServer((incoming, outgoing) => {
    const controller = new AbortController();
    outgoing.on("close", () => controller.abort());
    void (async () => {
      try {
        const body = await readBody(incoming);
        const request = toRequest(incoming, origin, controller.signal, body);
        const refused = hostHeaderValidationResponse(request, allowedHosts) ?? originValidationResponse(request, allowedOrigins);
        const path = new URL(request.url).pathname;
        const route = async (): Promise<Response> => ((await isLegacyRequest(request)) ? legacy.handle(request) : modern.fetch(request));
        const serveMcp = async (): Promise<Response> => (auth ? (await authorize(auth, request, body)) ?? (await route()) : await route());
        const response = refused
          ?? (metadataPath !== undefined && path === metadataPath && request.method === "GET"
            ? new Response(JSON.stringify(auth!.metadata), { status: 200, headers: { "content-type": "application/json" } })
            : path === "/mcp" || path === "/" ? await serveMcp() : new Response("not found", { status: 404 }));
        await sendResponse(response, outgoing);
      } catch (error) {
        if (error instanceof BodyTooLarge) {
          if (!outgoing.headersSent) outgoing.writeHead(413, { "content-type": "text/plain" });
          outgoing.end(error.message);
          return;
        }
        onerror(error instanceof Error ? error : new Error(String(error)));
        if (!outgoing.headersSent) outgoing.writeHead(500, { "content-type": "text/plain" });
        outgoing.end();
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port ?? 3000, host, () => resolve());
  });
  const address = http.address();
  const port = address && typeof address === "object" ? address.port : options.port ?? 3000;
  origin = `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
  let resolveClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  http.once("close", () => resolveClosed());
  return {
    url: `${origin}/mcp`,
    closed,
    close: async () => {
      await legacy.close();
      await modern.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      http.closeAllConnections?.();
    },
  };
}
