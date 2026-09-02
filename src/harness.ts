import { isolatedPythonEnv, spawnPython } from "./python-floor.js";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import {
  operationForRef,
  operationMatchesRef,
  operationRef,
  operationRouteRef,
  operationsOf,
  type ApiIR,
  type Operation,
  type Schema,
} from "./ir.js";
import { validateValue } from "./generate.js";
import { dispatchParams } from "./schema.js";
import { formBodyPairs } from "./formbody.js";
import { formatSpecWireCause, specWireFindings } from "./spec-wire.js";
import { jsIdent, pyIdent } from "./ident.js";
import { envelopeUnwrapKey, jsonEqual, meaningfulBodyEncodingDiff, meaningfulHeaderDiff, meaningfulResponseHeaderDiff, meaningfulUrlDiff } from "./normalize.js";
import { classifySeverity, type Severity } from "./severity.js";
import { invoke, routesFromIr, type CallStyle } from "./adapter.js";
import { PYTHON_WIRE_PRELUDE } from "./py-wire.js";
import { withFetchTrace, type WireTrace } from "./wire.js";
import { compareWalks, itemId, walkPagesFrom, type PageWalk } from "./paginate.js";
import { compareEvents, parseSseEvents } from "./sse.js";

export type Surface = "http" | "ts" | "py" | "cli";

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

export interface Step {
  id?: string;
  name: string;
  operationId: string;
  args: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  expectStatus?: number;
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
}

function pathInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function pythonImportRoots(sdkPath: string, options: RunOptions): string[] {
  if (!options.pythonIsolated) return [dirname(sdkPath)];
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
  value?: unknown;
  error?: string;
  request?: RequestTrace;
  response?: ResponseTrace;
  label?: string;
  clientId?: string;
  wire?: WireTrace[];
  expectStatus?: number;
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
  api: ApiIR,
  op: Operation,
  step: Step,
): Promise<PageWalk | undefined> {
  const resource = api.resources.find((item) => item.operations.includes(op));
  if (!resource) return undefined;
  const handle = client[jsIdent(resource.name)];
  if (!handle || typeof handle !== "object") return undefined;
  const listAll =
    (handle as Record<string, unknown>).paginate ?? (handle as Record<string, unknown>).listAll;
  if (typeof listAll !== "function") return undefined;
  const limitRaw = step.query?.[op.pagination?.limitParam ?? "limit"];
  const limit = typeof limitRaw === "number" ? limitRaw : Number(limitRaw ?? 20);
  const pageSize = Number.isFinite(limit) && limit > 0 ? limit : 20;
  const cap = (step.walkPages ?? 3) * pageSize;
  const ids: string[] = [];
  let rows = 0;
  // paginate streams; listAll collects into an array. Either shape walks.
  const produced = listAll.call(handle, step.query ?? {}) as AsyncIterable<unknown> | Promise<unknown[]>;
  const iterable = typeof (produced as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function"
    ? (produced as AsyncIterable<unknown>)
    : ((await (produced as Promise<unknown[]>)) as unknown[]);
  // The cap is a page budget, counted per row yielded, not per row that has an id.
  // Id-less rows (scalar and log-line lists) never yield an id, so gating the cap on
  // ids.length let a broken oracle that ignores offset serve full id-less pages
  // forever: an unbounded GET flood of a customer's API from the read-only vote path.
  for await (const row of iterable) {
    rows += 1;
    const id = itemId(row);
    if (id) ids.push(id);
    if (rows >= cap) break;
  }
  return { ids, pages: Math.max(1, Math.ceil(rows / pageSize)) };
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
    for (const [key, value] of formBodyPairs(body)) fd.append(key, value);
    return fd;
  }
  return JSON.stringify(body);
}

function authHeaders(api: ApiIR, options: RunOptions, hasBody: boolean, url: URL, bodyEncoding?: string): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": "lockstep/0.1",
    ...options.headers,
  };
  const token = options.token;
  const auth = api.authScheme ?? { kind: api.auth };
  if (token) {
    if (auth.kind === "apiKey" && auth.in === "query" && auth.name) {
      url.searchParams.set(auth.name, token);
    } else if (auth.kind === "apiKey" && auth.in === "cookie" && auth.name) {
      headers.cookie = `${auth.name}=${token}`;
    } else if (auth.kind === "apiKey" && auth.name) {
      headers[auth.name.toLowerCase()] = token;
    } else if (auth.kind === "basic") {
      const raw = token.includes(":") ? token : `${token}:`;
      headers.authorization = `Basic ${Buffer.from(raw).toString("base64")}`;
    } else {
      headers.authorization = `Bearer ${token}`;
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
    const headers = authHeaders(api, options, wireBody !== undefined, url, op.bodyEncoding);
    for (const [key, value] of Object.entries(step.headers ?? {})) headers[key.toLowerCase()] = value;
    const wireRequest = new Request(url, {
      method: op.method.toUpperCase(),
      headers,
      body: wireBody === undefined ? undefined : encodeRequestBody(wireBody, op.bodyEncoding),
    });
    const request: RequestTrace = {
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
      body: wireBody,
    };
    try {
      const response = await fetch(wireRequest);
      const text = await response.text();
      const sse = op.stream || (response.headers.get("content-type") ?? "").includes("text/event-stream");
      let value = sse ? parseSseEvents(text) : text ? JSON.parse(text) : {};
      // The SDK's contract for a GraphQL op is the payload at data[field]; the
      // oracle compares like for like and records the envelope on the trace.
      if (op.graphql && !sse && value && typeof value === "object") {
        value = (value as { data?: Record<string, unknown> }).data?.[op.graphql.field];
      }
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
        ok: response.ok,
        status: response.status,
        value,
        request,
        ...(dispatchHeaderNames.length ? { dispatchHeaders: dispatchHeaderNames } : {}),
        response: { status: response.status, headers: headerMap(response.headers), body: value },
        expectStatus: step.expectStatus,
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
  const headers = authHeaders(api, options, step.body !== undefined, url, op.bodyEncoding);
  for (const [key, value] of Object.entries(step.headers ?? {})) headers[key.toLowerCase()] = value;
  return {
    method: op.method.toUpperCase(),
    url: url.toString(),
    headers,
    body: step.body,
  };
}

// lockstep adapt drafts a class named after the API; lockstep.yaml may still say CustomerClient.
// When the configured name is absent, a single exported class is unambiguous. Anything else is an error.
function resolveClientClass(
  mod: Record<string, unknown>,
  className: string,
  sdkPath: string,
): new (options: { baseUrl: string; token?: string }) => Record<string, unknown> {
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
  const client = new Client({ baseUrl: options.baseUrl, token: options.token });
  const out: Observation[] = [];
  for (const step of steps) {
    const op = operationForRef(api, step.operationId);
    const request = plannedRequest(api, step, options);
    try {
      const route = routeFor(api, op);
      // validateValue runs inside the traced region: a throw there is about a call that
      // really went out, and outside it the wire trace would be lost with the error.
      const { value, traces } = await withFetchTrace(async () => {
        const returned = route
          ? await invoke(client, route, { args: step.args, body: step.body, query: step.query, headers: step.headers }, options.callStyle ?? "lockstep")
          : await (client as Record<string, (...callArgs: unknown[]) => unknown>)[
              typeof (client as Record<string, unknown>)[step.operationId] === "function" ? step.operationId : jsIdent(step.operationId)
            ]!(
              ...[
                ...op.pathParams.map((p) => step.args[p.name]),
                ...(op.body ? [step.body] : []),
                ...(op.queryParams.length ? [step.query ?? {}] : []),
              ],
            );
        if (!op.stream) validateValue(op.success, returned, step.name);
        return returned;
      });
      const recorded = client.lastRequest as RequestTrace | undefined;
      const wire = traces[0];
      let walk: PageWalk | undefined;
      let walkError: string | undefined;
      if (shouldWalk(op, step)) {
        try {
          walk = await walkGeneratedListAll(client as unknown as Record<string, unknown>, api, op, step);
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
  const importRoots = pythonImportRoots(sdkPath, options);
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
  const script = `
import asyncio, importlib.util, inspect, json, os, sys
${[...importRoots].reverse().map((root) => `sys.path.insert(0, ${JSON.stringify(root)})`).join("\n")}
${PYTHON_WIRE_PRELUDE}
_spec = importlib.util.spec_from_file_location("lockstep_published_client", ${JSON.stringify(sdkPath)})
if _spec is None or _spec.loader is None:
    raise ImportError(${JSON.stringify(`cannot load ${sdkPath}`)})
_mod = importlib.util.module_from_spec(_spec)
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
# No token means None, never "". A published client that formats every non-None token
# into a header sends "Bearer " and dies inside its transport, and that reads as an SDK defect.
token = os.environ.get("LOCKSTEP_CLIENT_TOKEN") or None
client = Client(${JSON.stringify(options.baseUrl)}, token)
routes = json.loads(${JSON.stringify(JSON.stringify(routeMap))})
style = ${JSON.stringify(options.callStyle ?? "lockstep")}
steps = json.loads(sys.stdin.read())
out = []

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

for step in steps:
    try:
        args = step.get("args", {})
        body = step.get("body")
        route = routes[step["operationId"]]
        fn = pick(route)
        if style == "kwargs":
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
        out.append({"surface": "py", "step": step["name"], "ok": True, "value": as_jsonable(value), "request": recorded_request(traces), "wire": traces})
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
      ? isolatedPythonEnv({ pythonPath: options.pythonPath, token: options.token })
      : {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: "1",
          LOCKSTEP_CLIENT_TOKEN: options.token ?? "",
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
      const parsed = JSON.parse(stdout) as Observation[];
      resolve(
        parsed.map((row, index) => {
          const planned = plannedRequest(api, steps[index] ?? { name: row.step, operationId: "", args: {} }, options);
          const wire = Array.isArray(row.wire) ? row.wire[0] : undefined;
          return {
            ...row,
            stepId: steps[index]?.id,
            operationId: steps[index]?.operationId,
            expectStatus: steps[index]?.expectStatus,
            status: row.status ?? wire?.status,
            request: requestFromWire(wire, planned, row.request),
          };
        }),
      );
    });
    child.stdin?.write(JSON.stringify(steps.map((step) => ({ ...step, pyId: pyIdent(step.operationId) }))));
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
    if (expected.walk && expected.walk.ids.length > 0 && observed.walkError) {
      // The pager threw mid-walk while the oracle walked real rows. Swallowing this
      // into a skipped comparison is how eight broken pager sites stayed green: no
      // walk on the client side meant no walk verdict at all. When the oracle itself
      // read zero rows there is nothing to disagree about, and the generated pager's
      // own loud throw is the runtime verdict.
      mismatches.push(makeMismatch(expected, observed, `pagination: generated pager could not walk pages: ${observed.walkError}`));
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
    observations,
    mismatches,
  };
}

function requestDiff(expected: Observation, observed: Observation, ignore: string[]): string | undefined {
  const urlCause = meaningfulUrlDiff(expected.request?.url, observed.request?.url);
  if (urlCause) return urlCause;
  const headerCause = meaningfulHeaderDiff(expected.request?.headers, observed.request?.headers);
  if (headerCause) return headerCause;
  const encodingCause = meaningfulBodyEncodingDiff(expected.request?.body, observed.request?.body);
  if (encodingCause) return encodingCause;
  if (
    expected.request?.body !== undefined &&
    observed.request?.body !== undefined &&
    !jsonEqual(expected.request.body, observed.request.body, ignore)
  ) {
    return `request body: ${describeCause(expected.request.body, observed.request.body)}`;
  }
  return undefined;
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
  return {
    step: observed.step,
    stepId: observed.stepId,
    operationId: observed.operationId,
    surface: observed.surface,
    expected: values.expected,
    observed: values.observed,
    cause,
    severity: classifySeverity({
      httpOk: expected.ok,
      clientOk: observed.ok,
      cause,
      expected: values.expected,
      observed: values.observed,
    }),
    expectedStatus: expected.status,
    observedStatus: observed.status,
    label: observed.label,
    clientId: observed.clientId,
    class: classifyFindingClass(cause, values.observed),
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
        return `${key}: expected ${JSON.stringify(exp)}, observed ${JSON.stringify(obs)}`;
      }
    }
  }
  return `value drift: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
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
    lines.push(`  cause: ${mismatch.cause}`);
    lines.push(`  expected: ${JSON.stringify(mismatch.expected)}`);
    lines.push(`  observed: ${JSON.stringify(mismatch.observed)}`);
    lines.push("");
  }
  if (report.ok) lines.push("all surfaces agreed with HTTP.");
  return lines.join("\n");
}
