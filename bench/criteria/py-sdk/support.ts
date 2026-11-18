// Helpers shared by the Python SDK criteria. The heart is a probe adapter: a Python module the wirekit
// Python host loads beside the SDK. It calls a binding itself and reports what it saw as a value
// (the result's type, attribute access, the exception's class chain, str() and repr(), sleeps the
// SDK asked for, log records), because the host reports an SDK error only by class name and message.
// Nothing here names an operation; callers pass role bindings and the manifest's python bindings.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CallArgs, CallOptions, Exchange, OpBinding, Script, WorkerClient } from "../../../src/wirekit/index.js";
import type { RunContext } from "../../core/criterion.js";
import { repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { RoleBinding } from "../../core/roles.js";
import type { Subject } from "../../core/types.js";

export type PyBinding = Extract<OpBinding, { kind: "python" }>;
export type PyTarget = "python" | "python-async";

/** The Python package of a subject: import root, module, client class names. */
export interface PyPackage {
  /** The dir that goes on sys.path. */
  importRoot: string;
  module: string;
  clientClass?: string;
  asyncClientClass?: string;
  /** The package dir itself (importRoot/module). */
  dir: string;
}

export function pyPackage(subject: Subject): PyPackage | undefined {
  const hint = subject.hosts?.python;
  const pkg = subject.manifest?.packages.python;
  const importRoot = hint?.entry ?? (pkg ? join(subject.root, pkg.importRoot) : undefined);
  const module = hint?.client?.module ?? pkg?.module;
  if (!importRoot || !module) return undefined;
  const clientClass = hint?.client?.export ?? pkg?.clientClass;
  const asyncClientClass = hint?.client?.asyncExport ?? pkg?.asyncClientClass;
  return { importRoot, module, dir: join(importRoot, ...module.split(".")), ...(clientClass ? { clientClass } : {}), ...(asyncClientClass ? { asyncClientClass } : {}) };
}

/** The manifest's python binding of an operation. */
export function pyBinding(ctx: Pick<RunContext, "subject">, opKey: string): PyBinding | undefined {
  const binding = ctx.subject.manifest?.operations.find((row) => row.key === opKey)?.python;
  return binding?.kind === "python" ? binding : undefined;
}

/** The nearest pyproject.toml at or above the package's import root. */
export function pyprojectDir(pkg: PyPackage): string | undefined {
  let dir = pkg.importRoot;
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(join(dir, "pyproject.toml"))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

/** The first word of the API name, upper case: "Ledgerline API" gives LEDGERLINE. */
export function brandPrefix(subject: Subject): string | undefined {
  const name = subject.manifest?.api.name ?? subject.manifest?.packages.python?.name;
  const word = name?.replace(/^@[^/]+\//, "").split(/[^A-Za-z0-9]+/).find(Boolean);
  return word?.toUpperCase();
}

/** A JSON value as a Python literal (True, False, None; strings through JSON escapes, which Python reads). */
export function pyLiteral(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(pyLiteral).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>).map(([key, item]) => `${JSON.stringify(key)}: ${pyLiteral(item)}`).join(", ")}}`;
}

/** Keyword arguments in Python source for a binding and call args ("id=\"x\", limit=2"); undefined when a key has no keyword. */
export function pyKwargsSource(binding: PyBinding, args: CallArgs): string | undefined {
  const parts: string[] = [];
  const group = (fields: Array<{ wire: string; name: string }>, values: Record<string, unknown>, lower = false): boolean => {
    for (const [key, value] of Object.entries(values)) {
      const field = fields.find((candidate) => (lower ? candidate.wire.toLowerCase() === key.toLowerCase() : candidate.wire === key));
      if (!field) return false;
      parts.push(`${field.name}=${pyLiteral(value)}`);
    }
    return true;
  };
  if (!group(binding.kwargs.path, args.path) || !group(binding.kwargs.query, args.query) || !group(binding.kwargs.headers, args.headers, true) || !group(binding.kwargs.cookies, args.cookies)) return undefined;
  if (args.body !== undefined) {
    const plan = binding.kwargs.body;
    if (!plan) return undefined;
    if (plan.mode === "fields") {
      if (!args.body || typeof args.body !== "object" || Array.isArray(args.body)) return undefined;
      if (!group(plan.fields, args.body as Record<string, unknown>)) return undefined;
    } else parts.push(`${plan.name}=${pyLiteral(args.body)}`);
  }
  return parts.join(", ");
}

/** One probe the adapter can run. `binding` is the python binding to call (path, or asyncPath for the async client). */
export type PyProbe =
  | {
      kind: "call";
      binding: PyBinding;
      /** Call this path instead of binding.path (a sibling method, a pager). */
      path?: string[];
      /** Pass the whole query as this one keyword (a pager's query dict). */
      queryArg?: string;
      /** Attribute paths to read off the result (an integer part indexes a list). */
      attrs?: Array<Array<string | number>>;
      /** Iterate the result (sync or async) up to this many items. */
      iterate?: number;
      /** Report page-object members of the result. */
      pageApi?: boolean;
      /** Type names of the values at these paths, by attribute or by key. */
      types?: Array<Array<string | number>>;
      /** Capture log records during the call (the root logger is raised to DEBUG unless logsKeepLevel). */
      logs?: boolean;
      logsKeepLevel?: boolean;
      /** Run the call in a thread and give up waiting after this many seconds. */
      waitS?: number;
      /** Report the client's public non-callable state after the call (captured requests and the like). */
      state?: boolean;
    }
  | { kind: "introspect"; module: string; schemas?: string[] }
  | { kind: "exec"; code: string; env?: Record<string, string | null> }
  | { kind: "pyright"; node: string; script: string; cwd: string; argv: string[]; pythonPath: string }
  | { kind: "importtime"; module: string; importRoot: string; runs: number }
  | { kind: "members"; module: string }
  /** The parameters and docstring of a callable on the client. */
  | { kind: "signature"; path: string[] }
  /** Enter and exit the client as a context manager; report whether the user's httpx client stayed open. */
  | { kind: "lifecycle" }
  /** Derive a client with with_options or copy and report what changed. */
  | { kind: "derive" };

/** What a call probe reports. */
export interface PyReport {
  ok: boolean;
  /** Value: the result's class. Error: the exception's class. */
  name?: string;
  type?: string;
  module?: string;
  mro?: string[];
  mroModules?: string[];
  mapping?: boolean;
  str?: string;
  repr?: string;
  attrs?: Record<string, unknown>;
  cause?: string;
  value?: unknown;
  access?: Array<{ path: Array<string | number>; ok: boolean; type?: string; error?: string }>;
  iterable?: boolean;
  notIterable?: string;
  items?: unknown[];
  itemTypes?: string[];
  pageApi?: Record<string, boolean>;
  sleeps?: number[];
  logs?: string[];
  missingOptions?: string[];
  hostArg?: string;
  timedOut?: boolean;
  ms?: number;
  [key: string]: unknown;
}

export interface PyAdapterConfig {
  probes: Record<string, PyProbe>;
  /** Patch time.sleep and asyncio.sleep: record every wait, run waits longer than fastForwardS as 10 ms. */
  recordSleeps?: boolean;
  fastForwardS?: number;
  /** Construct the client in the adapter. */
  construct?: {
    clientClass: string;
    asyncClientClass?: string;
    omitBaseUrl?: boolean;
    /** Pass a function as this keyword; it returns a new token on every call. */
    callableKwarg?: string;
    /** What the function returns: a plain string, or a credential object { kind, token, value }. */
    callableShape?: "str" | "credential";
    /** The scheme kind for a credential object (bearer, basic, apiKey). */
    credentialKind?: string;
    tokenPrefix?: string;
    /** Pass timeout=httpx.Timeout(**this). */
    httpxTimeout?: { timeout?: number; connect?: number; read?: number; write?: number; pool?: number };
    /** Pass a user-owned httpx.Client(event_hooks=...) as http_client; probes of kind lifecycle read it. */
    userHttpClient?: boolean;
  };
}

const ADAPTER_SOURCE = String.raw`# bench py-sdk probe adapter (written by bench/criteria/py-sdk/support.ts)
import asyncio
import builtins
import collections.abc
import importlib
import inspect
import json
import logging
import os
import subprocess
import sys
import threading
import time

CONFIG = json.loads(__CONFIG__)
PROBES = CONFIG.get("probes", {})
SLEEPS = []
_REAL_SLEEP = time.sleep
_REAL_ASLEEP = asyncio.sleep
_FAST = float(CONFIG.get("fastForwardS", 5.0))


def _record_sleep(seconds, *rest, **named):
    try:
        value = float(seconds)
    except Exception:
        value = 0.0
    if value > 0.001:
        SLEEPS.append(value)
    return _REAL_SLEEP(0.01 if value > _FAST else max(value, 0.0))


async def _record_asleep(seconds, *rest, **named):
    try:
        value = float(seconds)
    except Exception:
        value = 0.0
    if value > 0.001:
        SLEEPS.append(value)
    return await _REAL_ASLEEP(0.01 if value > _FAST else max(value, 0.0), *rest, **named)


if CONFIG.get("recordSleeps"):
    time.sleep = _record_sleep
    asyncio.sleep = _record_asleep

_COUNTER = {"n": 0}


def _next_token():
    _COUNTER["n"] += 1
    spec = CONFIG.get("construct") or {}
    token = spec.get("tokenPrefix", "bench-token-") + str(_COUNTER["n"])
    if spec.get("callableShape") == "credential":
        return {"kind": spec.get("credentialKind") or "bearer", "token": token, "value": token}
    return token


USER_HTTP = {"client": None, "events": 0}


def _count_request(request):
    USER_HTTP["events"] += 1


if CONFIG.get("construct"):
    def construct(module, base_url, credentials, options):
        spec = CONFIG["construct"]
        cls = getattr(module, spec["clientClass"])
        kwargs = dict(options or {})
        if not spec.get("omitBaseUrl"):
            kwargs["base_url"] = base_url
        kwargs.update(credentials or {})
        if spec.get("callableKwarg"):
            kwargs[spec["callableKwarg"]] = _next_token
        if spec.get("httpxTimeout") or spec.get("userHttpClient"):
            import httpx
            if spec.get("httpxTimeout"):
                kwargs["timeout"] = httpx.Timeout(**spec["httpxTimeout"])
            if spec.get("userHttpClient"):
                USER_HTTP["client"] = httpx.Client(event_hooks={"request": [_count_request]})
                kwargs["http_client"] = USER_HTTP["client"]
        return cls(**kwargs)

    if CONFIG["construct"].get("asyncClientClass"):
        async def aconstruct(module, base_url, credentials, options):
            spec = CONFIG["construct"]
            cls = getattr(module, spec["asyncClientClass"])
            kwargs = dict(options or {})
            if not spec.get("omitBaseUrl"):
                kwargs["base_url"] = base_url
            kwargs.update(credentials or {})
            if spec.get("callableKwarg"):
                async def token():
                    return _next_token()
                kwargs[spec["callableKwarg"]] = token
            return cls(**kwargs)


def _text(fn, value):
    try:
        return fn(value)[:4000]
    except Exception as error:
        return "<" + type(error).__name__ + ">"


def _plain(value, depth=0):
    if depth > 8:
        return "<deep>"
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, (bytes, bytearray)):
        return "<bytes " + str(len(value)) + ">"
    if isinstance(value, collections.abc.Mapping):
        return {str(k): _plain(v, depth + 1) for k, v in list(value.items())[:200]}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_plain(v, depth + 1) for v in list(value)[:200]]
    dump = getattr(value, "model_dump", None)
    if callable(dump):
        try:
            return _plain(dump(mode="json"), depth + 1)
        except Exception:
            pass
    if hasattr(value, "__dict__") and not isinstance(value, type):
        try:
            return {"__class__": type(value).__name__, **{k: _plain(v, depth + 1) for k, v in list(vars(value).items())[:100] if not k.startswith("_")}}
        except Exception:
            pass
    return "<" + type(value).__name__ + ">"


def _walk(root, path):
    current = root
    for part in path:
        if current is None:
            return None
        try:
            current = current[part] if isinstance(part, int) else getattr(current, part)
        except Exception:
            return None
    return current


def _bind(out, fields, values, group, lower=False):
    names = {}
    for field in fields:
        names[field["wire"].lower() if lower else field["wire"]] = field["name"]
    for key, value in (values or {}).items():
        lookup = key.lower() if lower else key
        if lookup not in names:
            raise LookupError(group + " parameter " + key + " has no keyword in the binding")
        out[names[lookup]] = value


def _kwargs(binding, args, query_arg=None):
    plan = binding.get("kwargs") or {}
    out = {}
    _bind(out, plan.get("path") or [], args.get("path"), "path")
    if query_arg:
        if args.get("query"):
            out[query_arg] = dict(args["query"])
    else:
        _bind(out, plan.get("query") or [], args.get("query"), "query")
    _bind(out, plan.get("headers") or [], args.get("headers"), "header", True)
    _bind(out, plan.get("cookies") or [], args.get("cookies"), "cookie")
    if args.get("body") is not None:
        body = plan.get("body")
        if body is None:
            raise LookupError("the call has a body and the binding names no body keyword")
        if body.get("mode") == "fields":
            if not isinstance(args["body"], dict):
                raise LookupError("a fields body binding needs a JSON object body")
            _bind(out, body.get("fields") or [], args["body"], "body")
        else:
            out[body["name"]] = args["body"]
    return out


_OPTION_NAMES = {"idempotencyKey": "idempotency_key", "maxRetries": "max_retries", "timeoutMs": "timeout", "headers": "extra_headers"}


def _options(fn, kwargs, options):
    missing = []
    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        params = {}
    open_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    for key, value in (options or {}).items():
        name = _OPTION_NAMES.get(key)
        if name is None:
            continue
        if name in params or open_kwargs:
            kwargs[name] = value / 1000.0 if key == "timeoutMs" else value
        else:
            missing.append(name)
    return missing


def _class_report(cls):
    return {
        "name": cls.__name__,
        "module": getattr(cls, "__module__", ""),
        "mro": [c.__name__ for c in cls.__mro__],
        "mroModules": [getattr(c, "__module__", "") for c in cls.__mro__],
    }


def _describe_error(error):
    out = {"ok": False}
    out.update(_class_report(type(error)))
    out["str"] = _text(str, error)
    out["repr"] = _text(repr, error)
    attrs = {}
    for name in ("status_code", "status", "request_id", "code", "message", "retry_after", "type", "param", "body", "headers", "request", "response"):
        try:
            value = getattr(error, name)
        except Exception:
            continue
        if value is None or isinstance(value, (bool, int, float, str)):
            attrs[name] = value
        elif name in ("body", "headers"):
            attrs[name] = _plain(value)
        else:
            attrs[name] = "<" + type(value).__name__ + ">"
    out["attrs"] = attrs
    cause = error.__cause__ or error.__context__
    if cause is not None:
        out["cause"] = type(cause).__name__
    return out


def _is_model_iter(value):
    pydantic = sys.modules.get("pydantic")
    base = getattr(pydantic, "BaseModel", None) if pydantic else None
    return base is not None and isinstance(value, base) and getattr(type(value), "__iter__", None) is getattr(base, "__iter__", None)


async def _iterate(value, cap):
    if hasattr(value, "__aiter__"):
        items = []
        async for item in value:
            items.append(item)
            if len(items) >= cap:
                break
        closer = getattr(value, "aclose", None)
        if callable(closer):
            try:
                await closer()
            except Exception:
                pass
        return items, None
    if isinstance(value, (str, bytes, bytearray)):
        return None, "a " + type(value).__name__
    if isinstance(value, collections.abc.Mapping):
        return None, "a mapping with keys " + ", ".join(str(k) for k in list(value.keys())[:6])
    if _is_model_iter(value):
        return None, "a model whose iteration yields its fields"
    if not hasattr(value, "__iter__"):
        return None, "not iterable (" + type(value).__name__ + ")"
    items = []
    for item in value:
        items.append(item)
        if len(items) >= cap:
            break
    closer = getattr(value, "close", None)
    if inspect.isgenerator(value) and callable(closer):
        closer()
    return items, None


_PAGE_MEMBERS = ["has_next_page", "has_more", "next_page", "get_next_page", "iter_pages", "pages", "by_page", "auto_paging_iter", "next_cursor", "next_page_info", "data"]


class _Capture(logging.Handler):
    def __init__(self):
        logging.Handler.__init__(self, level=logging.DEBUG)
        self.lines = []

    def emit(self, record):
        try:
            self.lines.append(record.levelname + " " + record.name + ": " + record.getMessage()[:500])
        except Exception:
            pass


async def _call(probe, client, args, options, is_async):
    binding = probe["binding"]
    path = probe.get("path") or ((binding.get("asyncPath") or binding["path"]) if is_async else binding["path"])
    fn = _walk(client, path)
    if not callable(fn):
        return {"ok": False, "hostArg": ".".join(path) + " does not resolve"}
    try:
        kwargs = _kwargs(binding, args, probe.get("queryArg"))
    except LookupError as error:
        return {"ok": False, "hostArg": str(error)}
    report = {"missingOptions": _options(fn, kwargs, options)}
    first = len(SLEEPS)
    capture = None
    root = logging.getLogger()
    old_level = root.level
    if probe.get("logs"):
        capture = _Capture()
        root.addHandler(capture)
        if not probe.get("logsKeepLevel"):
            root.setLevel(logging.DEBUG)
    started = time.monotonic()
    try:
        if probe.get("waitS") and not is_async:
            box = {}

            def target():
                try:
                    box["value"] = fn(**kwargs)
                except BaseException as error:
                    box["error"] = error

            thread = threading.Thread(target=target, daemon=True)
            thread.start()
            thread.join(float(probe["waitS"]))
            if thread.is_alive():
                report.update({"ok": False, "timedOut": True})
                return report
            if "error" in box:
                raise box["error"]
            value = box.get("value")
        else:
            value = fn(**kwargs)
            if inspect.isawaitable(value):
                value = await value
        report.update({"ok": True, "mapping": isinstance(value, collections.abc.Mapping), "value": _plain(value)})
        report.update(_class_report(type(value)))
        report["type"] = type(value).__name__
        for attr_path in probe.get("attrs") or []:
            entry = {"path": attr_path}
            current = value
            try:
                for part in attr_path:
                    current = current[part] if isinstance(part, int) else getattr(current, part)
                entry.update({"ok": True, "type": type(current).__name__})
            except Exception as error:
                entry.update({"ok": False, "error": type(error).__name__ + ": " + _text(str, error)[:200]})
            report.setdefault("access", []).append(entry)
        for type_path in probe.get("types") or []:
            current = value
            try:
                for part in type_path:
                    if isinstance(part, int) or isinstance(current, collections.abc.Mapping):
                        current = current[part]
                    else:
                        current = getattr(current, part)
                report.setdefault("valueTypes", {})[".".join(str(p) for p in type_path)] = type(current).__module__ + "." + type(current).__name__
            except Exception as error:
                report.setdefault("valueTypes", {})[".".join(str(p) for p in type_path)] = "<" + type(error).__name__ + ">"
        if probe.get("pageApi"):
            report["pageApi"] = {name: hasattr(value, name) for name in _PAGE_MEMBERS}
        if probe.get("iterate"):
            items, why = await _iterate(value, int(probe["iterate"]))
            if items is None:
                report.update({"iterable": False, "notIterable": why})
            else:
                report.update({"iterable": True, "items": [_plain(item) for item in items], "itemTypes": [type(item).__name__ for item in items]})
    except BaseException as error:
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        report.update(_describe_error(error))
    finally:
        report["ms"] = int((time.monotonic() - started) * 1000)
        report["sleeps"] = SLEEPS[first:]
        if capture is not None:
            root.removeHandler(capture)
            root.setLevel(old_level)
            report["logs"] = capture.lines
        if probe.get("state"):
            state = {}
            for attr in dir(client):
                if attr.startswith("_"):
                    continue
                try:
                    member = getattr(client, attr)
                except Exception:
                    continue
                if callable(member):
                    continue
                state[attr] = _plain(member)
            report["state"] = state
    return report


def _fields_of(cls):
    pydantic = sys.modules.get("pydantic")
    base = getattr(pydantic, "BaseModel", None) if pydantic else None
    if base is not None and isinstance(cls, type) and issubclass(cls, base) and cls is not base:
        return "pydantic", sorted(getattr(cls, "model_fields", {}).keys())
    if isinstance(cls, type) and issubclass(cls, dict) and hasattr(cls, "__annotations__") and hasattr(cls, "__total__"):
        return "typeddict", sorted(getattr(cls, "__annotations__", {}).keys())
    return "class", []


def _introspect(probe):
    name = probe["module"]
    module = sys.modules.get(name) or importlib.import_module(name)
    exported = getattr(module, "__all__", None)
    public = [n for n in dir(module) if not n.startswith("_")]
    classes = {}
    for key, mod in list(sys.modules.items()):
        if mod is None or not (key == name or key.startswith(name + ".")):
            continue
        for attr, value in list(vars(mod).items()):
            if attr.startswith("_") or not isinstance(value, type):
                continue
            if not (getattr(value, "__module__", "") == name or getattr(value, "__module__", "").startswith(name + ".")):
                continue
            kind, fields = _fields_of(value)
            ident = getattr(value, "__module__", "") + "." + getattr(value, "__qualname__", attr)
            entry = classes.setdefault(ident, {"name": value.__name__, "module": value.__module__, "kind": kind, "fields": fields, "exposedAs": []})
            if key + "." + attr not in entry["exposedAs"]:
                entry["exposedAs"].append(key + "." + attr)
    schemas = {}
    types_module = sys.modules.get(name + ".types")
    for schema in probe.get("schemas") or []:
        found = None
        for holder in (module, types_module):
            value = getattr(holder, schema, None) if holder is not None else None
            if isinstance(value, type):
                found = {"where": holder.__name__, "kind": _fields_of(value)[0]}
                break
        schemas[schema] = found
    return {
        "ok": True,
        "all": list(exported) if isinstance(exported, (list, tuple)) else None,
        "public": public,
        "shadows": sorted(set(exported if isinstance(exported, (list, tuple)) else public) & set(dir(builtins))),
        "classes": list(classes.values()),
        "schemas": schemas,
        "version": getattr(module, "__version__", None),
        "file": getattr(module, "__file__", None),
    }


def _members(probe, client):
    out = {"ok": True, "client": [], "resources": {}}
    for attr in dir(client):
        if attr.startswith("_"):
            continue
        try:
            value = getattr(client, attr)
        except Exception:
            continue
        kind = "method" if callable(value) and not isinstance(value, type) else "attribute"
        methods = []
        if kind == "attribute" and value is not None and not isinstance(value, (str, int, float, bool, dict, list, tuple)):
            for member in dir(value):
                if member.startswith("_"):
                    continue
                try:
                    inner = getattr(value, member)
                except Exception:
                    continue
                if callable(inner):
                    methods.append(member)
            if methods:
                out["resources"][attr] = methods
        out["client"].append({"name": attr, "kind": kind, "type": type(value).__name__, "module": getattr(type(value), "__module__", "") or ""})
    return out


def _exec(probe):
    saved = dict(os.environ)
    for key, value in (probe.get("env") or {}).items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value
    started = time.monotonic()
    try:
        exec(compile(probe["code"], "<readme>", "exec"), {"__name__": "__bench__"})
        return {"ok": True, "ms": int((time.monotonic() - started) * 1000)}
    except BaseException as error:
        if isinstance(error, KeyboardInterrupt):
            raise
        report = _describe_error(error)
        report["ms"] = int((time.monotonic() - started) * 1000)
        return report
    finally:
        os.environ.clear()
        os.environ.update(saved)


def _pyright(probe):
    env = dict(os.environ)
    env["PYTHONPATH"] = probe["pythonPath"]
    argv = [probe["node"], probe["script"], "--pythonpath", sys.executable] + list(probe["argv"])
    try:
        done = subprocess.run(argv, cwd=probe["cwd"], env=env, capture_output=True, text=True, timeout=240)
    except Exception as error:
        return {"ok": False, "error": type(error).__name__ + ": " + str(error)}
    return {"ok": True, "exit": done.returncode, "stdout": done.stdout[-4000000:], "stderr": done.stderr[-4000:], "python": sys.version.split()[0]}


def _importtime(probe):
    code = "import time\nstarted = time.process_time()\nwall = time.perf_counter()\nimport " + probe["module"] + "\nprint(time.process_time() - started, time.perf_counter() - wall)\n"
    env = dict(os.environ)
    env["PYTHONPATH"] = probe["importRoot"]
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    runs = []
    for _ in range(int(probe.get("runs", 3))):
        done = subprocess.run([sys.executable, "-B", "-c", code], env=env, capture_output=True, text=True, timeout=300)
        if done.returncode != 0:
            return {"ok": False, "error": done.stderr[-2000:]}
        cpu, wall = done.stdout.strip().split()[-2:]
        runs.append([float(cpu), float(wall)])
    return {"ok": True, "runs": runs}


async def _dispatch(client, key, args, options, is_async):
    probe = PROBES.get(key)
    if probe is None:
        return {"ok": False, "hostArg": "no probe " + key}
    kind = probe["kind"]
    if kind == "call":
        return await _call(probe, client, args, options, is_async)
    if kind == "introspect":
        return _introspect(probe)
    if kind == "members":
        return _members(probe, client)
    if kind == "exec":
        return _exec(probe)
    if kind == "pyright":
        return _pyright(probe)
    if kind == "importtime":
        return _importtime(probe)
    if kind == "lifecycle":
        user = USER_HTTP["client"]
        out = {"ok": True, "hasEnter": hasattr(client, "__enter__") and hasattr(client, "__exit__"), "hasAsyncEnter": hasattr(client, "__aenter__")}
        if out["hasEnter"]:
            try:
                client.__enter__()
                client.__exit__(None, None, None)
            except Exception as error:
                out["exitError"] = type(error).__name__ + ": " + str(error)[:200]
        out["userClosed"] = bool(getattr(user, "is_closed", False)) if user is not None else None
        out["events"] = USER_HTTP["events"]
        return out
    if kind == "derive":
        out = {"ok": True}
        before = _plain(getattr(client, "timeout", None))
        for name in ("with_options", "copy"):
            fn = getattr(client, name, None)
            if not callable(fn):
                continue
            try:
                derived = fn(timeout=7.0)
            except Exception as error:
                out[name] = "raises " + type(error).__name__
                continue
            out[name] = "ok"
            out["derivedIsOriginal"] = derived is client
            out["derivedTimeout"] = _plain(getattr(derived, "timeout", None))
        out["originalBefore"] = before
        out["originalAfter"] = _plain(getattr(client, "timeout", None))
        out["perCallState"] = [attr for attr in dir(client) if attr.startswith("last_") and not callable(getattr(client, attr, None))]
        return out
    if kind == "signature":
        fn = _walk(client, probe["path"])
        if not callable(fn):
            return {"ok": False, "hostArg": ".".join(probe["path"]) + " does not resolve"}
        try:
            params = inspect.signature(fn).parameters
        except (TypeError, ValueError) as error:
            return {"ok": False, "hostArg": str(error)}
        return {"ok": True, "params": [{"name": p.name, "kind": str(p.kind), "default": p.default is not inspect.Parameter.empty} for p in params.values()], "doc": inspect.getdoc(fn) or ""}
    return {"ok": False, "hostArg": "unknown probe kind " + str(kind)}


def invoke(client, key, args, mode, limit, options):
    return _dispatch(client, key, args, options or {}, False)


def ainvoke(client, key, args, mode, limit, options):
    return _dispatch(client, key, args, options or {}, True)
`;

/** Write the probe adapter for one config; returns its path. */
export function writePyAdapter(scratch: string, config: PyAdapterConfig, name = "py-probe-adapter.py"): string {
  const path = join(scratch, name);
  writeFileSync(path, ADAPTER_SOURCE.replace("__CONFIG__", () => JSON.stringify(JSON.stringify(config))));
  return path;
}

export interface PyWorkerOptions {
  target?: PyTarget;
  credentials?: Record<string, string>;
  env?: Record<string, string | null>;
  /** Keep the manifest's bindings too (plain host calls beside the probes). Default true. */
  manifestBindings?: boolean;
}

/** A Python host with the probe adapter loaded and every probe bound. */
export async function pyWorker(ctx: RunContext, config: PyAdapterConfig, options: PyWorkerOptions = {}): Promise<WorkerClient> {
  const adapter = writePyAdapter(ctx.scratch, config, `py-probe-${Math.random().toString(16).slice(2, 8)}.py`);
  const bindings: Record<string, OpBinding> = {};
  if (options.manifestBindings !== false) for (const row of ctx.subject.manifest?.operations ?? []) if (row.python) bindings[row.key] = row.python;
  for (const key of Object.keys(config.probes)) bindings[key] = { kind: "adapter" };
  return ctx.worker(options.target ?? "python", {
    adapter,
    bindings,
    ...(options.credentials ? { credentials: options.credentials } : {}),
    ...(options.env ? { env: options.env } : {}),
  });
}

/** Run one probe; the report, the wire it caused, or the host's own failure. */
export async function runProbe(
  worker: WorkerClient,
  key: string,
  args: CallArgs,
  extra: { script?: Script; options?: CallOptions; variant?: "sync" | "async" } = {},
): Promise<{ report?: PyReport; wire: Exchange[]; failure?: string }> {
  const result = await worker.call(key, args, "call", { ...(extra.script ? { script: extra.script } : {}), ...(extra.options ? { options: extra.options } : {}), ...(extra.variant ? { variant: extra.variant } : {}) });
  if (result.outcome.kind === "error") return { wire: result.wire, failure: `${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 300)}` };
  const report = result.outcome.value as PyReport | null;
  if (!report || typeof report !== "object") return { wire: result.wire, failure: "the probe returned nothing" };
  return { report, wire: result.wire };
}

/** Empty call args. */
export const NO_ARGS: CallArgs = { path: {}, query: {}, headers: {}, cookies: {} };

/** The pyright entry of the repo's own node_modules, or undefined. */
export function pyrightScript(): string | undefined {
  const path = join(repoRoot(), "node_modules", "pyright", "index.js");
  return existsSync(path) ? path : undefined;
}

export interface PyrightDiagnostic {
  file: string;
  severity: string;
  message: string;
  rule?: string;
  range?: { start: { line: number } };
}
export interface PyrightResult {
  ran: boolean;
  why?: string;
  json?: { generalDiagnostics?: PyrightDiagnostic[]; typeCompleteness?: { completenessScore: number; exportedSymbolCounts: Record<string, number>; pyTypedPath?: string }; summary?: Record<string, number> };
}

/**
 * Run the repo's pyright inside the Python host's own interpreter (it has the SDK's runtime
 * dependencies), with the package's import root on PYTHONPATH. argv follows --pythonpath.
 */
export async function runPyright(ctx: RunContext, pkg: PyPackage, argv: string[], files: Record<string, string> = {}): Promise<PyrightResult> {
  const script = pyrightScript();
  if (!script) return { ran: false, why: "pyright is not installed in the repo" };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(ctx.scratch, name), text);
  const probe: PyProbe = { kind: "pyright", node: process.execPath, script, cwd: ctx.scratch, argv, pythonPath: pkg.importRoot };
  const worker = await pyWorker(ctx, { probes: { "probe:pyright": probe } }, { manifestBindings: false });
  const { report, failure } = await runProbe(worker, "probe:pyright", NO_ARGS);
  if (failure || !report?.ok) return { ran: false, why: failure ?? String(report?.error ?? "pyright did not run") };
  const stdout = String(report.stdout ?? "");
  try {
    return { ran: true, json: JSON.parse(stdout) as PyrightResult["json"] };
  } catch {
    return { ran: false, why: `pyright printed no JSON: ${stdout.slice(0, 200)} ${String(report.stderr ?? "").slice(0, 200)}` };
  }
}

/** `Type of "x" is "T"` lines pyright prints for reveal_type, keyed by the revealed expression. */
export function revealedTypes(result: PyrightResult): Record<string, string> {
  const out: Record<string, string> = {};
  for (const diagnostic of result.json?.generalDiagnostics ?? []) {
    const match = /^Type of "([^"]+)" is "([\s\S]*)"$/.exec(diagnostic.message);
    if (match) out[match[1]!] = match[2]!;
  }
  return out;
}

/** A script that answers every request on the role's path with the role's own 2xx, after the given steps. */
export function scriptWith(role: RoleBinding, ...steps: Script["steps"]): Script {
  return { steps: [...steps, { match: role.match, respond: [role.ok()] }] };
}

/** A Respond with extra headers on top of the role's error. */
export function errorWith(role: RoleBinding, status: number, headers: Record<string, string>, extra: { requestId?: string; retryAfterS?: number } = {}) {
  const base = role.error(status, extra);
  return { ...base, headers: { ...(base.headers ?? {}), ...headers } };
}

/**
 * A script that answers every list request with the same full first page, which says another page
 * follows (its cursor, its has-more flag). A pager without a loop guard walks it forever.
 */
export function repeatScript(list: RoleBinding, perPage: number): Script | undefined {
  const first = list.pagesScript?.(2, perPage).find((step) => step.id === "page-0");
  if (!first) return undefined;
  return { steps: [{ id: "page-repeated", match: list.match, respond: first.respond }] };
}

/** The continuation value that asks for page `index` (0 based) in the list's own style, as pagesScript builds it. */
export function continuationValue(list: RoleBinding, index: number, perPage: number): string | undefined {
  const pagination = list.pagination;
  if (!pagination) return undefined;
  if (pagination.style === "cursor" && !pagination.cursorPath) return `item-${index - 1}-${perPage - 1}`;
  if (pagination.style === "cursor") return `c${index}`;
  if (pagination.style === "page") return String(index + 1);
  return String(index * perPage);
}

/** The list role's args with the page size set, when the list declares a page-size parameter. */
export function pagedArgs(list: RoleBinding, perPage: number): CallArgs {
  return { ...list.args, query: { ...list.args.query, ...(list.pagination?.limitParam ? { [list.pagination.limitParam]: perPage } : {}) } };
}

/**
 * The create role, or, when it declares no idempotency header, a POST of the same API that does (found
 * by that property, never by name). Built from the kit's model the way roles.ts builds a role; an
 * exemplar without a model gets the plain create role.
 */
/** Build the wheel and sdist with uv into scratch and list their entries; why when it cannot. */
export async function buildDists(ctx: Pick<RunContext, "scratch">, pkg: PyPackage): Promise<{ wheel?: string[]; sdist?: string[]; why?: string }> {
  const project = pyprojectDir(pkg);
  if (!project) return { why: "no pyproject.toml above the package" };
  const source = join(ctx.scratch, "dist-src");
  const out = join(ctx.scratch, "dist-out");
  mkdirSync(out, { recursive: true });
  cpSync(project, source, { recursive: true, filter: (path) => !/[\\/](node_modules|\.git|dist|go|\.venv)$/.test(path) });
  const built = await runProcess("uv", ["build", "--wheel", "--sdist", "--out-dir", out, source], { timeoutMs: 180_000 });
  if (built.exit !== 0) return { why: `uv build failed: ${(built.stderr || built.stdout).split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 200)}` };
  const files = readdirSync(out);
  const list = async (file: string | undefined): Promise<string[] | undefined> => {
    if (!file) return undefined;
    const path = join(out, file);
    const result = file.endsWith(".whl") ? await runProcess("unzip", ["-Z1", path], { timeoutMs: 30_000 }) : await runProcess("tar", ["-tzf", path], { timeoutMs: 30_000 });
    return result.exit === 0 ? result.stdout.split("\n").filter(Boolean) : undefined;
  };
  const wheel = await list(files.find((file) => file.endsWith(".whl")));
  const sdist = await list(files.find((file) => file.endsWith(".tar.gz")));
  return { ...(wheel ? { wheel } : {}), ...(sdist ? { sdist } : {}) };
}

/** Text of a file, or undefined. */
export function readText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Gaps in ms between consecutive requests. */
export function gaps(wire: Exchange[]): number[] {
  return wire.slice(1).map((exchange, index) => Math.round(exchange.startedMs - wire[index]!.startedMs));
}

/** Python that makes every public method of every resource class return a plain dict (a red fixture). */
export const PLAIN_DICTS_PATCH = String.raw`

# bench red fixture: every resource method returns a plain dict, never a model or a page object.
def _bench_plain_dicts():
    import functools as _ft
    import importlib as _il
    import inspect as _insp
    import pkgutil as _pu
    def _plain(result):
        dump = getattr(result, "model_dump", None)
        if callable(dump):
            try:
                return dict(dump(mode="json"))
            except TypeError:
                return dict(dump())
        if isinstance(result, dict):
            return dict(result)
        return result
    def _wrap(fn):
        if _insp.iscoroutinefunction(fn):
            @_ft.wraps(fn)
            async def awrapper(*args, **kwargs):
                return _plain(await fn(*args, **kwargs))
            return awrapper
        @_ft.wraps(fn)
        def wrapper(*args, **kwargs):
            return _plain(fn(*args, **kwargs))
        return wrapper
    _res = _il.import_module(__name__ + ".resources")
    for _info in _pu.iter_modules(_res.__path__):
        _mod = _il.import_module(_res.__name__ + "." + _info.name)
        for _name, _cls in list(vars(_mod).items()):
            if isinstance(_cls, type) and _name.endswith("Resource") and not _name.startswith("_"):
                for _m, _f in list(vars(_cls).items()):
                    if not _m.startswith("_") and _insp.isfunction(_f):
                        setattr(_cls, _m, _wrap(_f))
_bench_plain_dicts()
`;
