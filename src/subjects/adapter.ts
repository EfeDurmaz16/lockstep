/**
 * A configured client as a subject: one wirekit worker loaded with `LoadSpec.adapter`.
 *
 * Not in DESIGN's file list (4.12 plans `published.ts` on PR 4's SdkModel, which is not in this
 * tree). Until then a published or committed SDK reaches the engine the way `audit` has always
 * named it: a client class file (hand-written, or drafted by `lockstep adapt`) that wraps the SDK.
 *
 * `adapterSubject(ref, deps)` takes any wirekit adapter module (`construct`, `invoke`).
 * `classClientRef(client, contract, scratch)` writes that module for the audit convention: a class
 * built as `new Client({ baseUrl, token, headers })` (TypeScript) or `Client(base_url, token)`
 * (Python), whose methods are found by the names `routesFromIr` gives and called in the lockstep
 * or kwargs style. The TypeScript module calls `invoke` and `pickFunction` of src/adapter.ts, so
 * the lookup rules are written once; the Python module holds the same rules, since the host is
 * another process and another language.
 *
 * The subject is configured with the run's placeholder (or a fake token), never the real secret.
 * A subject that cannot start is still a Subject: every operation is not-provable with the reason.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { typescript } from "../typescript-lazy.js";
import { routesFromIr, type AdapterRoute, type CallStyle } from "../adapter.js";
import type { Contract } from "../contract/types.js";
import { toLegacyIr } from "../graph/legacy.js";
import { surfaceOperationKeys } from "../surface/manifest.js";
import { compiledHostsDir } from "../wirekit/hosts/index.js";
import type { CallMode, OpBinding, Outcome } from "../wirekit/protocol.js";
import { WirekitError } from "../wirekit/protocol.js";
import type { RecordingServer } from "../wirekit/server.js";
import { startWorker, type LoadSpec, type WorkerClient } from "../wirekit/worker.js";
import { FAKE_CREDENTIAL, words } from "./text.js";
import type { AdapterClientRef, KitLoadFailure, KitSubject, NotProvable, SubjectCall, SubjectCapabilities, SubjectDeps, SubjectResult, SubjectSpec, Unbound } from "./types.js";

/** The operation key an adapter answers with what it can reach: `{ bound: string[], capabilities?: {...} }`. Sends no request. */
export const PROBE_KEY = "lockstep:bound";
/** What the report prints for a page walk the client cannot be asked for (row PA-11). */
export const PAGINATION_NOT_COMPARED = "pagination not compared";

/** `AdapterClientRef` plus what a report says about the client. */
export interface AdapterRef extends AdapterClientRef {
  /** Default "published". */
  source?: "published" | "committed";
  /** Default "sdk:<id>" ("sdk:npm:resend"). */
  findingSubject?: string;
  latest?: SubjectSpec["latest"];
  /** Files written for this client that are removed when the subject closes. */
  temporary?: readonly string[];
}

/** One client of an audit config, as this file reads it. */
export interface ClassClient {
  id: string;
  language: "ts" | "py";
  /** The client class file. */
  path: string;
  className: string;
  callStyle?: CallStyle;
  /** Exact Python minor ("3.11") the host runs on. */
  pythonRuntime?: string;
  /** Directories put in front of sys.path before the client file is imported (an installed package). */
  pythonPath?: readonly string[];
  /** Headers the client is constructed with, when its constructor takes them. Never a credential. */
  headers?: Record<string, string>;
  source?: "published" | "committed";
  findingSubject?: string;
  version?: string;
  latest?: SubjectSpec["latest"];
  /** Declared by the config; the client file's own `capabilities` export is read first, this is laid over it. */
  capabilities?: Partial<SubjectCapabilities>;
}

const UNKNOWN: Omit<SubjectCapabilities, "modes"> = { pager: "unknown", responseMap: "unknown", bodyComplete: false };

/** Operation key to the route `src/adapter.ts` looks a method up by. Both lists come from one walk of the same operations. */
function routesByKey(contract: Contract): Record<string, AdapterRoute> {
  const api = toLegacyIr(contract.graph, { doc: contract.doc });
  const operations = api.resources.flatMap((resource) => resource.operations);
  const keys = surfaceOperationKeys(operations.map((op) => ({ method: op.method, path: op.path, operationId: op.id })));
  const routes = routesFromIr(api);
  const out: Record<string, AdapterRoute> = {};
  keys.forEach((key, index) => {
    const route = routes[index];
    if (route) out[key] = route;
  });
  return out;
}

function tsModule(client: ClassClient, routes: Record<string, AdapterRoute>): string {
  const adapter = pathToFileURL(resolve(compiledHostsDir(), "../../adapter.js")).href;
  return `// Written by Lockstep for one run: the wirekit adapter of the client class ${client.className}.
import { invoke as call, pickFunction } from ${JSON.stringify(adapter)};
const routes = ${JSON.stringify(routes)};
const style = ${JSON.stringify(client.callStyle ?? "lockstep")};
const className = ${JSON.stringify(client.className)};
const headers = ${JSON.stringify(client.headers ?? {})};
let source = {};
function clientClass(mod) {
  if (typeof mod[className] === "function") return mod[className];
  const classes = Object.entries(mod).filter(([name, value]) => typeof value === "function" && /^[A-Z]/.test(name) && value.prototype);
  const clientLike = classes.filter(([name]) => /Client$|Published$/.test(name));
  const candidates = clientLike.length > 0 ? clientLike : classes;
  if (candidates.length === 1) return candidates[0][1];
  throw new Error("the client file does not export class " + className + ". Exports: " + (Object.keys(mod).join(", ") || "none") + ". Set clients[].className in lockstep.yaml.");
}
export function construct({ module, baseUrl, credentials }) {
  source = module;
  const Client = clientClass(module);
  return new Client({ baseUrl, token: credentials.token, headers });
}
export async function invoke({ client, opKey, args }) {
  if (opKey === ${JSON.stringify(PROBE_KEY)}) {
    const caps = source.capabilities;
    return { bound: Object.keys(routes).filter((key) => pickFunction(client, routes[key]) !== undefined), capabilities: caps && typeof caps === "object" ? caps : null };
  }
  const route = routes[opKey];
  if (!route) throw new Error("no adapter for " + opKey);
  return call(client, route, { args: args.path, body: args.body, query: args.query, headers: args.headers, cookies: args.cookies }, style);
}
`;
}

function pyModule(client: ClassClient, routes: Record<string, AdapterRoute>): string {
  const roots = client.pythonPath?.length ? client.pythonPath : [basename(client.path) === "__init__.py" ? dirname(dirname(client.path)) : dirname(client.path)];
  const packageDir = basename(client.path) === "__init__.py" ? `, submodule_search_locations=[${JSON.stringify(dirname(client.path))}]` : "";
  return `# Written by Lockstep for one run: the wirekit adapter of the client class ${client.className}.
import importlib.util, inspect, json, sys
for _root in reversed(json.loads(${JSON.stringify(JSON.stringify(roots))})):
    if _root not in sys.path:
        sys.path.insert(0, _root)
ROUTES = json.loads(${JSON.stringify(JSON.stringify(routes))})
STYLE = ${JSON.stringify(client.callStyle ?? "lockstep")}
CLASS = ${JSON.stringify(client.className)}
HEADERS = json.loads(${JSON.stringify(JSON.stringify(client.headers ?? {}))})
PROBE = ${JSON.stringify(PROBE_KEY)}
_spec = importlib.util.spec_from_file_location("lockstep_published_client", ${JSON.stringify(client.path)}${packageDir})
if _spec is None or _spec.loader is None:
    raise ImportError("cannot load " + ${JSON.stringify(client.path)})
_mod = importlib.util.module_from_spec(_spec)
sys.modules["lockstep_published_client"] = _mod
_spec.loader.exec_module(_mod)


def _client_class():
    named = getattr(_mod, CLASS, None)
    if named is not None:
        return named
    cands = [v for v in vars(_mod).values() if isinstance(v, type) and (getattr(v, "__module__", "") == _mod.__name__ or getattr(v, "__module__", "").startswith(_mod.__name__ + ".")) and not hasattr(v, "__required_keys__")]
    client_like = [v for v in cands if v.__name__.endswith("Client") or v.__name__.endswith("Published")]
    if client_like:
        cands = client_like
    sync = [v for v in cands if not v.__name__.startswith("Async")]
    if len(sync) == 1:
        return sync[0]
    if len(cands) == 1:
        return cands[0]
    raise AttributeError("the client file does not define class " + CLASS + "; found: " + (", ".join(c.__name__ for c in cands) or "no classes") + ". Set clients[].className in lockstep.yaml.")


def construct(module, base_url, credentials, options):
    Client = _client_class()
    params = inspect.signature(Client).parameters
    kwargs = {}
    if "headers" in params:
        kwargs["headers"] = HEADERS
    if "max_retries" in params:
        kwargs["max_retries"] = 0
    return Client(base_url, credentials.get("token") or None, **kwargs)


def _pick(client, route):
    op = route["operationId"]
    keys = [(route.get("directMethods") or {}).get("py"), op]
    for sep in (":", ".", "-"):
        keys.append(op.replace(sep, "_"))
    keys.append(op.replace(":", "_").replace(".", "_").replace("-", "_"))
    for key in dict.fromkeys(keys):
        if not key:
            continue
        fn = getattr(client, key, None)
        if callable(fn):
            return fn
    for resource in [route["resource"], *(route.get("altResources") or [])]:
        ns = getattr(client, resource, None)
        if ns is None:
            continue
        for name in [route["method"], *route.get("altMethods", [])]:
            fn = getattr(ns, name, None)
            if callable(fn):
                return fn
    return None


def invoke(client, key, args, mode, limit, options):
    if key == PROBE:
        caps = getattr(_mod, "CAPABILITIES", None) or getattr(_mod, "capabilities", None)
        return {"bound": [k for k, route in ROUTES.items() if _pick(client, route) is not None], "capabilities": caps if isinstance(caps, dict) else None}
    route = ROUTES.get(key)
    fn = _pick(client, route) if route else None
    if fn is None:
        raise AttributeError("no adapter for " + key)
    path = args.get("path") or {}
    query = args.get("query") or {}
    cookies = args.get("cookies") or {}
    body = args.get("body")
    if STYLE == "kwargs":
        payload = dict(path)
        payload.update({k: v for k, v in query.items() if v is not None})
        payload.update({k: v for k, v in cookies.items() if v is not None})
        if isinstance(body, dict):
            payload.update(body)
        elif body is not None:
            payload["body"] = body
        return fn(**payload)
    positional = [path[name] for name in route["pathParams"]]
    if route["hasBody"]:
        positional.append(body)
    kwargs = {}
    if route["hasQuery"]:
        kwargs["query"] = query
    if route.get("hasHeaders"):
        kwargs["headers"] = args.get("headers") or {}
    if route.get("hasCookies"):
        kwargs["cookies"] = cookies
    return fn(*positional, **kwargs)
`;
}

let written = 0;

/**
 * The AdapterRef of one audit client: writes its adapter module (and, for a .ts client file, a
 * transpiled copy next to the source, so its own imports still resolve) and names every operation
 * of the contract as an adapter binding. Which of them the client really has is asked at load.
 */
export function classClientRef(client: ClassClient, contract: Contract, scratch: string): AdapterRef {
  const routes = routesByKey(contract);
  const dir = join(scratch, `adapter-${(written += 1)}-${client.id.replace(/[^A-Za-z0-9_.-]+/g, "_")}`);
  mkdirSync(dir, { recursive: true });
  const bindings: Record<string, OpBinding> = { [PROBE_KEY]: { kind: "adapter" } };
  for (const key of Object.keys(routes)) bindings[key] = { kind: "adapter" };
  const facts = {
    id: client.id,
    root: dirname(client.path),
    bindings,
    ...(client.source ? { source: client.source } : {}),
    ...(client.findingSubject ? { findingSubject: client.findingSubject } : {}),
    ...(client.version !== undefined ? { version: client.version } : {}),
    ...(client.latest ? { latest: client.latest } : {}),
    ...(client.capabilities ? { capabilities: client.capabilities } : {}),
  };
  if (client.language === "py") {
    const name = `lockstep_adapter_${written}`;
    writeFileSync(join(dir, `${name}.py`), pyModule(client, routes));
    const glue = join(dir, `${name}_glue.py`);
    writeFileSync(glue, `import ${name} as _shim\nconstruct = _shim.construct\ninvoke = _shim.invoke\n`);
    return { ...facts, target: "python", entry: dir, adapter: glue, client: { module: name, ...(client.pythonRuntime ? { options: { pythonFloor: client.pythonRuntime } } : {}) } };
  }
  const adapter = join(dir, "adapter.mjs");
  writeFileSync(adapter, tsModule(client, routes));
  // A file that is not there is the host's to report: the subject then says it did not load, and why.
  if (!client.path.endsWith(".ts") || !existsSync(client.path)) return { ...facts, target: "ts", entry: client.path, adapter };
  const source = readFileSync(client.path, "utf8");
  const ts = typescript();
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }, fileName: client.path }).outputText;
  const entry = join(dirname(client.path), `.lockstep-sdk-${process.pid}-${written}-${Math.random().toString(16).slice(2)}.mjs`);
  writeFileSync(entry, js);
  return { ...facts, target: "ts", entry, adapter, temporary: [entry] };
}

/** The server a worker is started on: the proxy session owns the windows, so this only says where the client points. */
function addressOf(url: string): RecordingServer {
  return { url, port: Number(new URL(url).port), load() {}, openWindow() {}, closeWindow: async () => [], exchanges: () => [], unmatched: () => [], reset() {}, close: async () => {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function declared(value: unknown): Partial<SubjectCapabilities> {
  if (!isRecord(value)) return {};
  const out: Partial<SubjectCapabilities> = {};
  if (value.pager === "walks" || value.pager === "first-page" || value.pager === "unknown") out.pager = value.pager;
  if (value.responseMap === "identity" || value.responseMap === "key-normalized" || value.responseMap === "unknown") out.responseMap = value.responseMap;
  if (typeof value.bodyComplete === "boolean") out.bodyComplete = value.bodyComplete;
  return out;
}

/**
 * Loads the client behind `ref.adapter` in one host process and returns it as a subject. Never
 * throws for the client's sake: a missing toolchain or an import error gives a subject whose
 * operations are not-provable, and `loadFailure()` says why.
 */
export async function adapterSubject(ref: AdapterRef, deps: SubjectDeps): Promise<KitSubject> {
  const python = ref.target === "python" || ref.target === "python-async";
  const adapter = resolve(ref.root, ref.adapter);
  const scratch = join(deps.scratch, `host-${ref.id.replace(/[^A-Za-z0-9_.-]+/g, "_")}`);
  const spec: LoadSpec = {
    target: ref.target,
    entry: ref.entry,
    adapter,
    // The placeholder, under the one name the client class takes it by.
    credentials: { token: deps.credential ?? FAKE_CREDENTIAL },
    ...(ref.client ? { client: ref.client } : {}),
    bindings: ref.bindings,
  };
  let worker: WorkerClient | undefined;
  let failure: { reason: Extract<NotProvable, "toolchain-missing" | "load-failed">; detail: string } | undefined;
  let modes: readonly CallMode[] = [];
  let bound = new Set(Object.keys(ref.bindings).filter((key) => key !== PROBE_KEY));
  let capabilities: Omit<SubjectCapabilities, "modes"> = { ...UNKNOWN, ...declared(ref.capabilities) };
  const tool = python ? "uv" : undefined;
  if (tool && !deps.runtime.spawn.which(tool)) failure = { reason: "toolchain-missing", detail: `${tool} is not on the PATH Lockstep gives child processes` };
  else {
    try {
      mkdirSync(scratch, { recursive: true });
      worker = await startWorker(addressOf(deps.session.baseUrl), spec, { scratch, cacheDir: deps.goCacheDir });
      modes = worker.ready.modes;
      if (ref.bindings[PROBE_KEY]) {
        const probe = await worker.call(PROBE_KEY, {}, "call");
        if (probe.outcome.kind !== "value" || !isRecord(probe.outcome.value) || !Array.isArray(probe.outcome.value.bound)) {
          throw new Error(probe.outcome.kind === "error" ? probe.outcome.error.message : "the adapter did not say which operations it reaches");
        }
        bound = new Set(probe.outcome.value.bound.filter((key): key is string => typeof key === "string"));
        capabilities = { ...capabilities, ...declared(probe.outcome.value.capabilities), ...declared(ref.capabilities) };
      }
    } catch (error) {
      await worker?.close().catch(() => undefined);
      worker = undefined;
      failure = { reason: error instanceof WirekitError && error.code === "toolchain-missing" ? "toolchain-missing" : "load-failed", detail: words(error) };
    }
  }
  const subjectSpec: SubjectSpec = {
    id: ref.id,
    target: ref.target,
    source: ref.source ?? "published",
    root: ref.root,
    findingSubject: ref.findingSubject ?? `sdk:${ref.id}`,
    blame: "sdk",
    ...(ref.version !== undefined ? { version: ref.version } : {}),
    ...(ref.latest ? { latest: ref.latest } : {}),
    capabilities: { ...capabilities, modes },
    idempotency: "never",
  };
  const whyNot = (key: string): Unbound | undefined => {
    if (failure) return failure;
    if (!bound.has(key)) return { reason: "no-binding", detail: `the client has no method for ${key}` };
    return undefined;
  };
  const notProvable = (reason: NotProvable, detail: string): SubjectResult => ({ kind: "not-provable", reason, detail });
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;
  return {
    spec: subjectSpec,
    bound: () => new Set([...bound].filter((key) => !whyNot(key))),
    unbound() {
      const out = new Map<string, Unbound>();
      for (const key of deps.contract.keys()) {
        const why = whyNot(key);
        if (why) out.set(key, why);
      }
      return out;
    },
    loadFailure: (): KitLoadFailure | undefined => (failure ? { subject: ref.id, ...failure } : undefined),
    invoke(call: SubjectCall): Promise<SubjectResult> {
      const why = whyNot(call.operationKey);
      if (why) return Promise.resolve(notProvable(why.reason, why.detail));
      const host = worker;
      if (!host || closed) return Promise.resolve(notProvable("load-failed", `the ${ref.id} subject is closed`));
      if (call.auth === false) return Promise.resolve(notProvable("unsupported-mode", `the ${ref.id} subject cannot send a call without its credential`));
      // A page walk needs the client's own pager; a client that names none is asked for one page at a time only.
      if (call.mode === "iterate" && capabilities.pager !== "walks") return Promise.resolve(notProvable("unsupported-mode", `${PAGINATION_NOT_COMPARED}: the client declares no pager Lockstep can drive for ${call.operationKey}`));
      if (!modes.includes(call.mode)) return Promise.resolve(notProvable("unsupported-mode", `the ${ref.target} host has no ${call.mode} mode`));
      const work = async (): Promise<SubjectResult> => {
        deps.session.begin(call.callId, call.script);
        const started = Date.now();
        let outcome: Outcome | undefined;
        let refused: SubjectResult | undefined;
        let ms = 0;
        try {
          const result = await host.call(call.operationKey, call.input, call.mode, { ...(call.limit !== undefined ? { limit: call.limit } : {}), ...(call.options !== undefined ? { options: call.options } : {}) });
          outcome = result.outcome;
          ms = result.ms;
        } catch (error) {
          ms = Date.now() - started;
          if (error instanceof WirekitError && error.code === "unknown-op") refused = notProvable("no-binding", words(error));
          else if (error instanceof WirekitError && error.code === "unsupported-mode") refused = notProvable("unsupported-mode", words(error));
          // The host died in the middle of the call. What it sent before that is still evidence.
          else outcome = { kind: "error", error: { className: error instanceof WirekitError ? `Host:${error.code}` : "HostError", isSdkError: false, message: words(error) } };
        }
        const records = await deps.session.end();
        return refused ?? { kind: "ran", outcome: outcome!, records, ms };
      };
      const run = queue.then(work, work);
      queue = run.catch(() => undefined);
      return run;
    },
    async close() {
      if (closed) return;
      closed = true;
      await queue.catch(() => undefined);
      await worker?.close().catch(() => undefined);
      worker = undefined;
      for (const file of ref.temporary ?? []) rmSync(file, { force: true });
    },
  };
}
