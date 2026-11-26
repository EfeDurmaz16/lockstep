import { isolatedPythonEnv, spawnPython } from "./python-floor.js";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { typescript } from "./typescript-lazy.js";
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
import { isPageable, nsPagerName, validateValue } from "./legacy-emit/shared.js";
import type { SurfaceOperationPlan, SurfacePlan } from "./legacy-emit/plan.js";
import { legacyNames } from "./legacy-emit/adapter.js";
import { dispatchParams } from "./schema.js";
import { nativeCredentials, paramsObject } from "./wirekit/params.js";
import { appendMultipartBody, formBodyPairs, isMultipartUpload } from "./formbody.js";
import { formatSpecWireCause, specWireFindings } from "./spec-wire.js";
import { envelopeUnwrapKey, jsonEqual, meaningfulBodyEncodingDiff, meaningfulHeaderDiff, meaningfulResponseHeaderDiff, meaningfulUrlDiff } from "./normalize.js";
import { classifySeverity, type Severity } from "./severity.js";
import { invoke, routesFromIr, type CallStyle } from "./adapter.js";
import { PYTHON_WIRE_PRELUDE } from "./py-wire.js";
import { canonicalRequestBody, credentialLike, redactHeaders, redactUrl, redactValue as redactWireValue, withFetchTrace, type WireTrace } from "./wire.js";
import type { ForeignWireExchange } from "./go/harness.js";
import { redactString, redactValue } from "./redact.js";
import { compareWalks, itemFingerprints, itemId, walkPagesFrom, type PageWalk } from "./paginate.js";
import { bindingsFor, parseSurfaceManifest, SURFACE_MANIFEST_V2_FILE } from "./surface/manifest.js";
import type { OpBinding } from "./wirekit/protocol.js";
import type { TsBinding } from "./emit/ts/calls.js";
import { compareEvents, parseSseEvents } from "./sse.js";
import { GraphqlError, readGraphqlResponse } from "./graphql.js";
import { confidenceFor, judge, renderCause, worstFirst, type Confidence, type Difference } from "./audit-difference.js";
import type { AuditNormalizer, NormalizationApplication, StepContext } from "./audit-normalize.js";

export type Surface = "http" | "ts" | "py" | "go" | "cli";

export type FindingClass = "client" | "spec" | "harness";

const HARNESS_CLASS_RE =
  /importerror|modulenotfounderror|cannot load|no adapter|empty adapter|did not execute|does not define class|no classes/i;
const HARNESS_DID_NOT_RUN_RE =
  /importerror|modulenotfounderror|typeerror|cannot load|no adapter|did not execute/i;
// A published client that refuses to run because Lockstep handed it no credential never
// reached HTTP, so it is not evidence about the API. Only consulted when the client left
// no wire trace at all, so a real 401 body still reads as a client answer.
const HARNESS_NO_CREDENTIAL_RE =
  /(?:provide|missing|no|without)\s+\W?(?:token|api[ _-]?key|apikey|credential)|(?:token|api[ _-]?key|apikey|credential)\b[^\n]{0,40}(?:is required|are required|must be set|not provided|is missing)/i;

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
  /** Credential per declared security scheme name, for operations whose requirement
   *  ANDs schemes with distinct secrets. `token` remains the single-scheme fallback. */
  credentials?: Record<string, string>;
  headers?: Record<string, string>;
  callStyle?: CallStyle;
  pythonRuntime?: string;
  pythonPath?: string;
  pythonIsolated?: boolean;
  /**
   * A folder the generated Python clients may write their bytecode into (PYTHONPYCACHEPREFIX), so the second
   * and later runs of one kit import it instead of compiling it again. The caller owns the folder and removes it;
   * left out, no bytecode is written. Published clients never write bytecode.
   */
  pythonCacheDir?: string;
  target?: "adapter" | "generated-semantic";
  surfacePlan?: SurfacePlan;
}

function pathInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function pythonImportRoots(sdkPath: string, options: RunOptions): string[] {
  // A package entry (`src/<pkg>/__init__.py`) imports from the directory above it:
  // putting the package directory itself on sys.path would let its modules shadow others.
  if (!options.pythonIsolated) return [basename(sdkPath) === "__init__.py" ? dirname(dirname(sdkPath)) : dirname(sdkPath)];
  if (!options.pythonPath) return [];
  const roots = [options.pythonPath];
  const adapterDir = dirname(sdkPath);
  if (pathInside(options.pythonPath, adapterDir) && resolve(adapterDir) !== resolve(options.pythonPath)) {
    roots.unshift(adapterDir);
  }
  return roots;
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
  /** Fetch followed a redirect; the status belongs to the final URL, not the requested one. */
  redirected?: boolean;
  /**
   * The server answered with this status, but the harness could not read the response
   * (a text 404 page where JSON was expected). `status` stays unset so comparison treats
   * the step as a failed call; judges read this to say "404", not "no response".
   */
  unreadStatus?: number;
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
  /** Set when compare() ran with an audit normalizer: the first real difference, structured. */
  difference?: Difference;
  /** Every real value difference on this step, first one included. */
  differences?: Difference[];
  /** Buyer impact for the difference's kind. */
  impact?: string;
  /** Why this severity, from the severity table. */
  severityReason?: string;
  confidence?: Confidence;
  confidenceReasons?: string[];
}

export interface ConformanceReport {
  ok: boolean;
  oracle: Surface;
  observations: Observation[];
  mismatches: Mismatch[];
  /** Every audit normalization rule application on this run. Absent without a normalizer. */
  normalization?: NormalizationApplication[];
}

export function asRunOptions(baseUrlOrOptions: string | RunOptions): RunOptions {
  return typeof baseUrlOrOptions === "string" ? { baseUrl: baseUrlOrOptions } : baseUrlOrOptions;
}

function shouldWalk(api: ApiIR, op: Operation, step: Step): boolean {
  // isPageable is the generator's own answer to "does this operation get a pager".
  // Expecting a walk the generated surface was never given is the harness marking
  // its own gap as a client mismatch.
  return Boolean(step.walkPages && step.walkPages > 0 && op.method === "get" && isPageable(op, api.schemas));
}

async function walkGeneratedListAll(
  client: Record<string, unknown>,
  op: Operation,
  step: Step,
  surfacePlan: SurfacePlan,
  binding?: TsBinding,
): Promise<PageWalk | undefined> {
  // A native kit's list method is its pager: the PagePromise it returns iterates every item.
  const bound = binding ? boundTsMethod(client, binding) : undefined;
  const planned = surfaceOperation(surfacePlan, op);
  const handle = bound?.owner ?? client[planned.semantic.ts.resource];
  if (!handle || typeof handle !== "object") return undefined;
  const record = handle as Record<string, unknown>;
  const listAll = bound?.fn
    ?? record.paginate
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
    const produced = listAll.call(handle, ...(binding ? boundTsArgs(binding, withoutDispatch(op, step)) : [step.query ?? {}])) as AsyncIterable<unknown> | Promise<unknown[]>;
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

/** A 2xx whose wire trace carried no bytes. */
function wireBodyEmpty(wire: WireTrace | undefined): boolean {
  if (!wire || wire.status === undefined || wire.status < 200 || wire.status > 299) return false;
  // 204 and 205 are null-body statuses. The recorder marks such a reply "unbuffered" when
  // it carries no content-length, but there is no body to buffer.
  if (wire.status === 204 || wire.status === 205) return true;
  const body = wire.responseBody;
  return body === undefined || (typeof body === "object" && body !== null && (body as { bytes?: unknown }).bytes === 0);
}

function surfaceOperation(surfacePlan: SurfacePlan, op: Operation): SurfaceOperationPlan {
  const found = surfacePlan.operations.find((row) =>
    row.operationId === op.id && row.method === op.method.toUpperCase() && row.path === op.path,
  );
  if (!found) throw new Error(`surface plan missing ${op.method.toUpperCase()} ${op.path}`);
  return found;
}

/** A GraphQL step's variables: the body, the args and the query of the scenario, in one object. */
function graphqlVariablesOf(step: Step): Record<string, unknown> {
  return {
    ...(typeof step.body === "object" && step.body !== null ? step.body : {}),
    ...step.args,
    ...Object.fromEntries(Object.entries(step.query ?? {}).filter(([, value]) => value !== undefined)),
  };
}

function generatedTsArgs(op: Operation, step: Step): unknown[] {
  const graphqlVariables = graphqlVariablesOf(step);
  return [
    ...op.pathParams.map((param) => step.args[param.name]),
    ...(op.body ? [op.graphql ? graphqlVariables : step.body] : []),
    ...(op.queryParams.length ? [step.query ?? {}] : []),
    ...(op.headerParams.length ? [step.headers ?? {}] : []),
    ...(op.cookieParams.length ? [step.cookies ?? {}] : []),
  ];
}

/**
 * A native kit's TypeScript bindings, read from the surface-manifest.v2.json beside its sdk.ts: the method path on
 * the client and the argument slots (path values, then one params object). Absent for a kit without the file.
 */
export function generatedTsBindings(sdkPath: string): ReadonlyMap<string, TsBinding> | undefined {
  const file = join(dirname(sdkPath), SURFACE_MANIFEST_V2_FILE);
  if (!existsSync(file)) return undefined;
  const out = new Map<string, TsBinding>();
  for (const [key, binding] of Object.entries(bindingsFor(parseSurfaceManifest(readFileSync(file, "utf8")), "ts"))) {
    if (binding.kind === "ts") out.set(key, binding);
  }
  return out.size ? out : undefined;
}

/** A native kit's Python bindings, keyed like generatedTsBindings; undefined for a kit without the manifest. */
function generatedPyBindings(sdkPath: string): ReadonlyMap<string, Extract<OpBinding, { kind: "python" }>> | undefined {
  // sdk.py sits at the kit root, beside the manifest; a package entry two levels down finds it there too.
  const candidates = [dirname(sdkPath), dirname(dirname(sdkPath)), dirname(dirname(dirname(sdkPath)))];
  const dir = candidates.find((candidate) => existsSync(join(candidate, SURFACE_MANIFEST_V2_FILE)));
  if (!dir) return undefined;
  const out = new Map<string, Extract<OpBinding, { kind: "python" }>>();
  for (const [key, binding] of Object.entries(bindingsFor(parseSurfaceManifest(readFileSync(join(dir, SURFACE_MANIFEST_V2_FILE), "utf8")), "python"))) {
    if (binding.kind === "python") out.set(key, binding);
  }
  return out.size ? out : undefined;
}

/** The binding of `op`: keyed by method and path, or with "#<operationId>" when two operations share them. */
export function tsBindingOf(bindings: ReadonlyMap<string, TsBinding> | undefined, op: Pick<Operation, "method" | "path" | "id">): TsBinding | undefined {
  const key = `${op.method.toUpperCase()} ${op.path}`;
  return bindings?.get(`${key}#${op.id}`) ?? bindings?.get(key);
}

function boundTsMethod(client: Record<string, unknown>, binding: TsBinding): { owner: Record<string, unknown>; fn: (...args: unknown[]) => unknown } | undefined {
  let owner: unknown = client;
  for (const part of binding.path.slice(0, -1)) {
    owner = owner && typeof owner === "object" ? (owner as Record<string, unknown>)[part] : undefined;
  }
  if (!owner || typeof owner !== "object") return undefined;
  const fn = (owner as Record<string, unknown>)[binding.path[binding.path.length - 1]!];
  return typeof fn === "function" ? { owner: owner as Record<string, unknown>, fn: fn as (...args: unknown[]) => unknown } : undefined;
}

/** The step's values in the binding's slots; a params slot is one object of query, header, cookie and body fields. */
type BoundValues = Pick<Step, "args" | "body" | "query" | "headers" | "cookies">;

/** The runtime's JSON null body (runtime/ts JSON_NULL is Symbol.for of this key, so any copy of the runtime agrees). */
const TS_JSON_NULL = Symbol.for("lockstep.json-null");

/**
 * A body passed field by field cannot say "{}" or "null" through its fields: a step whose body is exactly `{}` or `null`
 * sends it through the runtime's whole-body option (RequestOptions.body), so an omitted body stays omitted.
 */
function wholeBodyOption(binding: TsBinding, step: BoundValues): { body: Record<string, never> | typeof TS_JSON_NULL } | undefined {
  const fields = binding.args.some((slot) => slot.slot === "params" && slot.body?.mode === "fields");
  if (!fields || !("body" in step)) return undefined;
  if (step.body === null) return { body: TS_JSON_NULL };
  const empty = typeof step.body === "object" && !Array.isArray(step.body) && Object.keys(step.body as object).length === 0;
  return empty ? { body: {} } : undefined;
}

function boundTsArgs(binding: TsBinding, step: BoundValues): unknown[] {
  const args = boundTsSlots(binding, step);
  const option = wholeBodyOption(binding, step);
  return option ? [...args, option] : args;
}

function boundTsSlots(binding: TsBinding, step: BoundValues): unknown[] {
  return binding.args.map((slot) => {
    switch (slot.slot) {
      case "path":
        return step.args[slot.name];
      case "body":
        return step.body;
      case "query":
        return step.query ?? {};
      case "headers":
        return step.headers ?? {};
      case "cookies":
        return step.cookies ?? {};
      case "params":
        // The one params rule (src/wirekit/params.ts), the kernel TS host's and the generated code's: two locations
        // that land on one name are refused, never overwritten.
        return paramsObject(slot, { query: step.query, headers: step.headers, cookies: step.cookies, body: step.body });
    }
  });
}

/**
 * The step without its dispatch constants (a one-value required query or header the scenario fills in for the HTTP
 * side): a native method sends them from its descriptor and takes no input for them, so a binding that put them in
 * the params object would send them as body fields.
 */
function withoutDispatch<T extends BoundValues>(op: Operation, step: T): T {
  const dispatch = dispatchParams(op);
  const drop = (values: Record<string, unknown> | undefined, constants: Record<string, string>): Record<string, unknown> | undefined => {
    if (!values) return values;
    const names = new Set(Object.keys(constants).map((name) => name.toLowerCase()));
    return Object.fromEntries(Object.entries(values).filter(([name]) => !names.has(name.toLowerCase())));
  };
  if (!Object.keys(dispatch.query).length && !Object.keys(dispatch.headers).length) return step;
  return { ...step, query: drop(step.query, dispatch.query), headers: drop(step.headers, dispatch.headers) as Step["headers"] };
}

/** Call a native kit's method through its binding with these values; a list answers with its first page's body. */
export async function callTsBinding(client: Record<string, unknown>, binding: TsBinding, values: BoundValues): Promise<unknown> {
  const bound = boundTsMethod(client, binding);
  if (!bound) throw new Error(`generated SDK missing ${binding.path.join(".")}`);
  return pageBody(await bound.fn.call(bound.owner, ...boundTsArgs(binding, values)));
}

/** The same call as JavaScript source on a variable named `client`, for code that runs the SDK elsewhere (mcp.ts execute). */
export function tsBindingSource(binding: TsBinding, values: BoundValues): string {
  const option = wholeBodyOption(binding, values);
  const slots = boundTsSlots(binding, values).map((value) => (value === undefined ? "undefined" : JSON.stringify(value)));
  const args = option ? [...slots, option.body === TS_JSON_NULL ? `{ body: Symbol.for("lockstep.json-null") }` : "{ body: {} }"] : slots;
  const member = binding.path.map((part) => `[${JSON.stringify(part)}]`).join("");
  return `client${member}(${args.join(", ")}).then((value) => (value && typeof value.getNextPage === "function" && Array.isArray(value.items) ? value.body : value))`;
}

/** A native list returns its first Page; the step compares that page's body. Any other result is the value. */
function pageBody(returned: unknown): unknown {
  if (returned === null || typeof returned !== "object") return returned;
  const page = returned as { body?: unknown; items?: unknown; getNextPage?: unknown };
  return typeof page.getNextPage === "function" && Array.isArray(page.items) && "body" in page ? page.body : returned;
}

/**
 * A scenario writes a multipart file field as text, the bytes it holds. A native SDK types such a field as a
 * file and refuses text, so the harness hands it the same bytes as a File: the wire carries the field's bytes
 * under its name either way.
 */
function withFileParts(api: ApiIR, op: Operation, body: unknown): unknown {
  if (!op.body || typeof body !== "object" || body === null || Array.isArray(body)) return body;
  let schema: Schema | undefined = op.body;
  for (let hops = 0; schema?.kind === "ref" && hops < 8; hops += 1) schema = api.schemas[schema.name];
  if (schema?.kind !== "object") return body;
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const [name, property] of Object.entries(schema.properties)) {
    let field: Schema | undefined = property;
    for (let hops = 0; field?.kind === "ref" && hops < 8; hops += 1) field = api.schemas[field.name];
    const value = out[name];
    if (field?.kind === "string" && field.format === "binary" && (typeof value === "string" || value instanceof Uint8Array)) {
      out[name] = new File([typeof value === "string" ? value : new Uint8Array(value)], name);
    } else if (isMultipartUpload(value)) {
      // A scenario upload keeps its own filename and content type, the way the HTTP oracle sends it.
      out[name] = new File([value.data as never], value.filename, { type: value.contentType ?? "application/octet-stream" });
    }
  }
  return out;
}

async function invokeGeneratedTs(
  client: Record<string, unknown>,
  planned: SurfaceOperationPlan,
  op: Operation,
  step: Step,
  binding?: TsBinding,
  api?: ApiIR,
): Promise<unknown> {
  if (binding) {
    // A GraphQL operation's variables are its body fields; a scenario writes them as args and query too.
    if (op.graphql) return callTsBinding(client, binding, { ...step, args: {}, query: {}, body: graphqlVariablesOf(step) });
    const values = withoutDispatch(op, step);
    return callTsBinding(client, binding, op.bodyEncoding === "multipart" && api ? { ...values, body: withFileParts(api, op, values.body) } : values);
  }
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

/** The scheme a kit sends when its spec declares none (design-pr3 decision 3): the credential as a bearer, when it is set. */
const FALLBACK_BEARER: AuthScheme = { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" };

function declaresScheme(api: ApiIR): boolean {
  return Object.values(api.authSchemes ?? {}).some((scheme) => scheme.kind !== "none") || (api.authScheme?.kind ?? api.auth) !== "none";
}

function authSchemesForOperation(api: ApiIR, op: Operation): Array<{ name?: string; scheme: AuthScheme }> {
  // Every generated surface of a spec with no scheme sends a configured credential as a bearer
  // (src/legacy-emit/adapter.ts adapterAuthView), so the HTTP baseline does too.
  if (!declaresScheme(api)) return [{ scheme: FALLBACK_BEARER }];
  const requirements = op.authRequirements ?? api.authRequirements;
  if (requirements !== undefined) {
    // The generated SDK authenticates an optional-auth operation when a credential is
    // configured, so the HTTP baseline sends the first authenticated alternative too.
    const alternative = requirements.find((candidate) => candidate.schemes.length);
    if (!alternative) return [];
    return alternative.schemes.flatMap((required) => {
      const scheme = api.authSchemes?.[required.name];
      return scheme ? [{ name: required.name, scheme }] : [];
    });
  }
  const legacy = api.authScheme ?? { kind: api.auth };
  return legacy.kind === "none" ? [] : [{ scheme: legacy }];
}

/** Named credentials shaped for the generated client's auth map. String secrets become
 *  typed credentials by their declared scheme kind, mirroring the token compatibility rules. */
function namedAuthConfig(api: ApiIR, options: RunOptions): Record<string, unknown> | undefined {
  const entries = Object.entries(options.credentials ?? {}).flatMap(([name, value]): Array<[string, unknown]> => {
    const scheme = api.authSchemes?.[name];
    if (!scheme || scheme.kind === "none") return [];
    if (scheme.kind === "basic") {
      const cut = value.indexOf(":");
      return [[name, { kind: "basic", username: cut < 0 ? value : value.slice(0, cut), password: cut < 0 ? "" : value.slice(cut + 1) }]];
    }
    if (scheme.kind === "apiKey") return [[name, { kind: "apiKey", value }]];
    return [[name, { kind: "bearer", token: value }]];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/**
 * The native TypeScript client's credential options, through the one credential rule (src/wirekit/params.ts):
 * the token as the API key, a named scheme's own credential by scheme id, and a basic scheme's user:pass, which
 * the reference token stands for when the caller gave the scheme no credential of its own, as the HTTP side
 * (authHeaders) builds its Basic header from it.
 */
function nativeTsCredentials(api: ApiIR, options: RunOptions): Record<string, unknown> {
  const schemes: Record<string, string> = {};
  let basic: { username: string; password: string } | undefined;
  const split = (value: string): { username: string; password: string } => {
    const cut = value.indexOf(":");
    return { username: cut < 0 ? value : value.slice(0, cut), password: cut < 0 ? "" : value.slice(cut + 1) };
  };
  for (const [name, scheme] of Object.entries(api.authSchemes ?? {})) {
    if (scheme.kind === "basic" && options.token && !options.credentials?.[name]) basic = split(options.token);
  }
  for (const [name, value] of Object.entries(options.credentials ?? {})) {
    const scheme = api.authSchemes?.[name];
    if (!scheme || scheme.kind === "none") continue;
    if (scheme.kind === "basic") basic = split(value);
    else schemes[name] = value;
  }
  return { ...nativeCredentials({ token: options.token, schemes, basic, headers: options.headers }) };
}

/**
 * A native client refuses construction when its kit needs a credential and none resolves (MissingCredentialError).
 * The IR can declare no scheme where the kit does (a GraphQL schema's bearer default); then the reference token is
 * handed over as apiKey, so the kit is checked rather than the run crashing.
 */
export function constructTs<T>(make: (extra: Record<string, unknown>) => T, options: RunOptions): T {
  try {
    return make({});
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "MissingCredentialError" || !options.token) throw error;
    return make({ apiKey: options.token });
  }
}

function authHeaders(api: ApiIR, op: Operation, options: RunOptions, hasBody: boolean, url: URL, bodyEncoding?: string): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": "lockstep/0.1",
  };
  for (const { name, scheme: auth } of authSchemesForOperation(api, op)) {
    // An AND requirement may carry distinct secrets per scheme; the single token
    // stays the fallback so one-credential APIs keep their one knob.
    const token = (name ? options.credentials?.[name] : undefined) ?? options.token;
    if (!token) continue;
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
  // A caller header outranks the token here because it outranks it in the generated
  // client too. Two precedence rules would compare two differently configured requests.
  for (const [key, value] of Object.entries(options.headers ?? {})) headers[key.toLowerCase()] = value;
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
    // A declared binary multipart field goes out as a file part, as the generated SDKs send it.
    const wireBody = op.graphql ? { query: op.graphql.document, variables: gqlVariables } : op.bodyEncoding === "multipart" ? withFileParts(api, op, step.body) : step.body;
    const headers = authHeaders(api, op, options, wireBody !== undefined, url, op.bodyEncoding);
    for (const [key, value] of Object.entries(step.headers ?? {})) headers[key.toLowerCase()] = value;
    if (op.cookieParams.length) {
      const cookies = Object.entries(step.cookies ?? {})
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
      // Append: a cookie-borne API key already lives in headers.cookie.
      if (cookies.length) headers.cookie = [headers.cookie, ...cookies].filter(Boolean).join("; ");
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
    }, requestSecrets(options), op.path);
    let answered: { status: number; redirected: boolean } | undefined;
    try {
      const response = await fetch(wireRequest);
      answered = { status: response.status, redirected: response.redirected };
      const text = await response.text();
      // GraphQL query and mutation responses are envelopes even when a server
      // mislabels their content type. Treating that header as SSE would bypass
      // the errors verdict and turn a 200 failure into success.
      const sse = !op.graphql && (op.stream || (response.headers.get("content-type") ?? "").includes("text/event-stream"));
      let responseBody: unknown;
      const mediaType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (sse) responseBody = parseSseEvents(text);
      else if (!text) responseBody = {};
      // A body the server labels as text (text/plain, text/csv) is that text, as a typed client returns it. A GraphQL
      // answer is an envelope whatever its label, so it is always read as JSON (the errors verdict needs it).
      else if (!op.graphql && mediaType.startsWith("text/")) responseBody = text;
      else {
        try {
          responseBody = JSON.parse(text);
        } catch (error) {
          // Auth-class consistency needs a real 401/403 to remain a refusal even
          // when the server answers with plain text or malformed JSON. Any other
          // status keeps the decode failure: a 2xx that claims JSON and does not
          // parse must not become a successful oracle value the generated
          // clients cannot produce.
          if (response.status !== 401 && response.status !== 403) throw error;
          responseBody = text;
        }
      }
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
        response.ok && shouldWalk(api, op, step)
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
        ...(response.redirected ? { redirected: true } : {}),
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
        ...(answered ? { unreadStatus: answered.status, ...(answered.redirected ? { redirected: true } : {}) } : {}),
        request,
        expectFailure: step.expectFailure,
      });
    }
  }
  return out;
}

/**
 * The last TypeScript SDK transpiled, by path and source text. check runs one kit's sdk.ts once per scenario and
 * once per swept operation; Stripe's is 5 MB and takes about 0.4 s to transpile. A changed source transpiles again.
 */
let lastTranspiled: { path: string; source: string; js: string } | undefined;

function transpiledSdk(sdkPath: string, source: string): string {
  if (lastTranspiled?.path === sdkPath && lastTranspiled.source === source) return lastTranspiled.js;
  const js = typescript().transpileModule(source, {
    compilerOptions: {
      module: typescript().ModuleKind.ESNext,
      target: typescript().ScriptTarget.ES2022,
    },
    fileName: sdkPath,
  }).outputText;
  lastTranspiled = { path: sdkPath, source, js };
  return js;
}

/**
 * The last TypeScript SDK imported, by path and source text. A module cannot be unloaded, so importing a fresh
 * copy for every scenario and every swept operation kept every copy: on Stripe that was about 600 copies of a
 * 4 MB module, 750 MB by the end of a check. An SDK already compiled to JavaScript was always one module per
 * path (Node caches the import), so one module per unchanged source is what a published client already got.
 * A changed source is imported again.
 */
let lastLoaded: { path: string; source: string; module: Promise<Record<string, unknown>> } | undefined;

/** How many SDK modules runTs has imported from TypeScript source. Tests read it; nothing else does. */
export let sdkModuleLoads = 0;

function sdkModule(sdkPath: string): Promise<Record<string, unknown>> {
  if (!sdkPath.endsWith(".ts")) return import(pathToFileURL(sdkPath).href) as Promise<Record<string, unknown>>;
  const source = typescript().sys.readFile(sdkPath);
  if (!source) throw new Error(`cannot read ${sdkPath}`);
  if (lastLoaded?.path === sdkPath && lastLoaded.source === source) return lastLoaded.module;
  const js = transpiledSdk(sdkPath, source);
  const out = join(dirname(sdkPath), `.lockstep-sdk-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, js);
  sdkModuleLoads += 1;
  const module = (import(pathToFileURL(out).href) as Promise<Record<string, unknown>>).finally(() => {
    try {
      unlinkSync(out);
    } catch {
      /* already gone */
    }
  });
  lastLoaded = { path: sdkPath, source, module };
  // A module that failed to load is not kept: the next call reads the file and tries again.
  module.catch(() => {
    if (lastLoaded?.module === module) lastLoaded = undefined;
  });
  return module;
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
  }, requestSecrets(options), op.path);
}

/**
 * A wire exchange recorded by another process (the Go check harness), redacted
 * and canonicalized with this process's comparison key, so its credential tags
 * and body pairs compare with the oracle's the way an in-process trace does.
 */
export async function foreignWireTrace(exchange: ForeignWireExchange, options: RunOptions, pathTemplate?: string): Promise<WireTrace> {
  const secrets = requestSecrets(options);
  const headers = Object.fromEntries(Object.entries(exchange.requestHeaders).map(([key, value]) => [key.toLowerCase(), value]));
  let requestBody: unknown;
  const raw = exchange.requestBody ? Buffer.from(exchange.requestBody, "base64") : undefined;
  if (raw?.length) {
    try {
      const contentType = headers["content-type"];
      const parsed = await canonicalRequestBody(new Request("http://lockstep.invalid/", {
        method: "POST",
        headers: contentType ? { "content-type": contentType } : {},
        body: raw,
      }));
      requestBody = redactWireValue(parsed, secrets, WIRE_COMPARISON_KEY);
    } catch {
      requestBody = undefined;
    }
  }
  const responseRaw = exchange.responseBody ? Buffer.from(exchange.responseBody, "base64").toString("utf8") : "";
  const responseType = Object.entries(exchange.responseHeaders).find(([key]) => key.toLowerCase() === "content-type")?.[1] ?? "";
  let responseBody: unknown;
  if (responseRaw && /json/i.test(responseType)) {
    try {
      responseBody = redactWireValue(JSON.parse(responseRaw), secrets, WIRE_COMPARISON_KEY);
    } catch {
      responseBody = undefined;
    }
  }
  return {
    method: exchange.method.toUpperCase(),
    url: redactUrl(exchange.url, secrets, WIRE_COMPARISON_KEY, pathTemplate),
    requestHeaders: redactHeaders(headers, secrets, WIRE_COMPARISON_KEY),
    requestBody,
    ...(exchange.status !== undefined ? { status: exchange.status } : {}),
    responseHeaders: redactHeaders(Object.fromEntries(Object.entries(exchange.responseHeaders).map(([key, value]) => [key.toLowerCase(), value])), secrets, WIRE_COMPARISON_KEY),
    ...(responseBody !== undefined ? { responseBody } : {}),
    ms: exchange.ms,
    ...(exchange.error ? { error: redactString(secrets.reduce((text, secret) => text.split(secret).join("<credential>"), exchange.error)) } : {}),
  };
}

/** Every secret the run may put on the wire: the compatibility token plus named credentials. */
function requestSecrets(options: RunOptions): string[] {
  return [options.token, ...Object.values(options.credentials ?? {})].filter((value): value is string => Boolean(value));
}

function redactRequestTrace(request: RequestTrace, token?: string | string[], pathTemplate?: string): RequestTrace {
  // One redactor for the recorded wire and for the request trace. A second copy is a
  // second answer to "is this a credential", and the weaker copy is the one that leaks.
  const secrets = Array.isArray(token) ? token : token ? [token] : [];
  return {
    ...request,
    url: redactUrl(request.url, secrets, WIRE_COMPARISON_KEY, pathTemplate),
    headers: redactHeaders(request.headers, secrets, WIRE_COMPARISON_KEY),
    query: redactWireValue(request.query, secrets, WIRE_COMPARISON_KEY) as Record<string, string> | undefined,
    body: redactWireValue(request.body, secrets, WIRE_COMPARISON_KEY),
  };
}

// lockstep adapt drafts a class named after the API; lockstep.yaml may still say CustomerClient.
// When the configured name is absent, a single exported class is unambiguous. Anything else is an error.
function resolveClientClass(
  mod: Record<string, unknown>,
  className: string,
  sdkPath: string,
): new (options: { baseUrl: string; token?: string; auth?: Record<string, unknown>; headers?: Record<string, string> }) => Record<string, unknown> {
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
  const mod = await sdkModule(sdkPath);
  const Client = resolveClientClass(mod as Record<string, unknown>, className, sdkPath);
  // token, auth and headers are the published and earlier generated clients' options; apiKey, credentials and
  // defaultHeaders are the native runtime's (runtime/ts ClientOptions). Each client reads its own.
  let client: InstanceType<typeof Client>;
  try {
    client = constructTs((extra) => new Client({
      baseUrl: options.baseUrl,
      token: options.token,
      auth: namedAuthConfig(api, options),
      headers: options.headers,
      ...nativeTsCredentials(api, options),
      ...extra,
    }), options);
  } catch (error) {
    // A native client refuses to build when its API needs a credential and the run holds none
    // (MissingCredentialError): that is the SDK's answer to every step, as a Python client that refuses to build
    // fails every step of its run, not a crash of the whole check.
    if (!(error instanceof Error) || error.name !== "MissingCredentialError") throw error;
    return steps.map((step) => ({
      surface: "ts" as const,
      step: step.name,
      stepId: step.id,
      operationId: step.operationId,
      ok: false,
      error: error.message,
      request: plannedRequest(api, step, options),
      expectStatus: step.expectStatus,
    }));
  }
  const surfacePlan = options.surfacePlan ?? legacyNames(api).surface;
  // A Lockstep kit records how each method is called beside its sdk.ts; a published client has no such file.
  const bindings = generatedTsBindings(sdkPath);
  const out: Observation[] = [];
  for (const step of steps) {
    const op = operationForRef(api, step.operationId);
    const request = plannedRequest(api, step, options);
    try {
      const route = routeFor(api, op);
      // validateValue runs inside the traced region: a throw there is about a call that
      // really went out, and outside it the wire trace would be lost with the error.
      const { value: returnedValue, traces } = await withFetchTrace(async () => {
        const binding = tsBindingOf(bindings, op);
        const returned = options.target === "generated-semantic" || binding
          ? await invokeGeneratedTs(client, surfaceOperation(surfacePlan, op), op, step, binding, api)
          : route
          ? await invoke(client, route, { args: step.args, body: step.body, query: step.query, headers: step.headers, cookies: step.cookies }, options.callStyle ?? "lockstep")
          : await (client as Record<string, (...callArgs: unknown[]) => unknown>)[surfaceOperation(surfacePlan, op).raw.ts]!(
              ...[
                ...op.pathParams.map((p) => step.args[p.name]),
                ...(op.body ? [step.body] : []),
                ...(op.queryParams.length ? [step.query ?? {}] : []),
              ],
            );
        // undefined is the TypeScript SDK's "no body". It is compared below, against the wire.
        if (!op.stream && returned !== undefined) validateValue(op.success, returned, step.name);
        // A native stream method resolves to a Stream: the step records its events, the way the HTTP side does.
        if (op.stream && returned !== null && typeof returned === "object" && Symbol.asyncIterator in returned) {
          const events: unknown[] = [];
          for await (const event of returned as AsyncIterable<unknown>) events.push(event);
          return events;
        }
        return returned;
      }, { secrets: requestSecrets(options), comparisonKey: WIRE_COMPARISON_KEY, pathTemplate: op.path });
      const recorded = client.lastRequest as RequestTrace | undefined;
      const wire = traces[0];
      // The HTTP oracle and the Python SDK read an empty body as {}. The TypeScript SDK
      // resolves it to undefined. Only an empty wire body maps to {}: an undefined over a
      // real body stays undefined and fails the comparison.
      const value = returnedValue === undefined && wireBodyEmpty(traces[traces.length - 1]) ? {} : returnedValue;
      let walk: PageWalk | undefined;
      let walkError: string | undefined;
      if (shouldWalk(api, op, step)) {
        try {
          walk = await walkGeneratedListAll(client as unknown as Record<string, unknown>, op, step, surfacePlan, tsBindingOf(bindings, op));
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

/** A native Lockstep Python package (design-pr6) vendors its runtime beside the entry: it is called by its keywords. */
function nativePythonKit(sdkPath: string): boolean {
  if (existsSync(join(dirname(sdkPath), "_runtime", "__init__.py"))) return true;
  // The sdk.py re-export at the kit root (D4) imports the package under src/.
  const src = join(dirname(sdkPath), "src");
  return basename(sdkPath) === "sdk.py" && existsSync(src)
    && readdirSync(src, { withFileTypes: true }).some((entry) => entry.isDirectory() && existsSync(join(src, entry.name, "_runtime", "__init__.py")));
}

export async function runPython(
  sdkPath: string,
  className: string,
  api: ApiIR,
  steps: Step[],
  baseUrlOrOptions: string | RunOptions,
): Promise<Observation[]> {
  const options = asRunOptions(baseUrlOrOptions);
  const importRoots = pythonImportRoots(sdkPath, options);
  const operations = operationsOf(api);
  const routeMap = Object.fromEntries(
    routesFromIr(api).flatMap((route, index) => {
      const op = operations[index]!;
      // A stream route's call is drained into its events, the way the HTTP side records them.
      const routed = op.stream ? { ...route, stream: true } : route;
      const entries: Array<[string, typeof routed]> = [
        [operationRef(api, op), routed],
        [operationRouteRef(op), routed],
        [op.id, routed],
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
  // A native kit records each method's Python binding (surface-manifest.v2.json): the harness calls by it, as
  // runTs calls by the TypeScript binding, so a body field renamed off an option keyword is passed by its name.
  const pyBindings = generatedPyBindings(sdkPath);
  const pyBindingMap = pyBindings ? Object.fromEntries(operations.flatMap((op) => {
    const key = `${op.method.toUpperCase()} ${op.path}`;
    const binding = pyBindings.get(`${key}#${op.id}`) ?? pyBindings.get(key);
    return binding ? [operationRef(api, op), operationRouteRef(op), op.id].map((ref) => [ref, binding] as const) : [];
  })) : {};
  const script = `
import asyncio, importlib.util, inspect, json, os, sys
${[...importRoots].reverse().map((root) => `sys.path.insert(0, ${JSON.stringify(root)})`).join("\n")}
${PYTHON_WIRE_PRELUDE}
_spec = importlib.util.spec_from_file_location("lockstep_published_client", ${JSON.stringify(sdkPath)}${basename(sdkPath) === "__init__.py" ? `, submodule_search_locations=[${JSON.stringify(dirname(sdkPath))}]` : ""})
if _spec is None or _spec.loader is None:
    raise ImportError(${JSON.stringify(`cannot load ${sdkPath}`)})
_mod = importlib.util.module_from_spec(_spec)
sys.modules["lockstep_published_client"] = _mod
_spec.loader.exec_module(_mod)
Client = getattr(_mod, ${JSON.stringify(className)}, None)
if Client is None:
    if ${JSON.stringify(className)}.startswith("Async"):
        raise AttributeError("adapter does not define class ${className}")
    # A package defines its classes in submodules and re-exports them from __init__.
    _cands = [v for k, v in vars(_mod).items() if isinstance(v, type) and (getattr(v, "__module__", "") == _mod.__name__ or getattr(v, "__module__", "").startswith(_mod.__name__ + ".")) and not hasattr(v, "__required_keys__")]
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
# No token means None, never "". A published client that formats every non-None token
# into a header sends "Bearer " and dies inside its transport, and that reads as an SDK defect.
token = os.environ.get("LOCKSTEP_CLIENT_TOKEN") or None
client_params = inspect.signature(Client).parameters
client_kwargs = {}
if "headers" in client_params:
    client_kwargs["headers"] = client_headers
elif "default_headers" in client_params:
    client_kwargs["default_headers"] = client_headers
if "max_retries" in client_params:
    client_kwargs["max_retries"] = 0
# A native client with a basic scheme takes the reference token as its user name, the way the HTTP side builds Basic.
if token and "username" in client_params and "password" in client_params:
    client_kwargs["username"] = token
    client_kwargs["password"] = ""
# A native Lockstep client takes keywords only (base_url=, api_key=); earlier and published clients take them in order.
if "base_url" in client_params and client_params["base_url"].kind == inspect.Parameter.KEYWORD_ONLY:
    try:
        client = Client(base_url=${JSON.stringify(options.baseUrl)}, api_key=token, **client_kwargs)
    except Exception as error:
        # The IR can declare no scheme where the kit does (a GraphQL schema's bearer default): the kit refuses to
        # build without a credential, so it gets the reference token and is checked rather than the run crashing.
        reference = os.environ.get("LOCKSTEP_REFERENCE_TOKEN") or None
        if type(error).__name__ != "MissingCredentialError" or reference is None:
            raise
        client = Client(base_url=${JSON.stringify(options.baseUrl)}, api_key=reference, **client_kwargs)
else:
    client = Client(${JSON.stringify(options.baseUrl)}, token, **client_kwargs)
routes = json.loads(${JSON.stringify(JSON.stringify(routeMap))})
paths = json.loads(${JSON.stringify(JSON.stringify(pathMap))})
pybind = json.loads(${JSON.stringify(JSON.stringify(pyBindingMap))})
style = ${JSON.stringify(options.callStyle ?? "lockstep")}
target = ${JSON.stringify(options.target ?? (nativePythonKit(sdkPath) ? "generated-semantic" : "adapter"))}
out = []

def bound_call(binding, route, step):
    return first_page_value(bound_invoke(binding, route, step))

def bound_invoke(binding, route, step):
    owner = client
    for part in binding["path"][:-1]:
        owner = getattr(owner, part, None)
        if owner is None:
            raise AttributeError("generated SDK missing " + ".".join(binding["path"]))
    fn = getattr(owner, binding["path"][-1], None)
    if not callable(fn):
        raise AttributeError("generated SDK missing " + ".".join(binding["path"]))
    plan = binding["kwargs"]
    args = step.get("args") or {}
    positional = [args[field["wire"]] for field in plan["path"]]
    kwargs = {}
    body = step.get("body")
    if route.get("graphql"):
        body = dict(body) if isinstance(body, dict) else {}
        body.update(args)
        body.update({k: v for k, v in (step.get("query") or {}).items() if v is not None})
    body_plan = plan.get("body")
    if body_plan and body_plan.get("mode") == "fields" and "body" in step and not route.get("graphql") and (body is None or body == {}):
        # A body passed field by field cannot say {} or null through its fields: the runtime's whole-body option does,
        # so an omitted body stays omitted.
        kwargs["body"] = getattr(_mod, "JSON_NULL") if body is None else {}
    elif body_plan and body_plan.get("mode") == "fields":
        body_obj = body if isinstance(body, dict) else {}
        declared = set()
        for field in body_plan["fields"]:
            declared.add(field["wire"])
            if field["wire"] in body_obj:
                kwargs[field["name"]] = body_obj[field["wire"]]
        # Members the schema does not declare (additionalProperties) go through the native extra_body option.
        extra = {key: value for key, value in body_obj.items() if key not in declared}
        if extra:
            kwargs["extra_body"] = extra
    elif body_plan and body_plan.get("mode") == "value" and "body" in step:
        kwargs[body_plan["name"]] = body
    lowered_headers = {str(key).lower(): value for key, value in (step.get("headers") or {}).items()}
    for group, values in ((plan["query"], step.get("query") or {}), (plan["cookies"], step.get("cookies") or {})):
        for field in group:
            if field["wire"] in values and values[field["wire"]] is not None:
                kwargs[field["name"]] = values[field["wire"]]
    for field in plan["headers"]:
        if field["wire"].lower() in lowered_headers:
            kwargs[field["name"]] = lowered_headers[field["wire"].lower()]
    for key, value in (step.get("headers") or {}).items():
        if key.lower() == ${JSON.stringify(IDEMPOTENCY_HEADER.toLowerCase())}:
            kwargs["idempotency_key"] = value
    return fn(*positional, **kwargs)

def generated_semantic(route, step):
    binding = pybind.get(step["operationId"])
    if binding is not None:
        return bound_call(binding, route, step)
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
        (inputs["cookies"], step.get("cookies") or {}),
    ):
        for field in group:
            if field["wire"] in values:
                kwargs[field["name"]] = values[field["wire"]]
    # Header names are case-insensitive on the wire, so a scenario spelling
    # differs harmlessly on the HTTP and TS paths; match the plan the same way.
    lowered_headers = {str(key).lower(): value for key, value in (step.get("headers") or {}).items()}
    for field in inputs["headers"]:
        if field["wire"].lower() in lowered_headers:
            kwargs[field["name"]] = lowered_headers[field["wire"].lower()]
    for key, value in (step.get("headers") or {}).items():
        if key.lower() == ${JSON.stringify(IDEMPOTENCY_HEADER.toLowerCase())}:
            kwargs["idempotency_key"] = value
    return fn(*positional, **kwargs)

async def _awaited(value):
    return await value

async def _drain_async(value):
    stream = await value if inspect.isawaitable(value) else value
    events = []
    try:
        async for event in stream:
            events.append(event)
    finally:
        closer = getattr(stream, "close", None)
        if callable(closer):
            closed = closer()
            if inspect.isawaitable(closed):
                await closed
    return events

def stream_events(value):
    # A native stream method returns a Stream (sync) or a coroutine of an AsyncStream: the step records its events.
    if inspect.iscoroutine(value) or hasattr(value, "__aiter__"):
        return asyncio.run(_drain_async(value))
    if value is None or isinstance(value, (dict, list, str, bytes)) or not hasattr(value, "__iter__"):
        return value
    if hasattr(value, "__enter__"):
        with value as stream:
            return list(stream)
    return list(value)

def first_page_value(value):
    # A native list returns a lazy paginator: the step compares its first page's body, what the API sent.
    first = getattr(value, "first_page", None)
    if callable(first):
        page = first()
        if inspect.isawaitable(page):
            page = asyncio.run(_awaited(page))
        return getattr(page, "body", page)
    if hasattr(value, "__aiter__") and inspect.isawaitable(value) and not inspect.iscoroutine(value):
        page = asyncio.run(_awaited(value))
        return getattr(page, "body", page)
    if hasattr(value, "iter_pages") and hasattr(value, "body"):
        return value.body
    return value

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
        binding = pybind.get(step["operationId"])
        if binding is not None:
            # A native list method is its own pager: it returns a lazy paginator over every item.
            return lambda **_query: bound_invoke(binding, route, step)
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
        pager_params = inspect.signature(pager).parameters
        if not pager_params:
            produced = pager()
        elif target == "generated-semantic" and "query" not in pager_params:
            # A native pager takes each query field as its own keyword.
            query = step.get("query") or {}
            fields = ((step.get("semantic") or {}).get("py") or {}).get("inputs", {}).get("query", [])
            produced = pager(**{field["name"]: query[field["wire"]] for field in fields if field["wire"] in query})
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
            if step.get("cookies"):
                payload.update({k: v for k, v in step["cookies"].items() if v is not None})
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
        if route.get("stream"):
            value = stream_events(value)
        elif inspect.iscoroutine(value):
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
      ? { ...isolatedPythonEnv({ pythonPath: options.pythonPath, token: options.token }), LOCKSTEP_WIRE_KEY: WIRE_COMPARISON_KEY }
      : {
          ...process.env,
          // An empty value turns the setting off; Python reads only a non-empty one.
          ...(options.pythonCacheDir ? { PYTHONDONTWRITEBYTECODE: "", PYTHONPYCACHEPREFIX: options.pythonCacheDir } : { PYTHONDONTWRITEBYTECODE: "1" }),
          // A native kit sends the token as a fallback bearer for a spec that declares no scheme (design-pr6 D9), as
          // the HTTP baseline does (authSchemesForOperation), so every kit gets the token.
          LOCKSTEP_CLIENT_TOKEN: options.token ?? "",
          LOCKSTEP_REFERENCE_TOKEN: options.token ?? "",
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
          // The HTTP oracle reads an empty body as {}; a native Python SDK returns None there, as the TypeScript
          // SDK returns undefined (runTs). Only an empty wire body maps to {}: a None over a real body stays null.
          const traces = Array.isArray(row.wire) ? (row.wire as WireTrace[]) : [];
          const value = row.ok && row.value === null && wireBodyEmpty(traces[traces.length - 1]) ? {} : row.value;
          return {
            ...row,
            ...(row.ok ? { value } : {}),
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
    const surfacePlan = options.surfacePlan ?? legacyNames(api).surface;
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
  normalizer?: AuditNormalizer,
): ConformanceReport {
  const mismatches: Mismatch[] = [];
  const observations = [...oracle, ...others];
  const oracleRequests = oracle.map((item) => ({ ...item.request, method: item.request?.method }));
  for (const observed of others) {
    const expected = oracle.find((item) =>
      observed.stepId && item.stepId
        ? item.stepId === observed.stepId && item.operationId === observed.operationId
        : item.step === observed.step,
    );
    if (!expected) continue;
    if (normalizer) {
      // Audit mode: named normalization rules, structured differences, buyer severity.
      const context = normalizer.context({
        step: observed.step,
        ...(observed.stepId ? { stepId: observed.stepId } : {}),
        ...(observed.operationId ? { operationId: observed.operationId } : {}),
        ...(observed.clientId ? { clientId: observed.clientId } : {}),
        ...(observed.label ? { label: observed.label } : {}),
      }, oracleRequests, oracle.indexOf(expected));
      const deferred = new Set((expected.dispatchHeaders ?? []).map((name) => name.toLowerCase()));
      for (const group of auditStepDifferences(expected, observed, { ...context, deferredHeaders: deferred }, normalizer)) {
        mismatches.push(makeAuditMismatch(expected, observed, group, context));
      }
      continue;
    }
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
    ...(normalizer ? { normalization: normalizer.applications.map((item) => scrubDiagnosticValue(item) as NormalizationApplication) } : {}),
  };
}

interface DifferenceGroup {
  difference: Difference;
  related?: Difference[];
}

function firstLine(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const line = text.split("\n").map((item) => item.trim()).find(Boolean) ?? "";
  return redactString(line.length > 200 ? `${line.slice(0, 200)}...` : line);
}

/** The audit-mode twin of compare()'s per-step flow. Same order of checks, structured output. */
function auditStepDifferences(
  expected: Observation,
  observed: Observation,
  context: StepContext,
  normalizer: AuditNormalizer,
): DifferenceGroup[] {
  const wire = observed.wire?.[0];
  const actual = wire?.url
    ? { method: wire.method, url: wire.url, headers: wire.requestHeaders, body: wire.requestBody }
    : observed.request;
  const request = normalizer.request(context, expected.request, actual, wire?.url ? "wire" : "record");
  if (request) {
    return [{
      difference: {
        ...request,
        clientOk: observed.ok,
        ...(observed.status !== undefined ? { clientStatus: observed.status } : {}),
      },
    }];
  }
  if (clientDidNotRun(observed)) {
    return [{ difference: { kind: "harness", path: "$", http: "ran", client: "did not run", detail: `published client did not execute: ${observed.error ?? "error"}` } }];
  }
  const droppedKey = (expected.dispatchHeaders ?? []).find((name) => {
    const sent = (headers?: Record<string, string>) => Boolean(headers && Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase()));
    return sent(expected.request?.headers) && !sent(observed.request?.headers);
  });
  if (droppedKey) {
    return [{ difference: { kind: "request.header", path: `request.header.${droppedKey.toLowerCase()}`, http: "sent", client: "missing", detail: `missing dispatch header ${droppedKey}` } }];
  }
  const status = (http: number | string | undefined, client: number | string | undefined): DifferenceGroup => ({
    difference: { kind: "outcome.status", path: "status", http: String(http ?? "none"), client: String(client ?? "none") },
  });
  const expectStatus = expected.expectStatus ?? observed.expectStatus;
  if (expectStatus !== undefined) {
    if (expected.status !== expectStatus) return [status(`${expected.status ?? "none"} (scenario expects ${expectStatus})`, observed.status)];
    if (observed.status !== undefined && observed.status !== expectStatus) return [status(expected.status, observed.status)];
    if (!observed.ok || observed.status === expectStatus) return [];
  }
  if (!expected.ok && !observed.ok) {
    if (expected.status !== undefined && observed.status !== undefined && expected.status !== observed.status) {
      return [status(expected.status, observed.status)];
    }
    return [];
  }
  if (expected.ok !== observed.ok) {
    const detail = firstLine(expected.ok ? observed.error : expected.error);
    return [{
      difference: {
        kind: expected.ok ? "outcome.client-failed" : "outcome.http-failed",
        path: "outcome",
        http: expected.ok ? String(expected.status ?? "ok") : String(expected.status ?? "error"),
        client: expected.ok ? (observed.status !== undefined ? String(observed.status) : "error") : String(observed.status ?? "ok"),
        ...(detail ? { detail } : {}),
        clientOk: observed.ok,
        ...(observed.status !== undefined ? { clientStatus: observed.status } : {}),
      },
    }];
  }
  if (expected.status !== undefined && observed.status !== undefined && expected.status !== observed.status) {
    return [status(expected.status, observed.status)];
  }
  const header = normalizer.responseHeaders(context, expected.response?.headers, observed.response?.headers);
  if (header) return [{ difference: header }];
  const out: DifferenceGroup[] = [];
  if (expected.stream && Array.isArray(expected.value) && Array.isArray(observed.value)) {
    const streamCause = compareEvents(expected.value, observed.value);
    if (streamCause) out.push({ difference: { kind: "stream", path: "$", http: "events", client: "events", detail: streamCause } });
  } else {
    // Worst first: the finding leads with its most severe difference, not the first key walked.
    const found = worstFirst(normalizer.values(context, expected.value, observed.value));
    if (found.length) {
      const unwrap = envelopeUnwrapKey(expected.value, observed.value);
      out.push(unwrap
        ? { difference: { kind: "value.envelope", path: `$.${unwrap}`, http: "envelope", client: `HTTP.${unwrap}`, detail: describeCause(expected.value, observed.value) } }
        : { difference: found[0]!, related: found });
    }
  }
  const pagination = (detail: string): DifferenceGroup => ({ difference: { kind: "pagination", path: "$", http: "walk", client: "walk", detail } });
  if (expected.walk && observed.walkError) {
    out.push(pagination(`pagination: generated pager could not walk pages: ${observed.walkError}`));
  } else if (expected.walk && !observed.walk) {
    out.push(pagination("pagination: generated surface did not produce walk evidence"));
  } else if (expected.walk && observed.walk) {
    const walkCause = compareWalks(expected.walk, observed.walk);
    if (walkCause) out.push(pagination(walkCause));
  }
  return out;
}

function makeAuditMismatch(expected: Observation, observed: Observation, group: DifferenceGroup, context: StepContext): Mismatch {
  const { difference } = group;
  const cause = redactString(renderCause(difference));
  const values = difference.kind.startsWith("request.")
    ? { expected: requestSummary(expected), observed: requestSummary(observed) }
    : difference.kind === "pagination"
      ? { expected: expected.walk?.ids, observed: observed.walk?.ids }
      : { expected: expected.value, observed: observed.value ?? observed.error };
  const safeExpected = redactValue(values.expected);
  const safeObserved = redactValue(values.observed);
  const findingClass = difference.kind === "harness" ? "harness" : classifyFindingClass(cause, safeObserved);
  const judgement = judge(difference);
  const confidence = confidenceFor(difference, {
    clientRequest: observed.wire?.length ? "wire" : observed.ok ? "client-record" : "planned",
    wroteBefore: context.wroteBefore,
    wroteHere: context.writes,
    harness: findingClass === "harness",
  });
  return {
    step: observed.step,
    stepId: observed.stepId,
    operationId: observed.operationId,
    surface: observed.surface,
    expected: safeExpected,
    observed: safeObserved,
    cause,
    severity: judgement.severity,
    expectedStatus: expected.status,
    observedStatus: observed.status,
    label: observed.label,
    clientId: observed.clientId,
    class: findingClass,
    difference,
    ...(group.related && group.related.length > 1 ? { differences: group.related } : {}),
    impact: judgement.impact,
    severityReason: judgement.reason,
    confidence: confidence.level,
    confidenceReasons: confidence.reasons,
  };
}

function scrubResponseValue(value: unknown, key?: string): unknown {
  if (key && (/^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(key) || credentialLike(key))) {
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
    // Page ids and item fingerprints are response strings. Without this they are the one
    // response-derived field the public report prints verbatim.
    ...(observation.walk ? { walk: scrubResponseValue(observation.walk) as typeof observation.walk } : {}),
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
  if (isRequestCause(mismatch.cause) || mismatch.difference?.kind.startsWith("request.")) return safe;
  return {
    ...safe,
    expected: scrubResponseValue(mismatch.expected),
    observed: scrubResponseValue(mismatch.observed),
  };
}

function scrubDiagnosticValue(value: unknown, key?: string): unknown {
  if (key && (/^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(key) || credentialLike(key))) {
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

export function isRequestCause(cause: string): boolean {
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
  return HARNESS_DID_NOT_RUN_RE.test(error) || HARNESS_NO_CREDENTIAL_RE.test(error);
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
