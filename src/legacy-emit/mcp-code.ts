import { type ApiIR, type AuthScheme, type Operation, type Param, type Resource, type Schema, operationsOf } from "../ir.js";
import { asObject } from "../schema.js";
import { MCP_CLASSIC_MAX } from "../kit/options.js";
import { schemaContainsBinary } from "./shared.js";
import { authOf } from "./shared.js";
import type { KitIdentity } from "../client/model.js";
import { tsCallExpression, type TsCallSources } from "../emit/ts/calls.js";
import { paramsObjectDeclaration } from "../wirekit/params.js";
import type { CliOperationInput } from "../cli-kit/model.js";
import { nativeTsOf } from "./cli.js";
import { adapterClassicTool, adapterMcpTool, legacyKeyOf, legacyMember, legacyNames, legacyPageable, legacyRawId, type LegacyNames } from "./adapter.js";
import { exampleCall } from "./docs.js";

function catalogBodyFields(op: Operation, schemas: Record<string, Schema>): string[] {
  if (!op.body) return [];
  const object = asObject(op.body, schemas);
  return object ? Object.keys(object.properties) : [];
}

function executeExample(api: ApiIR, planned: LegacyNames): string {
  const example = exampleCall(api, planned);
  if (!example?.runnable) return "async () => undefined";
  return `async () => ${example.tsExpr}`;
}

function mcpMetaTools(api: ApiIR, planned: LegacyNames): { name: string; description: string; inputSchema: object }[] {
  const className = planned.model.identity.clientClass.ts;
  const example = executeExample(api, planned);
  const auth = authOf(api).kind !== "none";
  const canPage = api.resources.some((resource) => resource.operations.some((op) => legacyPageable(planned, op)));
  const hasBinary = operationsOf(api).some((op) => op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas));
  return [
    {
      name: "search",
      description: `Search the ${api.name} catalog. Pass a JavaScript async function. The function receives spec: an array of {resource, verb, method, path, summary, pathParams, queryParams, body, operationId}. Return only the rows you need; at most ${MCP_CLASSIC_MAX} rows come back per call. The full catalog never enters the model context.`,
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string", description: "JavaScript async arrow function. Example: async () => spec.filter((op) => op.path.includes('/customers'))" },
        },
        required: ["code"],
      },
    },
    {
      name: "execute",
      description: `Run JavaScript against the generated ${className}. Pass an async function. The sandbox has client, spec, Client, and options. Call the method at client.<resource>.<verb> (resource may be a dotted chain such as orders.items) with the path values first, then one params object, not the operationId. ${canPage ? "Compose calls, paginate, and return" : "Compose calls and return"} only the data the user asked for.${hasBinary ? " Binary multipart operations are marked binaryUpload in the catalog; the worker bridge forwards their bytes unchanged." : ""}${auth ? " The default client is already authenticated; the token is not readable from the sandbox. For an unauthenticated call, construct new Client({ baseUrl: options.baseUrl })." : ""}`,
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string", description: `JavaScript async arrow function. Example: ${example}` },
        },
        required: ["code"],
      },
    },
  ];
}

export function mcpToolsListJson(api: ApiIR, planned: LegacyNames = legacyNames(api)): string {
  return JSON.stringify(mcpMetaTools(api, planned));
}

/**
 * The credential environment contract of the code-mode MCP bridge: every scheme reads the kit's one credential
 * name, and the client sends it the way the operation's requirement asks, as a direct SDK given that key does; a
 * scheme sent beside another in an AND requirement reads its own name (KitIdentity.extraCredentialEnv). One key
 * per kit (design-pr3 decision 3).
 */
function mcpRequiredAuth(api: ApiIR, identity?: KitIdentity): { entries: Array<{ name: string; env: string; scheme: AuthScheme }>; legacy: string } {
  const declaredAuthSchemes = api.authSchemes ?? {};
  const compiledAuthSchemes = Object.keys(declaredAuthSchemes).length
    ? declaredAuthSchemes
    : authOf(api).kind === "none"
      ? {}
      : { $default: authOf(api) };
  const requiredAuthNames = new Set(operationsOf(api).flatMap((op) => (
    op.authRequirements ?? api.authRequirements ?? (
      Object.keys(compiledAuthSchemes).length
        ? [{ schemes: [{ name: Object.keys(compiledAuthSchemes).sort()[0]!, scopes: [] }] }]
        : []
    )
  ).flatMap((alternative) => alternative.schemes.map((scheme) => scheme.name))));
  const legacy = api.authRequirements?.[0]?.schemes[0]?.name
    ?? Object.keys(compiledAuthSchemes).sort()[0]
    ?? "";
  const entries = Object.entries(compiledAuthSchemes)
    .filter(([name]) => requiredAuthNames.has(name))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, scheme]) => ({ name, env: identity?.extraCredentialEnv[name] ?? identity?.credentialEnv ?? "", scheme }));
  return { entries, legacy };
}

/**
 * Parent-side auth swap for the code-mode proxy. The worker's default client carries a
 * non-secret ambient marker in the credential position; here, on a same-origin request,
 * that marker is replaced with the real token. A client the caller built without a token
 * carries no marker and stays unauthenticated, so a deliberate 401 is still reachable.
 * The token never enters the worker, so this is the only place it is attached.
 */
/**
 * The worker that runs caller-supplied JavaScript. It is created with `eval: true`, so
 * this is its whole program. It never receives the token: its `fetch` is forwarded to the
 * parent, which attaches auth. An escape here reaches a process whose env and realm hold
 * no credential. Static: every value it needs arrives on `workerData`.
 */
// one worker spawn + one SDK import per execute call.
function mcpWorkerSource(): string {
  return [
    'const { parentPort, workerData } = require("node:worker_threads");',
    'const vm = require("node:vm");',
    "let seq = 0;",
    "const pending = new Map();",
    "globalThis.fetch = async function (input, init) {",
    "  const request = input instanceof Request ? input : new Request(input, init);",
    "  const id = ++seq;",
    "  const url = request.url;",
    "  const headers = {};",
    "  request.headers.forEach(function (value, key) { headers[key] = value; });",
    "  // Bytes cross the thread boundary untouched: a UTF-8 decode here would corrupt binary multipart parts.",
    '  let body = request.method === "GET" || request.method === "HEAD" ? undefined : new Uint8Array(await request.arrayBuffer());',
    "  if (body && body.byteLength === 0) body = undefined;",
    "  return new Promise(function (resolve, reject) {",
    "    pending.set(id, { resolve: resolve, reject: reject });",
    '    parentPort.postMessage({ kind: "fetch", id: id, url: url, method: request.method, headers: headers, body: body });',
    "  });",
    "};",
    'parentPort.on("message", function (msg) {',
    '  if (msg.kind === "fetchResult") {',
    "    const p = pending.get(msg.id);",
    "    if (!p) return;",
    "    pending.delete(msg.id);",
    "    if (msg.error) { p.reject(new Error(msg.error)); return; }",
    "    const nullBody = msg.status === 204 || msg.status === 205 || msg.status === 304;",
    '    p.resolve(new Response(nullBody ? null : msg.body, { status: msg.status, statusText: msg.statusText || "", headers: msg.headers }));',
    "    return;",
    "  }",
    '  if (msg.kind !== "start") return;',
    "  (async function () {",
    "    try {",
    "      const trimmed = String(msg.code).trim();",
    '      const source = trimmed.startsWith("async") || trimmed.startsWith("(") ? "(" + trimmed + ")" : "(async () => { " + trimmed + "\\n })";',
    "      let sandbox;",
    '      if (msg.mode === "search") {',
    "        sandbox = { spec: workerData.spec };",
    "      } else {",
    "        const mod = await import(workerData.sdkUrl);",
    "        const Client = mod[workerData.className];",
    "        const options = { baseUrl: workerData.baseUrl };",
    "        const init = { baseUrl: workerData.baseUrl };",
    "        if (workerData.token !== undefined) init.apiKey = workerData.token;",
    "        const named = {};",
    "        for (const [name, value] of Object.entries(workerData.auth || {})) {",
    '          if (value.kind === "basic") { init.username = value.username; init.password = value.password; }',
    '          else named[name] = value.kind === "bearer" ? value.token : value.value;',
    "        }",
    "        if (Object.keys(named).length) init.credentials = named;",
    "        const client = new Client(init);",
    "        sandbox = { client: client, spec: workerData.spec, Client: Client, options: options };",
    "        sandbox[workerData.className] = Client;",
    "      }",
    "      const fn = vm.runInNewContext(source, sandbox, { timeout: 4000 });",
    '      if (typeof fn !== "function") throw new Error("code must be a function");',
    "      const value = await Promise.resolve(fn());",
    '      parentPort.postMessage({ kind: "result", ok: true, json: value === undefined ? undefined : JSON.stringify(value) });',
    "    } catch (error) {",
    '      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : undefined;',
    '      const cause = error && typeof error === "object" && "cause" in error ? error.cause : undefined;',
    "      const message = cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error);",
    '      parentPort.postMessage({ kind: "result", ok: false, message: message, status: status });',
    "    }",
    "  })();",
    "});",
  ].join("\n");
}

/** Where the execute sandbox reaches an operation: the native method's chain (`orders.items` + `list`), else the legacy names. */
function catalogNameOf(planned: LegacyNames, op: Operation): { resource: string; verb: string; operation: string } {
  const path = nativeTsOf(planned, op).ts?.binding.path;
  if (path?.length) return { resource: path.slice(0, -1).join("."), verb: path.at(-1)!, operation: path.join(".") };
  const member = legacyMember(planned, op, "ts");
  return { resource: member.namespace, verb: member.method, operation: legacyRawId(planned, op, "ts") };
}

/**
 * The catalog as a literal with one entry per line (G6-09: pretty-printing every key on its own line made
 * Cloudflare's mcp.ts 71,926 lines long).
 */
function catalogLiteral(entries: readonly unknown[]): string {
  return entries.length ? `[\n${entries.map((entry) => `  ${JSON.stringify(entry)}`).join(",\n")}\n]` : "[]";
}

export function generateMcp(api: ApiIR, planned: LegacyNames): string {
  const className = planned.model.identity.clientClass.ts;
  const catalog = api.resources.flatMap((resource) =>
    resource.operations.map((op) => ({
      ...catalogNameOf(planned, op),
      operationId: op.id,
      method: op.method.toUpperCase(),
      path: op.path,
      summary: op.summary ?? `${resource.name} ${legacyMember(planned, op, "ts").method}`,
      pathParams: op.pathParams.map((param) => param.name),
      queryParams: op.queryParams.map((param) => param.name),
      body: catalogBodyFields(op, api.schemas),
      binaryUpload: Boolean(op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas)),
    })),
  );
  const tools = mcpMetaTools(api, planned);
  const identity = planned.model.identity;
  const requiredAuth = mcpRequiredAuth(api, identity);
  const mcpAuthSchemes = Object.fromEntries(requiredAuth.entries.map(({ name, env, scheme }, index) => (
    [name, { ...scheme, marker: `__lockstep_ambient_credential_${index}__`, env }]
  )));
  const legacyAuthScheme = requiredAuth.legacy;
  const hasAuth = Object.keys(mcpAuthSchemes).length > 0;

  return `import { Worker } from "node:worker_threads";

export const catalog = ${catalogLiteral(catalog)} as const;

export const spec = catalog;

export const tools = ${JSON.stringify(tools, null, 2)} as const;

export function listTools() {
  return tools;
}

// node:vm is not a security boundary: any host object in the sandbox reopens the real
// process through \`constructor\` chains, and the token also sat in the sandbox directly.
// So caller code runs in a worker that holds no token. The worker's fetch is forwarded
// here; auth is attached only for the API's own origin, so an escaped call cannot post
// the token to another host. The token never enters the worker's env or realm.
const DEFAULT_BASE_URL = ${JSON.stringify(api.baseUrl)};
// The kit's own env names, the ones the SDK, the CLI and the MCP server read.
const BASE_URL_ENV = ${JSON.stringify(identity.baseUrlEnv)};
const TOKEN_ENV = ${JSON.stringify(identity.credentialEnv)};
const SDK_URL = new URL("./sdk.ts", import.meta.url).href;
const CLASS_NAME = ${JSON.stringify(className)};
// A public, non-secret stand-in for the ambient credential. The default client carries
// it; the parent swaps it for the real token on same-origin requests. Reading it back
// reveals nothing worth stealing.
const AUTH_SCHEMES: Record<string, { kind: "none" | "bearer" | "basic" | "apiKey"; in?: "header" | "query" | "cookie"; name?: string; scheme?: string; marker: string; env: string }> = ${JSON.stringify(mcpAuthSchemes)};
const LEGACY_AUTH_SCHEME = ${JSON.stringify(legacyAuthScheme)};
// The compatibility token's public stand-in. The worker's SDK maps its token onto
// single-scheme requirements, so the marker can surface in any scheme position.
const LEGACY_TOKEN_MARKER = "__lockstep_ambient_token__";
const AUTH_QUERY_NAMES = Object.values(AUTH_SCHEMES)
  .filter((scheme) => scheme.kind === "apiKey" && scheme.in === "query" && scheme.name)
  .map((scheme) => scheme.name as string);
const WORKER_SOURCE = ${JSON.stringify(mcpWorkerSource())};

type WorkerMessage = {
  kind: string;
  id?: number;
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  ok?: boolean;
  json?: string;
  message?: string;
  status?: number;
};

function addAuth(url: string, headers: Record<string, string>, credentials: Record<string, string>, origin: string, legacyToken?: string): string {
  try { if (new URL(url).origin !== origin) return url; } catch { return url; }
  const target = new URL(url);
  for (const [name, scheme] of Object.entries(AUTH_SCHEMES)) {
    // A scheme position may carry its own marker (env credential) or the legacy token
    // marker (the SDK mapped the compatibility token onto a single-scheme requirement).
    const pick = (observed: string | undefined): string | undefined => {
      if (observed === scheme.marker) return credentials[name];
      if (observed === LEGACY_TOKEN_MARKER) return legacyToken;
      return undefined;
    };
    if (scheme.kind === "bearer") {
      const observed = headers.authorization?.startsWith("Bearer ") ? headers.authorization.slice("Bearer ".length) : undefined;
      const credential = pick(observed);
      if (credential) headers.authorization = credential.includes(" ") ? credential : "Bearer " + credential;
    } else if (scheme.kind === "basic") {
      const observed = headers.authorization === "Basic " + Buffer.from(scheme.marker + ":").toString("base64")
        ? scheme.marker
        : headers.authorization === "Basic " + Buffer.from(LEGACY_TOKEN_MARKER + ":").toString("base64")
          ? LEGACY_TOKEN_MARKER
          : undefined;
      const credential = pick(observed);
      if (credential) headers.authorization = "Basic " + Buffer.from(credential.includes(":") ? credential : credential + ":").toString("base64");
    } else if (scheme.kind === "apiKey" && scheme.in === "query" && scheme.name) {
      const credential = pick(target.searchParams.get(scheme.name) ?? undefined);
      if (credential) target.searchParams.set(scheme.name, credential);
    } else if (scheme.kind === "apiKey" && scheme.in === "cookie" && scheme.name && headers.cookie) {
      const prefix = scheme.name + "=";
      headers.cookie = headers.cookie.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
        const credential = part.startsWith(prefix) ? pick(part.slice(prefix.length)) : undefined;
        return credential ? prefix + credential : part;
      }).join("; ");
    } else if (scheme.kind === "apiKey" && scheme.name) {
      const header = scheme.name.toLowerCase();
      const credential = pick(headers[header]);
      if (credential) headers[header] = credential;
    }
  }
  return target.toString();
}

async function sameOriginFetch(url: string, init: RequestInit, origin: string): Promise<Response> {
  let current = url;
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
  for (let hop = 0; hop <= 5; hop += 1) {
    const response = await fetch(current, { ...init, method, headers, body, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) return response;
    const next = new URL(location, current);
    if (next.origin !== origin) throw new Error("refused cross-origin redirect from authenticated MCP request");
    // A Location that drops the query must not shed a query API key: the SDK's own
    // redirect loop never sees these hops, so the credential is restored here.
    for (const name of AUTH_QUERY_NAMES) {
      if (next.searchParams.has(name)) continue;
      for (const value of new URL(current).searchParams.getAll(name)) next.searchParams.append(name, value);
    }
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
      // fetch drops the request-body headers with the body. Keeping content-type here
      // makes a strict redirect target reject the MCP call the direct SDK completes.
      for (const name of Object.keys(headers)) {
        if (/^(content-type|content-length|content-encoding|content-language|content-location)$/i.test(name)) delete headers[name];
      }
    }
    current = next.toString();
  }
  throw new Error("too many redirects from authenticated MCP request");
}

function runInWorker(mode: "search" | "execute", code: string): Promise<unknown> {
  // Read the environment per call, not at import: the token and base URL may be set
  // after this module loads, and the token must never be captured in a module constant.
  const baseUrl = process.env[BASE_URL_ENV] ?? DEFAULT_BASE_URL;
  const legacyToken = ${hasAuth ? "process.env[TOKEN_ENV]" : "undefined"};
  const credentials: Record<string, string> = {};
  const ambientAuth: Record<string, object> = {};
  for (const [name, scheme] of Object.entries(AUTH_SCHEMES)) {
    const credential = (scheme.env ? process.env[scheme.env] : undefined) ?? (name === LEGACY_AUTH_SCHEME ? legacyToken : undefined);
    if (!credential) continue;
    credentials[name] = credential;
    ambientAuth[name] = scheme.kind === "bearer"
      ? { kind: "bearer", token: scheme.marker }
      : scheme.kind === "basic"
        ? { kind: "basic", username: scheme.marker, password: "" }
        : { kind: "apiKey", value: scheme.marker };
  }
  let origin = "";
  try { origin = new URL(baseUrl).origin; } catch { origin = ""; }
  return new Promise<unknown>((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      env: { [BASE_URL_ENV]: baseUrl },
      workerData: { sdkUrl: SDK_URL, className: CLASS_NAME, baseUrl, spec: catalog, auth: ambientAuth, token: legacyToken ? LEGACY_TOKEN_MARKER : undefined },
    });
    let settled = false;
    const stop = () => { clearTimeout(timer); void worker.terminate(); };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      stop();
      reject(new Error("execution timed out"));
    }, 4000);
    worker.on("message", async (msg: WorkerMessage) => {
      if (msg?.kind === "fetch") {
        try {
          const headers = msg.headers ?? {};
          const url = addAuth(msg.url ?? "", headers, credentials, origin, legacyToken ?? undefined);
          const res = await sameOriginFetch(url, { method: msg.method, headers, body: msg.body }, origin);
          const body = await res.text();
          worker.postMessage({ kind: "fetchResult", id: msg.id, status: res.status, statusText: res.statusText, headers: [...res.headers.entries()], body });
        } catch (error) {
          worker.postMessage({ kind: "fetchResult", id: msg.id, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (msg?.kind === "result") {
        if (settled) return;
        settled = true;
        stop();
        if (msg.ok) resolve(msg.json === undefined ? undefined : JSON.parse(msg.json));
        else reject(Object.assign(new Error(msg.message), msg.status === undefined ? {} : { status: msg.status }));
      }
    });
    worker.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      stop();
      reject(error);
    });
    worker.postMessage({ kind: "start", mode, code });
  });
}

export async function search(code: string): Promise<unknown> {
  const value = await runInWorker("search", code);
  // The 15-row cap is shared with classic mode: an agent never loads an
  // unbounded operation list into its context through this tool.
  return Array.isArray(value) ? value.slice(0, ${MCP_CLASSIC_MAX}) : value;
}

export async function execute(code: string): Promise<unknown> {
  return runInWorker("execute", code);
}

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export async function callTool(name: string, args: { code?: string }): Promise<ToolResult> {
  if (name !== "search" && name !== "execute") {
    throw new Error(\`unknown tool: \${name}\`);
  }
  if (typeof args?.code !== "string" || !args.code.trim()) {
    throw new Error("code is required");
  }
  try {
    const value = name === "search" ? await search(args.code) : await execute(args.code);
    return { content: [{ type: "text", text: JSON.stringify(value ?? null) }] };
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : undefined;
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text", text: JSON.stringify({ message, status }) }], isError: true };
  }
}
`;
}

/** JSON Schema for one IR schema. A named ref is inlined once; a cycle stops at `{}`. */
function jsonSchemaOf(schema: Schema, schemas: Record<string, Schema>, seen: ReadonlySet<string> = new Set()): Record<string, unknown> {
  const nullable = "nullable" in schema && schema.nullable;
  const typed = (kind: string, rest: Record<string, unknown> = {}) => ({ type: nullable ? [kind, "null"] : kind, ...rest });
  switch (schema.kind) {
    case "ref": {
      if (seen.has(schema.name)) return {};
      const target = schemas[schema.name];
      return target ? jsonSchemaOf(target, schemas, new Set([...seen, schema.name])) : {};
    }
    case "any":
      return {};
    case "string":
      return typed("string", {
        ...(schema.enum ? { enum: schema.enum } : {}),
        ...(schema.format ? { format: schema.format } : {}),
      });
    case "number":
    case "integer":
    case "boolean":
      return typed(schema.kind);
    case "array":
      return typed("array", { items: jsonSchemaOf(schema.items, schemas, seen) });
    case "object":
      return typed("object", {
        properties: Object.fromEntries(
          Object.entries(schema.properties).map(([name, property]) => [name, jsonSchemaOf(property, schemas, seen)]),
        ),
        ...(schema.required.length ? { required: schema.required } : {}),
        ...(schema.additional ? {} : { additionalProperties: false }),
      });
    case "union":
      return {
        anyOf: [
          ...schema.variants.map((variant) => jsonSchemaOf(variant, schemas, seen)),
          ...(nullable ? [{ type: "null" }] : []),
        ],
      };
  }
}

/** Path, query, header, and cookie params sit at the top level. A request body sits under `body`. */
function classicToolSchema(op: Operation, schemas: Record<string, Schema>): { schema: Record<string, unknown>; required: string[] } {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const addParam = (param: Param, always: boolean) => {
    if (param.name in properties) return;
    properties[param.name] = {
      ...jsonSchemaOf(param.schema, schemas),
      ...(param.description ? { description: param.description } : {}),
    };
    if (always || param.required) required.push(param.name);
  };
  for (const param of op.pathParams) addParam(param, true);
  for (const param of [...op.queryParams, ...op.headerParams, ...op.cookieParams]) addParam(param, false);
  if (op.body && !("body" in properties)) {
    properties.body = jsonSchemaOf(op.body, schemas);
    if (op.bodyRequired) required.push("body");
  }
  return {
    schema: { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false },
    required,
  };
}

function classicRows(api: ApiIR, planned: LegacyNames): { tool: { name: string; description: string; inputSchema: object }; call: string; required: string[]; unsupported?: string }[] {
  return api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const { schema, required } = classicToolSchema(op, api.schemas);
      const names = (params: Param[]) => JSON.stringify(params.map((param) => param.name));
      const binaryUpload = Boolean(op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas));
      const args = [
        ...op.pathParams.map((param) => `arg(args, ${JSON.stringify(param.name)})`),
        ...(op.body ? [`arg(args, "body")`] : []),
        ...(op.queryParams.length ? [`pick(args, ${names(op.queryParams)})`] : []),
        ...(op.headerParams.length ? [`pick(args, ${names(op.headerParams)})`] : []),
        ...(op.cookieParams.length ? [`pick(args, ${names(op.cookieParams)})`] : []),
      ].join(", ");
      return {
        tool: {
          name: adapterClassicTool(planned.model, legacyKeyOf(planned, op)),
          description: `${op.summary ? `${op.summary}. ` : ""}${op.method.toUpperCase()} ${op.path}.${binaryUpload ? " Binary upload requires the direct TypeScript or Python SDK; classic JSON tools refuse it." : ""}${op.deprecated ? " Deprecated." : ""}`,
          inputSchema: schema,
        },
        call: nativeTsOf(planned, op).ts ? nativeCall(nativeTsOf(planned, op), {
          path: (wire) => `arg(args, ${JSON.stringify(wire)})`,
          ...(op.body ? { body: `arg(args, "body")` } : {}),
          ...(op.queryParams.length ? { query: `pick(args, ${names(op.queryParams)})` } : {}),
          ...(op.headerParams.length ? { headers: `pick(args, ${names(op.headerParams)})` } : {}),
          ...(op.cookieParams.length ? { cookies: `pick(args, ${names(op.cookieParams)})` } : {}),
        }) : `client.${legacyRawId(planned, op, "ts")}(${args})`,
        required,
        ...(binaryUpload ? { unsupported: "binary multipart uploads require the direct TypeScript or Python SDK" } : {}),
      };
    }),
  );
}

/** What the MCP server emitter needs from the naming and call machinery in this file:
 *  one row per modeled operation, with the namespace and verb every other surface
 *  uses and the exact SDK call expression. `a` is the tool arguments object and `o`
 *  the SDK request options; `arg` and `pick` are defined by the server runtime. */
export interface McpOperationSeed {
  resource: Resource;
  op: Operation;
  ns: string;
  verb: string;
  /**
   * The TypeScript chain from the client to the method, `["orders", "items", "list"]` nested or `["ordersItems",
   * "list"]` flat: the MCP server names the operation `orders.items.list` from it, the name the SDK calls it by.
   */
  path?: readonly string[];
  call: string;
  /** The SDK method the call invokes, `client.orders.list`, for a caller that builds its own argument list. */
  target: string;
  binaryUpload: boolean;
  pageable: boolean;
  /** The native TypeScript method (design-pr6), which `call` invokes. */
  ts?: CliOperationInput["ts"];
  /**
   * The MCP server tool name the client model gives the operation (the kit's lock pins it), when the seeds come
   * from a generation's own plan. Absent, the server spells it from the namespace and the verb.
   */
  tool?: string;
}

/** A native method call for MCP: one SDK call; a list answers with its first page's body, what the API sent. */
export function nativeCall(seed: Pick<McpOperationSeed, "ts">, sources: TsCallSources): string {
  const call = tsCallExpression("client", seed.ts!.binding, sources);
  return seed.ts!.entry === "list" ? `${call}.then((page: { body: unknown }) => page.body)` : call;
}

/** The security schemes operations require, by authored name, for the MCP server's env contract. */
export function mcpServerAuthSchemes(api: ApiIR): Array<{ name: string; kind: string }> {
  return mcpRequiredAuth(api).entries.map(({ name, scheme }) => ({ name, kind: scheme.kind }));
}

/**
 * `planned` defaults to the compat plan of the view, so a caller that threads none (mcp-eval) names the tools a
 * default kit carries. A generation's own plan also hands each seed the model's tool name.
 */
export function mcpOperationSeeds(api: ApiIR, plan?: LegacyNames): McpOperationSeed[] {
  const planned = plan ?? legacyNames(api);
  return api.resources.flatMap((resource) =>
    resource.operations.map((op) => {
      const names = (params: Param[]) => JSON.stringify(params.map((param) => param.name));
      const args = [
        ...op.pathParams.map((param) => `arg(a, ${JSON.stringify(param.name)})`),
        ...(op.body ? [`arg(a, "body")`] : []),
        ...(op.queryParams.length ? [`pick(a, ${names(op.queryParams)})`] : []),
        ...(op.headerParams.length ? [`pick(a, ${names(op.headerParams)})`] : []),
        ...(op.cookieParams.length ? [`pick(a, ${names(op.cookieParams)})`] : []),
        "o",
      ].join(", ");
      const member = legacyMember(planned, op, "ts");
      const native = nativeTsOf(planned, op);
      const seed = { op, ...native };
      return {
        resource,
        op,
        ns: member.namespace,
        verb: member.method,
        path: member.path,
        call: native.ts ? nativeCall(seed, {
          path: (wire) => `arg(a, ${JSON.stringify(wire)})`,
          ...(op.body ? { body: `arg(a, "body")` } : {}),
          ...(op.queryParams.length ? { query: `pick(a, ${names(op.queryParams)})` } : {}),
          ...(op.headerParams.length ? { headers: `pick(a, ${names(op.headerParams)})` } : {}),
          ...(op.cookieParams.length ? { cookies: `pick(a, ${names(op.cookieParams)})` } : {}),
          options: "o",
        }) : `client.${legacyRawId(planned, op, "ts")}(${args})`,
        target: native.ts ? `client${native.ts.binding.path.map((segment) => `[${JSON.stringify(segment)}]`).join("")}` : `client.${legacyRawId(planned, op, "ts")}`,
        ...native,
        binaryUpload: Boolean(op.body && op.bodyEncoding === "multipart" && schemaContainsBinary(op.body, api.schemas)),
        pageable: legacyPageable(planned, op),
        ...(plan ? { tool: adapterMcpTool(plan.model, legacyKeyOf(plan, op)) } : {}),
      };
    }),
  );
}

export function generateClassicMcp(api: ApiIR, planned: LegacyNames): string {
  const className = planned.model.identity.clientClass.ts;
  const rows = classicRows(api, planned);
  const branches = rows.map(
    (row) => `  if (name === ${JSON.stringify(row.tool.name)}) {
${row.unsupported ? `    throw new Error(${JSON.stringify(row.unsupported)});\n` : ""}${row.required.length ? `    requireAll(args, ${JSON.stringify(row.required)});\n` : ""}    return () => ${row.call};
  }`,
  );

  // A native call with a params slot builds its params object through the one params rule, declared once here.
  const usesParams = rows.some((row) => row.call.includes("paramsObject("));
  return `import { ${className} } from "./sdk.ts";
${usesParams ? `\n${paramsObjectDeclaration()}\n` : ""}
export const tools = ${JSON.stringify(rows.map((row) => row.tool), null, 2)} as const;

export function listTools() {
  return tools;
}

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/** Tool arguments arrive as JSON, so the SDK's typed slots are cast at this boundary. */
function arg<T>(args: Record<string, unknown>, name: string): T {
  return args[name] as T;
}

function pick<T>(args: Record<string, unknown>, names: readonly string[]): T {
  return Object.fromEntries(names.map((name) => [name, args[name]]).filter(([, value]) => value !== undefined && value !== null)) as T;
}

function requireAll(args: Record<string, unknown>, names: readonly string[]): void {
  for (const name of names) {
    const value = args[name];
    if (value === undefined || value === null || value === "") throw new Error(\`\${name} is required\`);
  }
}

function plan(client: ${className}, name: string, args: Record<string, unknown>): () => Promise<unknown> {
${branches.join("\n")}
  throw new Error(\`unknown tool: \${name}\`);
}

export async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const client = new ${className}({
    baseUrl: process.env[${JSON.stringify(planned.model.identity.baseUrlEnv)}] ?? ${JSON.stringify(api.baseUrl)},
${authOf(api).kind === "none" ? "" : `    token: process.env[${JSON.stringify(planned.model.identity.credentialEnv)}],\n`}  });
  const call = plan(client, name, args ?? {});
  try {
    const value = await call();
    return { content: [{ type: "text", text: JSON.stringify(value ?? null) }] };
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : undefined;
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text", text: JSON.stringify({ message, status }) }], isError: true };
  }
}
`;
}
