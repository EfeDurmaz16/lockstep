import { spawnPython } from "./python-floor.js";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import {
  IDEMPOTENCY_HEADER,
  operationForRef,
  operationMatchesRef,
  operationRef,
  operationRouteRef,
  operationsOf,
  type ApiIR,
  type AuthScheme,
  type Operation,
  type Schema,
} from "./ir.js";
import { buildSurfacePlan, nsPagerName, validateValue, type SurfaceOperationPlan, type SurfacePlan } from "./generate.js";
import { dispatchParams } from "./schema.js";
import { appendMultipartBody, formBodyPairs } from "./formbody.js";
import { formatSpecWireCause, specWireFindings } from "./spec-wire.js";
import { jsIdent } from "./ident.js";
import { envelopeUnwrapKey, jsonEqual, meaningfulBodyEncodingDiff, meaningfulHeaderDiff, meaningfulResponseHeaderDiff, meaningfulUrlDiff } from "./normalize.js";
import { classifySeverity, type Severity } from "./severity.js";
import { invoke, routesFromIr, type CallStyle } from "./adapter.js";
import { PYTHON_WIRE_PRELUDE } from "./py-wire.js";
import { canonicalRequestBody, withFetchTrace, type WireTrace } from "./wire.js";
import { redactString, redactValue } from "./redact.js";
import { compareWalks, itemFingerprints, itemId, walkPagesFrom, type PageWalk } from "./paginate.js";
import { compareEvents, parseSseEvents } from "./sse.js";
import { GraphqlError, readGraphqlResponse } from "./graphql.js";

export type Surface = "http" | "ts" | "py" | "cli";

export type FindingClass = "client" | "spec" | "harness";

const HARNESS_CLASS_RE =
  /importerror|modulenotfounderror|cannot load|no adapter|empty adapter|did not execute|does not define class|no classes/i;
const HARNESS_DID_NOT_RUN_RE =
  /importerror|modulenotfounderror|typeerror|cannot load|no adapter|did not execute/i;

const WIRE_COMPARISON_KEY = randomBytes(32).toString("hex");

export interface Step {
  id?: string;
  name: string;
  operationId: string;
  args: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  cookies?: Record<string, string | number | boolean | undefined>;
  expectStatus?: number;
  /** The scenario deliberately exercises a failure path whose transport status
   *  may remain successful, as GraphQL authentication failures commonly do. */
  expectFailure?: boolean;
  walkPages?: number;
}

export interface RunOptions {
  baseUrl: string;
  token?: string;
  headers?: Record<string, string>;
  callStyle?: CallStyle;
  pythonRuntime?: string;
  pythonPath?: string;
  pythonIsolated?: boolean;
  target?: "adapter" | "generated-semantic";
  surfacePlan?: SurfacePlan;
}

const SAFE_PYTHON_ENV = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TZ",
  "CI",
  "NO_COLOR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "UV_CACHE_DIR",
  "UV_PYTHON_INSTALL_DIR",
  "UV_PYTHON_PREFERENCE",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
] as const;

function isolatedPythonEnv(options: RunOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of SAFE_PYTHON_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return {
    ...env,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: "1",
    PYTHONPATH: options.pythonPath ?? "",
    LOCKSTEP_CLIENT_TOKEN: options.token ?? "",
    LOCKSTEP_WIRE_KEY: WIRE_COMPARISON_KEY,
  };
}

export interface RequestTrace {
  method: string;
  url: string;
  headers: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
}

export interface ResponseTrace {
  status: number;
  headers: Record<string, string>;
  body?: unknown;
}

export interface Observation {
  surface: Surface;
  step: string;
  stepId?: string;
  operationId?: string;
  ok: boolean;
  status?: number;
  value?: unknown;
  error?: string;
  /** Application-level failure that a matching HTTP status cannot make successful. */
  failureKind?: "graphql";
  request?: RequestTrace;
  response?: ResponseTrace;
  label?: string;
  clientId?: string;
  wire?: WireTrace[];
  expectStatus?: number;
  expectFailure?: boolean;
  schema?: Schema;
  walk?: PageWalk;
  /** The generated pager threw while walking. Recorded, never swallowed: a pager
   *  that cannot walk pages must red the run, not skip the walk comparison. */
  walkError?: string;
  stream?: boolean;
  /** Dispatch-key header names the oracle sent; a surface that drops one reds. */
  dispatchHeaders?: string[];
}

export interface Mismatch {
  step: string;
  stepId?: string;
  operationId?: string;
  surface: Surface;
  expected: unknown;
  observed: unknown;
  cause: string;
  severity: Severity;
  expectedStatus?: number;
  observedStatus?: number;
  label?: string;
  clientId?: string;
  class: FindingClass;
}

export interface ConformanceReport {
  ok: boolean;
  oracle: Surface;
  observations: Observation[];
  mismatches: Mismatch[];
}

export function asRunOptions(baseUrlOrOptions: string | RunOptions): RunOptions {
  return typeof baseUrlOrOptions === "string" ? { baseUrl: baseUrlOrOptions } : baseUrlOrOptions;
}

function shouldWalk(op: Operation, step: Step): boolean {
  return Boolean(step.walkPages && step.walkPages > 0 && op.method === "get" && (op.kind === "list" || op.pagination));
}

async function walkGeneratedListAll(
  client: Record<string, unknown>,
  op: Operation,
  step: Step,
  surfacePlan: SurfacePlan,
): Promise<PageWalk | undefined> {
  const planned = surfaceOperation(surfacePlan, op);
  const handle = client[planned.semantic.ts.resource];
  if (!handle || typeof handle !== "object") return undefined;
  const record = handle as Record<string, unknown>;
  const listAll = record.paginate
    ?? record[nsPagerName("js", planned.semantic.ts.method, false)]
    ?? record.listAll;
  if (typeof listAll !== "function") return undefined;
  const maxPages = step.walkPages ?? 3;
  const ids: string[] = [];
  const rows: unknown[] = [];
  let pages = 0;
  const originalFetch = globalThis.fetch;
  const emptyPage = (() => {
    const path = op.pagination?.itemsPath ?? "$";
    if (path === "$") return [];
    const root: Record<string, unknown> = {};
    let holder = root;
    const parts = path.replace(/^\$\./, "").split(".").filter(Boolean);
    for (const [index, part] of parts.entries()) {
      if (index === parts.length - 1) holder[part] = [];
      else holder = holder[part] = {} as Record<string, unknown>;
    }
    return root;
  })();
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    if (pages >= maxPages) {
      return new Response(JSON.stringify(emptyPage), { status: 200, headers: { "content-type": "application/json" } });
    }
    pages += 1;
    return originalFetch(...args);
  }) as typeof fetch;
  // paginate streams; listAll collects into an array. Either shape walks.
  try {
    const produced = listAll.call(handle, step.query ?? {}) as AsyncIterable<unknown> | Promise<unknown[]>;
    const iterable = typeof (produced as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function"
      ? (produced as AsyncIterable<unknown>)
      : ((await (produced as Promise<unknown[]>)) as unknown[]);
    for await (const row of iterable) {
      rows.push(row);
      const id = itemId(row);
      if (id) ids.push(id);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  return { ids, pages, items: itemFingerprints(rows) };
}

function surfaceOperation(surfacePlan: SurfacePlan, op: Operation): SurfaceOperationPlan {
  const found = surfacePlan.operations.find((row) =>
    row.operationId === op.id && row.method === op.method.toUpperCase() && row.path === op.path,
  );
  if (!found) throw new Error(`surface plan missing ${op.method.toUpperCase()} ${op.path}`);
  return found;
}

function generatedTsArgs(op: Operation, step: Step): unknown[] {
  const graphqlVariables = {
    ...(typeof step.body === "object" && step.body !== null ? step.body : {}),
    ...step.args,
    ...Object.fromEntries(Object.entries(step.query ?? {}).filter(([, value]) => value !== undefined)),
  };
  return [
    ...op.pathParams.map((param) => step.args[param.name]),
    ...(op.body ? [op.graphql ? graphqlVariables : step.body] : []),
    ...(op.queryParams.length ? [step.query ?? {}] : []),
    ...(op.headerParams.length ? [step.headers ?? {}] : []),
    ...(op.cookieParams.length ? [step.cookies ?? {}] : []),
  ];
}

async function invokeGeneratedTs(
  client: Record<string, unknown>,
  planned: SurfaceOperationPlan,
  op: Operation,
  step: Step,
): Promise<unknown> {
  const resource = client[planned.semantic.ts.resource];
  if (!resource || typeof resource !== "object") {
    throw new Error(`generated SDK missing ${planned.semantic.ts.resource}`);
  }
  const fn = (resource as Record<string, unknown>)[planned.semantic.ts.method];
  if (typeof fn !== "function") {
    throw new Error(`generated SDK missing ${planned.semantic.ts.resource}.${planned.semantic.ts.method}`);
  }
  return fn.call(resource, ...generatedTsArgs(op, step));
}

function routeFor(api: ApiIR, op: Operation): ReturnType<typeof routesFromIr>[number] | undefined {
  const index = operationsOf(api).indexOf(op);
  return index < 0 ? undefined : routesFromIr(api)[index];
}

function fillPath(path: string, args: Record<string, unknown>): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = args[name];
    if (value === undefined) throw new Error(`missing path param ${name}`);
    return encodeURIComponent(String(value)).replace(/%2F/gi, "/");
  });
}

function joinUrl(baseUrl: string, path: string): URL {
  return new URL(`${baseUrl.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`);
}

// Shared with the generated clients via formBodyPairs: the oracle and the SDK
// must marshal a form body to the same bytes, or the conformance check grades
// against an encoder that is itself wrong (the blind-spot the shared helper closes).
function encodeRequestBody(body: unknown, bodyEncoding?: string): string | FormData {
  if (bodyEncoding === "form") return new URLSearchParams(formBodyPairs(body)).toString();
  if (bodyEncoding === "multipart") {
    const fd = new FormData();
    appendMultipartBody(fd, body);
    return fd;
  }
  return JSON.stringify(body);
}

function authSchemesForOperation(api: ApiIR, op: Operation): AuthScheme[] {
  const requirements = op.authRequirements ?? api.authRequirements;
  if (requirements !== undefined) {
    if (!requirements.length || requirements.some((alternative) => !alternative.schemes.length)) return [];
    return requirements[0]!.schemes.flatMap((required) => {
      const scheme = api.authSchemes?.[required.name];
      return scheme ? [scheme] : [];
    });
  }
  const legacy = api.authScheme ?? { kind: api.auth };
  return legacy.kind === "none" ? [] : [legacy];
}

function authHeaders(api: ApiIR, op: Operation, options: RunOptions, hasBody: boolean, url: URL, bodyEncoding?: string): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": "lockstep/0.1",
    ...options.headers,
  };
  const token = options.token;
  if (token) {
    for (const auth of authSchemesForOperation(api, op)) {
      if (auth.kind === "apiKey" && auth.in === "query" && auth.name) {
        url.searchParams.set(auth.name, token);
      } else if (auth.kind === "apiKey" && auth.in === "cookie" && auth.name) {
        headers.cookie = [headers.cookie, `${auth.name}=${token}`].filter(Boolean).join("; ");
      } else if (auth.kind === "apiKey" && auth.name) {
        headers[auth.name.toLowerCase()] = token;
      } else if (auth.kind === "basic") {
        const raw = token.includes(":") ? token : `${token}:`;
        headers.authorization = `Basic ${Buffer.from(raw).toString("base64")}`;
      } else if (auth.kind === "bearer") {
        headers.authorization = token.includes(" ") ? token : `Bearer ${token}`;
      }
    }
  }
  // multipart bodies carry their own boundary Content-Type set by fetch/FormData, so we leave it
  // unset here; runHttp records the one fetch actually produced.
  if (hasBody && bodyEncoding !== "multipart") headers["content-type"] = bodyEncoding === "form" ? "application/x-www-form-urlencoded" : "application/json";
  return headers;
}

function headerMap(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export async function runHttp(
  api: ApiIR,
  steps: Step[],
  baseUrlOrOptions: string | RunOptions,
): Promise<Observation[]> {
  const options = asRunOptions(baseUrlOrOptions);
  const out: Observation[] = [];
  for (const step of steps) {
    const op = operationForRef(api, step.operationId);
    const path = fillPath(op.path, step.args);
    const url = joinUrl(options.baseUrl, path);
    if (step.query && !op.graphql) {
      for (const [key, value] of Object.entries(step.query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    // A GraphQL op has no path or query slots; a step's identifying args and
    // pagination query values are variables.
    const gqlQueryVars = Object.fromEntries(Object.entries(step.query ?? {}).filter(([, value]) => value !== undefined));
    const gqlVariables = { ...(typeof step.body === "object" && step.body !== null ? step.body : {}), ...step.args, ...gqlQueryVars };
    const wireBody = op.graphql ? { query: op.graphql.document, variables: gqlVariables } : step.body;
    const headers = authHeaders(api, op, options, wireBody !== undefined, url, op.bodyEncoding);
    for (const [key, value] of Object.entries(step.headers ?? {})) headers[key.toLowerCase()] = value;
    if (op.cookieParams.length) {
      const cookies = Object.entries(step.cookies ?? {})
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
      if (cookies.length) headers.cookie = cookies.join("; ");
    }
    if (op.bodyEncoding === "multipart") {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === "content-type") delete headers[key];
      }
    }
    const wireRequest = new Request(url, {
      method: op.method.toUpperCase(),
      headers,
      body: wireBody === undefined ? undefined : encodeRequestBody(wireBody, op.bodyEncoding),
    });
    const canonicalBody = await canonicalRequestBody(wireRequest.clone()).catch(() => wireBody);
    const request = redactRequestTrace({
      method: op.method.toUpperCase(),
      url: url.toString(),
      headers: headerMap(wireRequest.headers),
      query: step.query && !op.graphql
        ? Object.fromEntries(
            Object.entries(step.query)
              .filter(([, value]) => value !== undefined)
              .map(([key, value]) => [key, String(value)]),
          )
        : undefined,
      body: canonicalBody,
    }, options.token, op.path);
    try {
      const response = await fetch(wireRequest);
      const text = await response.text();
      // GraphQL query and mutation responses are envelopes even when a server
      // mislabels their content type. Treating that header as SSE would bypass
      // the errors verdict and turn a 200 failure into success.
      const sse = !op.graphql && (op.stream || (response.headers.get("content-type") ?? "").includes("text/event-stream"));
      const responseBody = sse ? parseSseEvents(text) : text ? JSON.parse(text) : {};
      let value = responseBody;
      let graphqlError: GraphqlError | undefined;
      // The SDK's contract for a GraphQL op is the payload at data[field]; the
      // oracle uses the same envelope rule and records the original envelope.
      // GraphQL errors are application failures whatever HTTP status or partial
      // data came with them, and they never become retryable status failures.
      if (op.graphql) {
        try {
          value = readGraphqlResponse(responseBody, op.graphql.field);
        } catch (error) {
          if (!(error instanceof GraphqlError)) throw error;
          graphqlError = error;
          // Partial data keeps the success shape, data[field], so captures and
          // value comparison read one shape whatever the verdict.
          const partial = error.data;
          value = partial && typeof partial === "object" && !Array.isArray(partial)
            ? (partial as Record<string, unknown>)[op.graphql.field]
            : undefined;
        }
      }
      const ok = response.ok && !graphqlError;
      const walk =
        response.ok && shouldWalk(op, step)
          ? await walkPagesFrom(url.toString(), value, {
              maxPages: step.walkPages,
              itemsPath: op.pagination?.itemsPath,
              pagination: op.pagination,
              headers,
            })
          : undefined;
      const dispatchHeaderNames = Object.keys(dispatchParams(op).headers);
      out.push({
        surface: "http",
        step: step.name,
        stepId: step.id,
        operationId: step.operationId,
        ok,
        status: response.status,
        value,
        ...(graphqlError ? {
          // Count only the server's own errors array; a synthetic reader error
          // (non-object body, missing selected field) reports its message.
          error: Array.isArray((responseBody as { errors?: unknown } | null)?.errors)
            ? `GraphQL response contained ${graphqlError.errors.length} error${graphqlError.errors.length === 1 ? "" : "s"}`
            : `GraphQL ${graphqlError.message}`,
          failureKind: "graphql" as const,
        } : {}),
        request,
        ...(dispatchHeaderNames.length ? { dispatchHeaders: dispatchHeaderNames } : {}),
        response: { status: response.status, headers: headerMap(response.headers), body: responseBody },
        expectStatus: step.expectStatus,
        expectFailure: step.expectFailure,
        schema: op.success,
        walk,
        stream: sse || undefined,
      });
    } catch (error) {
      out.push({
        surface: "http",
        step: step.name,
        stepId: step.id,
        operationId: step.operationId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        request,
        expectFailure: step.expectFailure,
      });
    }
  }
  return out;
}

function loadableSdk(sdkPath: string): { path: string; cleanup: () => void } {
  if (!sdkPath.endsWith(".ts")) return { path: sdkPath, cleanup: () => {} };
  const source = ts.sys.readFile(sdkPath);
  if (!source) throw new Error(`cannot read ${sdkPath}`);
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: sdkPath,
  }).outputText;
  const out = join(dirname(sdkPath), `.lockstep-sdk-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, js);
  return {
    path: out,
    cleanup: () => {
      try {
        unlinkSync(out);
      } catch {
        /* already gone */
      }
    },
  };
}

function plannedRequest(api: ApiIR, step: Step, options: RunOptions): RequestTrace {
  const op = operationForRef(api, step.operationId);
  const path = fillPath(op.path, step.args);
  const url = joinUrl(options.baseUrl, path);
  if (step.query) {
    for (const [key, value] of Object.entries(step.query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
  }
  // A query apiKey scheme writes the key into url.searchParams, so the headers are built
  // before the URL is read; the other order snapshots a URL no surface ever sends.
  const headers = authHeaders(api, op, options, step.body !== undefined, url, op.bodyEncoding);
  for (const [key, value] of Object.entries(step.headers ?? {})) headers[key.toLowerCase()] = value;
  if (op.bodyEncoding === "multipart") {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === "content-type") delete headers[key];
    }
  }
  return redactRequestTrace({
    method: op.method.toUpperCase(),
    url: url.toString(),
    headers,
    body: step.body,
  }, options.token, op.path);
}

function requestCredentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return compact === "password" || compact === "privatekey" || compact.endsWith("secret") ||
    compact.endsWith("key") || compact.includes("token") || compact.includes("credential") || compact.endsWith("signature");
}

function redactRequestText(value: string, token?: string): string {
  return token ? value.split(token).join("<credential>") : value;
}

function requestCredentialTag(value: string): string {
  return `<credential:${createHmac("sha256", WIRE_COMPARISON_KEY).update(value).digest("hex")}>`;
}

function canonicalRequestCredential(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "bigint") return `bigint:${value.toString()}`;
  if (Array.isArray(value)) return `[${value.map(canonicalRequestCredential).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, item]) => `${JSON.stringify(name)}:${canonicalRequestCredential(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function redactRequestValue(value: unknown, token?: string, key?: string): unknown {
  if (key && requestCredentialLike(key)) {
    return requestCredentialTag(canonicalRequestCredential(value));
  }
  if (typeof value === "string") return redactRequestText(value, token);
  if (Array.isArray(value)) return value.map((item) => redactRequestValue(item, token));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, redactRequestValue(item, token, childKey)]));
  }
  return value;
}

function redactRequestUrl(raw: string, token?: string, pathTemplate?: string): string {
  try {
    const url = new URL(raw);
    if (pathTemplate) {
      const actual = url.pathname.split("/");
      const template = pathTemplate.split("/");
      const start = actual.length - template.length;
      for (let index = 0; index < template.length; index += 1) {
        const match = /^\{([^}]+)\}$/.exec(template[index] ?? "");
        const actualIndex = start + index;
        if (!match || actualIndex < 0 || !requestCredentialLike(match[1]!)) continue;
        const segment = actual[actualIndex] ?? "";
        let decoded = segment;
        try {
          decoded = decodeURIComponent(segment);
        } catch {
          // A malformed escape must not make the whole URL redaction fall back to
          // the raw URL. Tag the encoded segment itself instead.
        }
        actual[actualIndex] = requestCredentialTag(decoded);
      }
      url.pathname = actual.join("/");
    }
    for (const key of [...url.searchParams.keys()]) {
      const values = url.searchParams.getAll(key);
      url.searchParams.delete(key);
      for (const value of values) url.searchParams.append(
        key,
        requestCredentialLike(key) ? requestCredentialTag(value) : redactRequestText(value, token),
      );
    }
    return redactRequestText(url.toString(), token);
  } catch {
    return redactRequestText(raw, token);
  }
}

function redactRequestHeaders(headers: Record<string, string>, token?: string): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => {
    const safe = redactRequestText(value, token);
    const sensitive = /^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(key) || requestCredentialLike(key);
    if (!sensitive) return [key, safe];
    return [key, requestCredentialTag(value)];
  }));
}

function redactRequestTrace(request: RequestTrace, token?: string, pathTemplate?: string): RequestTrace {
  return {
    ...request,
    url: redactRequestUrl(request.url, token, pathTemplate),
    headers: redactRequestHeaders(request.headers, token),
    query: redactRequestValue(request.query, token) as Record<string, string> | undefined,
    body: redactRequestValue(request.body, token),
  };
}

// lockstep adapt drafts a class named after the API; lockstep.yaml may still say CustomerClient.
// When the configured name is absent, a single exported class is unambiguous. Anything else is an error.
function resolveClientClass(
  mod: Record<string, unknown>,
  className: string,
  sdkPath: string,
): new (options: { baseUrl: string; token?: string; headers?: Record<string, string> }) => Record<string, unknown> {
  const named = mod[className];
  if (typeof named === "function") return named as never;
  const classes = Object.entries(mod).filter(
    ([name, value]) => typeof value === "function" && /^[A-Z]/.test(name) && (value as { prototype?: unknown }).prototype,
  );
  const clientLike = classes.filter(([name]) => /Client$|Published$/.test(name));
  const candidates = clientLike.length > 0 ? clientLike : classes;
  if (candidates.length === 1) return candidates[0]![1] as never;
  throw new Error(
    `${sdkPath} does not export class ${className}. Exports: ${Object.keys(mod).join(", ") || "none"}. Set clients[].className in lockstep.yaml.`,
  );
}

export async function runTs(
  sdkPath: string,
  className: string,
  api: ApiIR,
  steps: Step[],
  baseUrlOrOptions: string | RunOptions,
): Promise<Observation[]> {
  const options = asRunOptions(baseUrlOrOptions);
  const loadable = loadableSdk(sdkPath);
  let mod: Record<string, unknown>;
  try {
    mod = await import(pathToFileURL(loadable.path).href) as Record<string, unknown>;
  } finally {
    loadable.cleanup();
  }
  const Client = resolveClientClass(mod as Record<string, unknown>, className, sdkPath);
  const client = new Client({ baseUrl: options.baseUrl, token: options.token, headers: options.headers });
  const surfacePlan = options.surfacePlan ?? buildSurfacePlan(api);
  const out: Observation[] = [];
  for (const step of steps) {
    const op = operationForRef(api, step.operationId);
    const request = plannedRequest(api, step, options);
    try {
      const route = routeFor(api, op);
      // validateValue runs inside the traced region: a throw there is about a call that
      // really went out, and outside it the wire trace would be lost with the error.
      const { value, traces } = await withFetchTrace(async () => {
        const returned = options.target === "generated-semantic"
          ? await invokeGeneratedTs(client, surfaceOperation(surfacePlan, op), op, step)
          : route
          ? await invoke(client, route, { args: step.args, body: step.body, query: step.query, headers: step.headers, cookies: step.cookies }, options.callStyle ?? "lockstep")
          : await (client as Record<string, (...callArgs: unknown[]) => unknown>)[
              surfacePlan.operations.find((row) => row.operationId === op.id && row.method === op.method.toUpperCase() && row.path === op.path)?.raw.ts
                ?? (typeof (client as Record<string, unknown>)[step.operationId] === "function" ? step.operationId : jsIdent(step.operationId))
            ]!(
              ...[
                ...op.pathParams.map((p) => step.args[p.name]),
                ...(op.body ? [step.body] : []),
                ...(op.queryParams.length ? [step.query ?? {}] : []),
              ],
            );
        if (!op.stream) validateValue(op.success, returned, step.name);
        return returned;
      }, { secrets: options.token ? [options.token] : [], comparisonKey: WIRE_COMPARISON_KEY, pathTemplate: op.path });
      const recorded = client.lastRequest as RequestTrace | undefined;
      const wire = traces[0];
      let walk: PageWalk | undefined;
      let walkError: string | undefined;
      if (shouldWalk(op, step)) {
        try {
          walk = await walkGeneratedListAll(client as unknown as Record<string, unknown>, op, step, surfacePlan);
        } catch (error) {
          walk = undefined;
          walkError = error instanceof Error ? error.message : String(error);
        }
      }
      out.push({
        surface: "ts",
        step: step.name,
        stepId: step.id,
        operationId: step.operationId,
        ok: true,
        status: wire?.status,
        value,
        // Headers come from the wire when a trace exists: the client's own
        // bookkeeping cannot know what fetch materialized (a multipart boundary),
        // and the Python driver is already wire-first.
        request: recorded
          ? { method: recorded.method, url: recorded.url, headers: wire?.requestHeaders ?? recorded.headers, body: recorded.body }
          : wire
            ? { method: wire.method, url: wire.url, headers: wire.requestHeaders, body: wire.requestBody }
            : request,
        response: {
          status: wire?.status ?? 200,
          headers: wire?.responseHeaders ?? {},
          body: wire?.responseBody ?? value,
        },
        wire: traces,
        expectStatus: step.expectStatus,
        walk,
        walkError,
      });
    } catch (error) {
      const traces = error && typeof error === "object" && "traces" in error && Array.isArray(error.traces)
        ? error.traces as WireTrace[]
        : [];
      const status = error && typeof error === "object" && "status" in error && typeof error.status === "number"
        ? error.status
        : traces[0]?.status;
      out.push({
        surface: "ts",
        step: step.name,
        stepId: step.id,
        operationId: step.operationId,
        ok: false,
        status,
        error: error instanceof Error ? error.message : String(error),
        request: requestFromWire(traces[0], request),
        wire: traces,
        expectStatus: step.expectStatus,
      });
    }
  }
  return out;
}

export async function runPython(
  sdkPath: string,
  className: string,
  api: ApiIR,
  steps: Step[],
  baseUrlOrOptions: string | RunOptions,
): Promise<Observation[]> {
  const options = asRunOptions(baseUrlOrOptions);
  const operations = operationsOf(api);
  const routeMap = Object.fromEntries(
    routesFromIr(api).flatMap((route, index) => {
      const op = operations[index]!;
      const entries: Array<[string, typeof route]> = [
        [operationRef(api, op), route],
        [operationRouteRef(op), route],
        [op.id, route],
      ];
      return entries.filter(([ref]) => operationMatchesRef(api, op, ref));
    }),
  );
  const pathMap = Object.fromEntries(
    operations.flatMap((op) => [
      [operationRef(api, op), op.path],
      [operationRouteRef(op), op.path],
      [op.id, op.path],
    ]),
  );
  const script = `
import asyncio, importlib.util, inspect, json, os, sys
${PYTHON_WIRE_PRELUDE}
sys.path.insert(0, ${JSON.stringify(dirname(sdkPath))})
_spec = importlib.util.spec_from_file_location("lockstep_published_client", ${JSON.stringify(sdkPath)})
if _spec is None or _spec.loader is None:
    raise ImportError(${JSON.stringify(`cannot load ${sdkPath}`)})
_mod = importlib.util.module_from_spec(_spec)
sys.modules["lockstep_published_client"] = _mod
_spec.loader.exec_module(_mod)
Client = getattr(_mod, ${JSON.stringify(className)}, None)
if Client is None:
    if ${JSON.stringify(className)}.startswith("Async"):
        raise AttributeError("adapter does not define class ${className}")
    _cands = [v for k, v in vars(_mod).items() if isinstance(v, type) and getattr(v, "__module__", "") == _mod.__name__ and not hasattr(v, "__required_keys__")]
    _client_like = [v for v in _cands if v.__name__.endswith("Client") or v.__name__.endswith("Published")]
    if _client_like:
        _cands = _client_like
    _sync = [v for v in _cands if not v.__name__.startswith("Async")]
    if len(_sync) == 1:
        Client = _sync[0]
    elif len(_cands) == 1:
        Client = _cands[0]
    else:
        raise AttributeError("adapter does not define class ${className}; found: " + (", ".join(c.__name__ for c in _cands) or "no classes") + ". Set clients[].className in lockstep.yaml.")
payload = json.loads(sys.stdin.read())
steps = payload["steps"]
client_headers = payload.get("headers") or {}
token = os.environ.get("LOCKSTEP_CLIENT_TOKEN") or ""
client_params = inspect.signature(Client).parameters
client_kwargs = {}
if "headers" in client_params:
    client_kwargs["headers"] = client_headers
if "max_retries" in client_params:
    client_kwargs["max_retries"] = 0
client = Client(${JSON.stringify(options.baseUrl)}, token, **client_kwargs)
routes = json.loads(${JSON.stringify(JSON.stringify(routeMap))})
paths = json.loads(${JSON.stringify(JSON.stringify(pathMap))})
style = ${JSON.stringify(options.callStyle ?? "lockstep")}
target = ${JSON.stringify(options.target ?? "adapter")}
out = []

def generated_semantic(route, step):
    semantic = step["semantic"]["py"]
    ns = getattr(client, semantic["resource"], None)
    if ns is None:
        raise AttributeError("generated SDK missing " + semantic["resource"])
    fn = getattr(ns, semantic["method"], None)
    if not callable(fn):
        raise AttributeError("generated SDK missing " + semantic["resource"] + "." + semantic["method"])
    inputs = semantic["inputs"]
    args = step.get("args") or {}
    positional = [args[field["wire"]] for field in inputs["path"]]
    kwargs = {}
    body_present = "body" in step
    body = step.get("body")
    if route.get("graphql"):
        body = dict(body) if isinstance(body, dict) else {}
        body.update(args)
        body.update({k: v for k, v in (step.get("query") or {}).items() if v is not None})
    body_plan = inputs.get("body")
    if body_plan and body_plan["kind"] == "fields":
        selector = body_plan.get("bodySelector") or {}
        selector_name = selector.get("name")
        selector_accepts = selector.get("accepts") or []
        if body_present and body is None and selector_name and "json_null" in selector_accepts:
            kwargs[selector_name] = _mod.JSON_NULL
        elif body_present and body == {} and selector_name and "object" in selector_accepts:
            kwargs[selector_name] = {}
        else:
            body_obj = body if isinstance(body, dict) else {}
            known = set()
            for field in body_plan["fields"]:
                known.add(field["wire"])
                if field["wire"] in body_obj:
                    kwargs[field["name"]] = body_obj[field["wire"]]
            extra_name = body_plan.get("extraBody")
            if extra_name:
                extra = {key: value for key, value in body_obj.items() if key not in known}
                if extra:
                    kwargs[extra_name] = extra
    elif body_plan and body_present:
        kwargs[body_plan["name"]] = _mod.JSON_NULL if body is None and body_plan.get("nullableBody") else body
    for group, values in (
        (inputs["query"], step.get("query") or {}),
        (inputs["headers"], step.get("headers") or {}),
        (inputs["cookies"], step.get("cookies") or {}),
    ):
        for field in group:
            if field["wire"] in values:
                kwargs[field["name"]] = values[field["wire"]]
    for key, value in (step.get("headers") or {}).items():
        if key.lower() == ${JSON.stringify(IDEMPOTENCY_HEADER.toLowerCase())}:
            kwargs["idempotency_key"] = value
    return fn(*positional, **kwargs)

def pick(route):
    op = route["operationId"]
    keys = [route.get("directMethods", {}).get("py"), op]
    for sep in (":", ".", "-"):
        keys.append(op.replace(sep, "_"))
    keys.append(op.replace(":", "_").replace(".", "_").replace("-", "_"))
    for key in dict.fromkeys(keys):
        if not key:
            continue
        fn = getattr(client, key, None)
        if callable(fn):
            return fn
    ns = getattr(client, route["resource"], None)
    if ns is not None:
        for name in [route["method"], *route.get("altMethods", [])]:
            fn = getattr(ns, name, None)
            if fn:
                return fn
    raise AttributeError("no adapter for " + route["operationId"])

def recorded_request(traces):
    last = getattr(client, "last_request", None)
    if isinstance(last, dict) and last.get("url"):
        return last
    wire = traces[0] if traces else None
    if wire and wire.get("url"):
        return {
            "method": wire.get("method"),
            "url": wire.get("url"),
            "headers": wire.get("requestHeaders") or {},
            "body": wire.get("requestBody"),
        }
    return None

def pager_for(route, step):
    if target == "generated-semantic":
        semantic = step["semantic"]["py"]
        ns = getattr(client, semantic["resource"], None)
        if ns is None:
            return None
        candidates = ["paginate", "paginate_" + semantic["method"], "list_all"]
        for candidate in candidates:
            fn = getattr(ns, candidate, None)
            if callable(fn):
                return fn
        return None
    base = (route.get("directMethods") or {}).get("py") or route["operationId"].replace(":", "_").replace(".", "_").replace("-", "_")
    snake = ""
    for index, char in enumerate(base):
        if char.isupper() and index:
            snake += "_"
        snake += char.lower()
    if snake.startswith("list_"):
        name = "paginate_" + snake[5:]
    elif snake.startswith("list") and len(snake) > 4:
        name = "paginate_" + snake[4:]
    else:
        name = "paginate_" + snake
    direct = getattr(client, name, None)
    if callable(direct):
        return direct
    resources = [route.get("resource"), *(route.get("altResources") or [])]
    for resource in resources:
        if not resource:
            continue
        ns = getattr(client, resource, None)
        if ns is None:
            continue
        for candidate in ("paginate", name):
            fn = getattr(ns, candidate, None)
            if callable(fn):
                return fn
    return None

async def collect_async_rows(value, rows):
    if inspect.isawaitable(value):
        value = await value
    if hasattr(value, "__aiter__"):
        async for row in value:
            rows.append(row)
        return
    for row in value:
        rows.append(row)

def collect_pager(route, step):
    global WIRE_MAX_REQUESTS, WIRE_REQUESTS
    pager = pager_for(route, step)
    if pager is None:
        raise AttributeError("generated Python pager is missing")
    WIRE.clear()
    WIRE_REQUESTS = 0
    WIRE_MAX_REQUESTS = int(step.get("walkPages") or 3)
    rows = []
    try:
        if not inspect.signature(pager).parameters:
            produced = pager()
        elif target == "generated-semantic":
            produced = pager(query=step.get("query") or {})
        else:
            produced = pager(step.get("query") or {})
        if inspect.isawaitable(produced) or hasattr(produced, "__aiter__"):
            asyncio.run(collect_async_rows(produced, rows))
        else:
            for row in produced:
                rows.append(row)
    except _WireBudgetReached:
        pass
    finally:
        pages = WIRE_REQUESTS
        WIRE_MAX_REQUESTS = None
        WIRE.clear()
    return {"rows": as_jsonable(rows), "pages": pages}

for step in steps:
    try:
        WIRE_PATH_TEMPLATE = paths.get(step["operationId"])
        args = step.get("args", {})
        body = step.get("body")
        route = routes[step["operationId"]]
        fn = None if target == "generated-semantic" else pick(route)
        if target == "generated-semantic":
            value = generated_semantic(route, step)
        elif style == "kwargs":
            payload = dict(args)
            if step.get("query"):
                payload.update({k: v for k, v in step["query"].items() if v is not None})
            if isinstance(body, dict):
                payload.update(body)
            elif body is not None:
                payload["body"] = body
            value = fn(**payload)
        else:
            positional = [args[name] for name in route["pathParams"]]
            if route["hasBody"]:
                if route.get("graphql"):
                    folded = dict(body) if isinstance(body, dict) else {}
                    folded.update(args)
                    folded.update({k: v for k, v in (step.get("query") or {}).items() if v is not None})
                    positional.append(folded)
                else:
                    positional.append(body)
            kwargs = {}
            if route["hasQuery"]:
                kwargs["query"] = step.get("query") or {}
            if route.get("hasHeaders"):
                kwargs["headers"] = step.get("headers") or {}
            if route.get("hasCookies"):
                kwargs["cookies"] = step.get("cookies") or {}
            value = fn(*positional, **kwargs)
        if inspect.iscoroutine(value):
            value = asyncio.run(value)
        traces = list(WIRE)
        WIRE.clear()
        request_record = recorded_request(traces)
        walk = None
        walk_error = None
        if step.get("walkPages"):
            try:
                walk = collect_pager(route, step)
            except Exception as pager_error:
                walk_error = str(pager_error)
        out.append({"surface": "py", "step": step["name"], "ok": True, "value": as_jsonable(value), "request": request_record, "wire": traces, "walk": walk, "walkError": walk_error})
    except Exception as error:
        traces = list(WIRE)
        WIRE.clear()
        status = getattr(error, "status", None)
        if status is None and traces:
            status = traces[-1].get("status")
        out.append({"surface": "py", "step": step["name"], "ok": False, "error": str(error), "status": status, "request": recorded_request(traces), "wire": traces})
print(json.dumps(out, default=as_jsonable))
`;
  const file = join(tmpdir(), `lockstep-py-${Date.now()}-${Math.random().toString(16).slice(2)}.py`);
  writeFileSync(file, script);
  return new Promise((resolve) => {
    const childEnv = options.pythonIsolated
      ? isolatedPythonEnv(options)
      : {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: "1",
          LOCKSTEP_CLIENT_TOKEN: options.token ?? "",
          LOCKSTEP_WIRE_KEY: WIRE_COMPARISON_KEY,
          ...(!options.token ? { LOCKSTEP_TOKEN: "" } : {}),
          ...(options.pythonPath ? { PYTHONPATH: options.pythonPath } : {}),
        };
    const child = spawnPython([file], {
      floor: options.pythonRuntime,
      withRuntimeDependencies: !options.pythonIsolated,
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnv,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      try {
        unlinkSync(file);
      } catch {
        /* already gone */
      }
      resolve(
        steps.map((step) => ({
          surface: "py" as const,
          step: step.name,
          stepId: step.id,
          operationId: step.operationId,
          ok: false,
          error: stderr || "python3 timed out",
          request: plannedRequest(api, step, options),
        })),
      );
    }, 30_000);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const cleanup = (): void => {
      try {
        unlinkSync(file);
      } catch {
        /* already gone */
      }
    };
    child.on("close", (status) => {
      clearTimeout(timer);
      cleanup();
      if (status !== 0) {
        resolve(
          steps.map((step) => ({
            surface: "py" as const,
            step: step.name,
            stepId: step.id,
            operationId: step.operationId,
            ok: false,
            error: firstErrorLine(stderr || stdout || "python3 failed"),
          })),
        );
        return;
      }
      const parsed = JSON.parse(stdout) as Array<Observation & { walk?: PageWalk & { rows?: unknown[] } }>;
      resolve(
        parsed.map((row, index) => {
          const planned = plannedRequest(api, steps[index] ?? { name: row.step, operationId: "", args: {} }, options);
          const wire = Array.isArray(row.wire) ? row.wire[0] : undefined;
          const walk = row.walk
            ? { ids: (row.walk.rows ?? []).map(itemId).filter((id): id is string => id !== undefined), pages: row.walk.pages, items: itemFingerprints(row.walk.rows ?? []) }
            : undefined;
          return {
            ...row,
            walk,
            stepId: steps[index]?.id,
            operationId: steps[index]?.operationId,
            expectStatus: steps[index]?.expectStatus,
            status: row.status ?? wire?.status,
            request: requestFromWire(wire, planned, row.request),
          };
        }),
      );
    });
    const surfacePlan = options.surfacePlan ?? buildSurfacePlan(api);
    child.stdin?.write(JSON.stringify({
      headers: options.headers ?? {},
      steps: steps.map((step) => {
        const op = operationForRef(api, step.operationId);
        const planned = surfaceOperation(surfacePlan, op);
        return { ...step, pyId: planned.raw.py, semantic: planned.semantic };
      }),
    }));
    child.stdin?.end();
  });
}

export function compare(
  oracle: Observation[],
  others: Observation[],
  schemas: Record<string, Schema>,
  ignore: string[] = [],
  isVolatile?: (key: string) => boolean,
): ConformanceReport {
  const mismatches: Mismatch[] = [];
  const observations = [...oracle, ...others];
  for (const observed of others) {
    const expected = oracle.find((item) =>
      observed.stepId && item.stepId
        ? item.stepId === observed.stepId && item.operationId === observed.operationId
        : item.step === observed.step,
    );
    if (!expected) continue;
    const requestCause = requestDiff(expected, observed, ignore);
    if (requestCause) {
      mismatches.push(makeMismatch(expected, observed, requestCause));
      continue;
    }
    if (clientDidNotRun(observed)) {
      mismatches.push(makeMismatch(expected, observed, `published client did not execute: ${observed.error ?? "error"}`));
      continue;
    }
    // The generic header diff only compares authorization and content-type; a
    // dropped dispatch key would otherwise route to a sibling op unseen. After
    // the did-not-run check, so a crashed client keeps its honest cause.
    const droppedKey = (expected.dispatchHeaders ?? []).find((name) => {
      const sent = (headers?: Record<string, string>) => Boolean(headers && Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase()));
      return sent(expected.request?.headers) && !sent(observed.request?.headers);
    });
    if (droppedKey) {
      mismatches.push(makeMismatch(expected, observed, `missing dispatch header ${droppedKey}`));
      continue;
    }
    const expectStatus = expected.expectStatus ?? observed.expectStatus;
    if (expectStatus !== undefined) {
      if (expected.status !== expectStatus) {
        mismatches.push(makeMismatch(expected, observed, `status: expected ${expectStatus}, observed ${expected.status}`));
        continue;
      }
      if (observed.status !== undefined && observed.status !== expectStatus) {
        mismatches.push(makeMismatch(expected, observed, `status: expected ${expectStatus}, observed ${observed.status}`));
        continue;
      }
      if (!observed.ok || observed.status === expectStatus) continue;
    }
    if (!expected.ok && !observed.ok) {
      if (
        expected.status !== undefined &&
        observed.status !== undefined &&
        expected.status !== observed.status
      ) {
        mismatches.push(makeMismatch(expected, observed, `status: expected ${expected.status}, observed ${observed.status}`));
      }
      continue;
    }
    if (expected.ok !== observed.ok) {
      const cause = expected.ok
        ? `${observed.label ?? observed.surface} failed while HTTP succeeded: ${observed.error ?? "error"}`
        : `HTTP failed while ${observed.label ?? observed.surface} succeeded: ${expected.error ?? expected.status}`;
      mismatches.push(makeMismatch(expected, observed, cause));
      continue;
    }
    if (expected.status !== undefined && observed.status !== undefined && expected.status !== observed.status) {
      mismatches.push(makeMismatch(expected, observed, `status: expected ${expected.status}, observed ${observed.status}`));
      continue;
    }
    const responseHeaderCause = meaningfulResponseHeaderDiff(expected.response?.headers, observed.response?.headers);
    if (responseHeaderCause) {
      mismatches.push(makeMismatch(expected, observed, responseHeaderCause));
      continue;
    }
    if (expected.stream && Array.isArray(expected.value) && Array.isArray(observed.value)) {
      const streamCause = compareEvents(expected.value, observed.value);
      if (streamCause) mismatches.push(makeMismatch(expected, observed, streamCause));
    } else if (!jsonEqual(expected.value, observed.value, ignore, isVolatile)) {
      mismatches.push(makeMismatch(expected, observed, describeCause(expected.value, observed.value)));
    }
    if (expected.walk && observed.walkError) {
      // The pager threw mid-walk while the oracle walked real rows. Swallowing this
      // into a skipped comparison is how eight broken pager sites stayed green: no
      // walk on the client side meant no walk verdict at all. When the oracle itself
      // read zero rows there is nothing to disagree about, and the generated pager's
      // own loud throw is the runtime verdict.
      mismatches.push(makeMismatch(expected, observed, `pagination: generated pager could not walk pages: ${observed.walkError}`));
    } else if (expected.walk && !observed.walk) {
      mismatches.push(makeMismatch(expected, observed, "pagination: generated surface did not produce walk evidence"));
    } else if (expected.walk && observed.walk) {
      const walkCause = compareWalks(expected.walk, observed.walk);
      if (walkCause) mismatches.push(makeMismatch(expected, observed, walkCause));
    }
  }
  for (const http of oracle) {
    // A 404 sentinel nobody asked for means the reference server never routed
    // the call. Without this the oracle and the clients can agree on the same
    // wrong bytes and a dead route reads as a pass.
    const sentinel = http.value as { error?: unknown } | undefined;
    if (http.status === 404 && http.expectStatus !== 404 && sentinel && typeof sentinel === "object" && sentinel.error === "no_route") {
      mismatches.push({
        step: http.step,
        surface: "http",
        expected: "a routed operation",
        observed: http.value,
        cause: "reference server never routed this call: no route matched the request path",
        severity: "high",
        expectedStatus: http.expectStatus,
        observedStatus: http.status,
        label: "harness",
        class: "harness",
      });
      continue;
    }
    // A matching client failure proves parity, not a successful GraphQL
    // operation. Keep unexpected GraphQL errors red even when every generated
    // surface rejects the same 200 envelope. Deliberate negative scenarios are
    // marked separately because GraphQL does not map errors onto HTTP statuses.
    if (http.failureKind === "graphql" && !http.expectFailure) {
      mismatches.push({
        step: http.step,
        stepId: http.stepId,
        operationId: http.operationId,
        surface: "http",
        expected: "a successful oracle operation",
        observed: http.error ?? http.value ?? http.status,
        cause: `HTTP oracle failed unexpectedly: ${http.error ?? `HTTP ${http.status ?? "no response"}`}`,
        severity: "high",
        expectedStatus: http.expectStatus,
        observedStatus: http.status,
        label: "oracle",
        class: "harness",
      });
      continue;
    }
    if (!http.ok || http.value === undefined || !http.schema || http.stream) continue;
    for (const finding of specWireFindings(http.schema, http.value, schemas)) {
      mismatches.push({
        step: http.step,
        surface: "http",
        expected: finding.kind === "extra_field" ? "unnamed in spec" : finding.detail,
        observed: http.value,
        cause: formatSpecWireCause(finding),
        severity: classifySeverity({
          httpOk: true,
          clientOk: true,
          cause: formatSpecWireCause(finding),
          expected: finding.detail,
          observed: http.value,
        }),
        expectedStatus: http.status,
        observedStatus: http.status,
        label: "spec",
        class: "spec",
      });
    }
  }
  return {
    ok: mismatches.length === 0,
    oracle: "http",
    observations: observations.map(scrubPublicObservation),
    mismatches: mismatches.map(scrubPublicMismatch),
  };
}

function scrubResponseValue(value: unknown, key?: string): unknown {
  if (key && (/^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(key) || requestCredentialLike(key))) {
    return "[REDACTED]";
  }
  // An arbitrary response string can be a credential even when its field name and
  // syntax carry no signal. Public conformance evidence therefore preserves only
  // its type and surrounding shape. compare() has already used the raw values.
  if (typeof value === "string") return "<string>";
  if (Array.isArray(value)) return value.map((item) => scrubResponseValue(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, scrubResponseValue(item, childKey)]));
  }
  return value;
}

function scrubPublicObservation(observation: Observation): Observation {
  const safe = scrubDiagnosticValue(observation) as Observation;
  return {
    ...safe,
    ...(observation.value !== undefined ? { value: scrubResponseValue(observation.value) } : {}),
    ...(safe.response
      ? { response: { ...safe.response, body: scrubResponseValue(observation.response?.body) } }
      : {}),
    ...(safe.wire
      ? {
          wire: safe.wire.map((trace, index) => ({
            ...trace,
            ...(observation.wire?.[index]?.responseBody !== undefined
              ? { responseBody: scrubResponseValue(observation.wire[index]!.responseBody) }
              : {}),
          })),
        }
      : {}),
  };
}

function scrubPublicMismatch(mismatch: Mismatch): Mismatch {
  const safe = scrubDiagnosticValue(mismatch) as Mismatch;
  if (isRequestCause(mismatch.cause)) return safe;
  return {
    ...safe,
    expected: scrubResponseValue(mismatch.expected),
    observed: scrubResponseValue(mismatch.observed),
  };
}

function scrubDiagnosticValue(value: unknown, key?: string): unknown {
  if (key && (/^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(key) || requestCredentialLike(key))) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    return redactString(value
      .replace(/<credential:[0-9a-f]{64}>/gi, "<credential>")
      .replace(/%3Ccredential(?::|%3A)[0-9a-f]{64}%3E/gi, "%3Ccredential%3E"));
  }
  if (Array.isArray(value)) return value.map((item) => scrubDiagnosticValue(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, scrubDiagnosticValue(item, childKey)]));
  }
  return value;
}

function requestDiff(expected: Observation, observed: Observation, ignore: string[]): string | undefined {
  // SDK diagnostics are public and redacted. The wire recorder is the internal
  // conformance source, but raw values must never enter a mismatch cause. Query
  // values, authorization, and body leaves become pairwise equality tags first.
  const wire = observed.wire?.[0];
  const actual = wire?.url
    ? { method: wire.method, url: wire.url, headers: wire.requestHeaders, body: wire.requestBody }
    : observed.request;
  const [expectedUrl, actualUrl] = safeUrlPair(expected.request?.url, actual?.url);
  const urlCause = meaningfulUrlDiff(expectedUrl, actualUrl);
  if (urlCause) return urlCause;
  const [expectedHeaders, actualHeaders] = safeHeaderPair(expected.request?.headers, actual?.headers);
  const headerCause = meaningfulHeaderDiff(expectedHeaders, actualHeaders);
  if (headerCause) return headerCause;
  const expectedHeaderCause = expectedRequestHeaderDiff(
    expectedHeaders,
    actualHeaders,
    new Set((expected.dispatchHeaders ?? []).map((name) => name.toLowerCase())),
  );
  if (expectedHeaderCause) return expectedHeaderCause;
  const encodingCause = meaningfulBodyEncodingDiff(expected.request?.body, actual?.body);
  if (encodingCause) return encodingCause;
  if (
    expected.request?.body !== undefined &&
    actual?.body !== undefined
  ) {
    const [expectedBody, actualBody] = safeBodyPair(expected.request.body, actual.body, new Set(ignore));
    if (!jsonEqual(expectedBody, actualBody)) {
      return `request body: ${describeCause(expectedBody, actualBody)}`;
    }
  }
  return undefined;
}

function expectedRequestHeaderDiff(
  expected?: Record<string, string>,
  observed?: Record<string, string>,
  deferred = new Set<string>(),
): string | undefined {
  if (!expected || !observed) return undefined;
  const actual = Object.fromEntries(Object.entries(observed).map(([key, value]) => [key.toLowerCase(), value]));
  const ignored = new Set(["accept", "user-agent", "content-length", "host", "connection", "accept-encoding"]);
  for (const [name, value] of Object.entries(expected)) {
    const key = name.toLowerCase();
    if (ignored.has(key) || deferred.has(key) || key === "authorization" || key === "content-type") continue;
    if (!(key in actual)) return `${key}: missing request header`;
    if (actual[key] !== value) return `${key}: request header value differs`;
  }
  return undefined;
}

function equalityTags(left: unknown, right: unknown): [string, string] {
  const leftType = left === null ? "null" : Array.isArray(left) ? "array" : typeof left;
  const rightType = right === null ? "null" : Array.isArray(right) ? "array" : typeof right;
  return Object.is(left, right)
    ? [`<same:${leftType}>`, `<same:${leftType}>`]
    : [`<expected:${leftType}>`, `<observed:${rightType}>`];
}

function safeBodyPair(left: unknown, right: unknown, ignore: ReadonlySet<string>): [unknown, unknown] {
  if (Array.isArray(left) && Array.isArray(right)) {
    const size = Math.max(left.length, right.length);
    const safeLeft: unknown[] = [];
    const safeRight: unknown[] = [];
    for (let index = 0; index < size; index += 1) {
      if (index >= left.length) {
        safeLeft.push("<missing>");
        safeRight.push("<observed:item>");
      } else if (index >= right.length) {
        safeLeft.push("<expected:item>");
        safeRight.push("<missing>");
      } else {
        const [a, b] = safeBodyPair(left[index], right[index], ignore);
        safeLeft.push(a);
        safeRight.push(b);
      }
    }
    return [safeLeft, safeRight];
  }
  if (left && right && typeof left === "object" && typeof right === "object") {
    const a = left as Record<string, unknown>;
    const b = right as Record<string, unknown>;
    const safeLeft: Record<string, unknown> = {};
    const safeRight: Record<string, unknown> = {};
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (ignore.has(key)) {
        safeLeft[key] = "<ignored>";
        safeRight[key] = "<ignored>";
      } else if (!Object.hasOwn(a, key)) {
        safeLeft[key] = "<missing>";
        safeRight[key] = "<observed:value>";
      } else if (!Object.hasOwn(b, key)) {
        safeLeft[key] = "<expected:value>";
        safeRight[key] = "<missing>";
      } else {
        [safeLeft[key], safeRight[key]] = safeBodyPair(a[key], b[key], ignore);
      }
    }
    return [safeLeft, safeRight];
  }
  return equalityTags(left, right);
}

function safeHeaderPair(
  left?: Record<string, string>,
  right?: Record<string, string>,
): [Record<string, string> | undefined, Record<string, string> | undefined] {
  if (!left || !right) return [left, right];
  const a = { ...left };
  const b = { ...right };
  const leftName = Object.keys(a).find((key) => key.toLowerCase() === "authorization");
  const rightName = Object.keys(b).find((key) => key.toLowerCase() === "authorization");
  if (leftName || rightName) {
    const [x, y] = equalityTags(leftName ? a[leftName] : undefined, rightName ? b[rightName] : undefined);
    if (leftName) a[leftName] = x;
    if (rightName) b[rightName] = y;
  }
  return [a, b];
}

function safeUrlPair(left?: string, right?: string): [string | undefined, string | undefined] {
  if (!left || !right) return [left, right];
  try {
    const a = new URL(left);
    const b = new URL(right);
    const keys = [...new Set([...a.searchParams.keys(), ...b.searchParams.keys()])];
    for (const key of keys) {
      const leftValues = a.searchParams.getAll(key).sort();
      const rightValues = b.searchParams.getAll(key).sort();
      a.searchParams.delete(key);
      b.searchParams.delete(key);
      const same = JSON.stringify(leftValues) === JSON.stringify(rightValues);
      for (let index = 0; index < leftValues.length; index += 1) {
        a.searchParams.append(key, same ? `<same:${index}>` : `<expected:${index}>`);
      }
      for (let index = 0; index < rightValues.length; index += 1) {
        b.searchParams.append(key, same ? `<same:${index}>` : `<observed:${index}>`);
      }
    }
    return [a.toString(), b.toString()];
  } catch {
    // meaningfulUrlDiff also treats an unparseable URL as unavailable. Never
    // return the raw string here because its query could contain a credential.
    return [undefined, undefined];
  }
}

function isRequestCause(cause: string): boolean {
  return /^(path|path encoding|query|body encoding|request body|authorization|content-type)/.test(cause);
}

function requestSummary(observation: Observation): Record<string, unknown> {
  const url = observation.request?.url;
  let path = url;
  if (url) {
    try {
      const parsed = new URL(url);
      path = `${parsed.pathname}${parsed.search}`;
    } catch {
      path = url;
    }
  }
  return {
    method: observation.request?.method,
    path,
    status: observation.status,
    ok: observation.ok,
    ...(observation.error ? { error: observation.error } : {}),
  };
}

function requestFromWire(
  wire: WireTrace | undefined,
  planned: RequestTrace,
  recorded?: RequestTrace | { url?: string; method?: string; headers?: Record<string, string>; body?: unknown },
): RequestTrace {
  if (recorded?.url) {
    return {
      method: (recorded.method ?? planned.method).toUpperCase(),
      url: recorded.url,
      headers: recorded.headers ?? planned.headers,
      body: recorded.body,
    };
  }
  if (wire?.url) {
    return {
      method: (wire.method ?? planned.method).toUpperCase(),
      url: wire.url,
      headers: wire.requestHeaders ?? planned.headers,
      body: wire.requestBody,
    };
  }
  return planned;
}

function makeMismatch(expected: Observation, observed: Observation, cause: string): Mismatch {
  const values = isRequestCause(cause)
    ? { expected: requestSummary(expected), observed: requestSummary(observed) }
    : cause.startsWith("pagination:")
      ? { expected: expected.walk?.ids, observed: observed.walk?.ids }
      : { expected: expected.value, observed: observed.value ?? observed.error };
  const safeExpected = redactValue(values.expected);
  const safeObserved = redactValue(values.observed);
  return {
    step: observed.step,
    stepId: observed.stepId,
    operationId: observed.operationId,
    surface: observed.surface,
    expected: safeExpected,
    observed: safeObserved,
    cause: redactString(cause),
    severity: classifySeverity({
      httpOk: expected.ok,
      clientOk: observed.ok,
      cause,
      expected: safeExpected,
      observed: safeObserved,
    }),
    expectedStatus: expected.status,
    observedStatus: observed.status,
    label: observed.label,
    clientId: observed.clientId,
    class: classifyFindingClass(cause, safeObserved),
  };
}

function describeCause(expected: unknown, observed: unknown): string {
  const unwrap = envelopeUnwrapKey(expected, observed);
  if (unwrap && isRecord(expected)) {
    const missing = Object.keys(expected).filter((key) => key !== unwrap);
    return `envelope unwrap: published body equals HTTP.${unwrap}; missing ${missing.join(", ")}`;
  }
  if (isRecord(expected) && isRecord(observed)) {
    const missing = Object.keys(expected).filter((key) => !(key in observed));
    const extra = Object.keys(observed).filter((key) => !(key in expected));
    if (missing.length === 1 && extra.length === 1) {
      return `${missing[0]} renamed to ${extra[0]}`;
    }
    for (const key of new Set([...Object.keys(expected), ...Object.keys(observed)])) {
      if (!jsonEqual(expected[key], observed[key])) {
        const exp = expected[key];
        const obs = observed[key];
        if (!(key in observed)) return `${key}: missing field`;
        if (!(key in expected)) return `${key}: extra field`;
        if (typeof exp === "string" && obs === null) return `${key}: expected string, observed null`;
        return `${key}: expected ${valueKind(exp)}, observed ${valueKind(obs)}`;
      }
    }
  }
  const difference = firstDifferencePath(expected, observed);
  return difference
    ? `variation at ${difference.path}: expected ${valueKind(difference.expected)}, observed ${valueKind(difference.observed)}`
    : `value drift: expected ${valueKind(expected)}, observed ${valueKind(observed)}`;
}

function valueKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function firstDifferencePath(expected: unknown, observed: unknown, path = "$"): { path: string; expected: unknown; observed: unknown } | undefined {
  if (jsonEqual(expected, observed)) return undefined;
  if (Array.isArray(expected) && Array.isArray(observed)) {
    const size = Math.max(expected.length, observed.length);
    for (let index = 0; index < size; index += 1) {
      const found = firstDifferencePath(expected[index], observed[index], `${path}[${index}]`);
      if (found) return found;
    }
  }
  if (isRecord(expected) && isRecord(observed)) {
    for (const key of [...new Set([...Object.keys(expected), ...Object.keys(observed)])].sort()) {
      const found = firstDifferencePath(expected[key], observed[key], `${path}.${key}`);
      if (found) return found;
    }
  }
  return { path, expected, observed };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstErrorLine(text: string): string {
  const lines = text.split("\n").map((item) => item.trim()).filter(Boolean);
  const exception = [...lines].reverse().find((line) => /Error|Exception/.test(line));
  if (exception) return exception;
  const useful = lines.find((item) => !/notopensslwarning|warnings\.warn/i.test(item));
  return useful || text.trim() || "python3 failed";
}

function observedText(observed: unknown): string {
  if (typeof observed === "string") return observed;
  if (observed && typeof observed === "object" && "error" in observed) {
    const error = (observed as { error?: unknown }).error;
    if (typeof error === "string") return error;
  }
  return "";
}

export function classifyFindingClass(cause: string, observed?: unknown): FindingClass {
  const blob = `${cause}\n${observedText(observed)}`;
  if (HARNESS_CLASS_RE.test(cause) || HARNESS_CLASS_RE.test(blob)) return "harness";
  if (/^spec:/.test(cause) || /\bmissing required\b|\bdocumented status missing\b/i.test(cause)) return "spec";
  return "client";
}

function clientDidNotRun(observed: Observation): boolean {
  if (observed.wire && observed.wire.length > 0) return false;
  const error = observed.error ?? "";
  return HARNESS_DID_NOT_RUN_RE.test(error);
}

export function formatReport(report: ConformanceReport): string {
  const lines = [`oracle: ${report.oracle}`, `ok: ${report.ok}`, ""];
  for (const mismatch of report.mismatches) {
    lines.push(`${(mismatch.label ?? mismatch.surface).toUpperCase()}: FAIL`);
    lines.push(`  step: ${mismatch.step}`);
    lines.push(`  severity: ${mismatch.severity}`);
    lines.push(`  cause: ${redactString(mismatch.cause)}`);
    lines.push(`  expected: ${JSON.stringify(redactValue(mismatch.expected))}`);
    lines.push(`  observed: ${JSON.stringify(redactValue(mismatch.observed))}`);
    lines.push("");
  }
  if (report.ok) lines.push("all surfaces agreed with HTTP.");
  return lines.join("\n");
}
