// Helpers shared by the Python SDK criteria. The heart is a probe adapter: a Python module the wirekit
// Python host loads beside the SDK. It calls a binding itself and reports what it saw as a value
// (the result's type, attribute access, the exception's class chain, str() and repr(), sleeps the
// SDK asked for, log records), because the host reports an SDK error only by class name and message.
// Nothing here names an operation; callers pass role bindings and the manifest's python bindings.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CallArgs, CallOptions, Exchange, OpBinding, Script, WorkerClient } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import type { RunContext } from "../../core/criterion.js";
import { repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import { synth, type RoleBinding, type Schema } from "../../core/roles.js";
import { pathFits, specOperation, synthSchema, type SpecOperation } from "../../core/spec.js";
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
      /** Keywords passed as they are, beside the binding's (an omitted-field probe passes None, a resume probe its id). */
      extraKwargs?: Record<string, unknown>;
      /** Report to_dict(), to_json(), model_fields_set and repr() of the result. */
      serialize?: boolean;
      /** Report the attribute docstrings of the model classes the call returns (classes of this package only). */
      fieldDocs?: { package: string };
      /** On an error: for each [path, value] leaf of the error body, the attribute chain that reaches it. */
      leaves?: Array<[string, string | number | boolean]>;
      /** On an error: attributes whose plain value equals one of these JSON shapes. */
      bodyShapes?: unknown[];
      /** Record warnings raised during the call. */
      warnings?: boolean;
    }
  /** Find the binding's stream (the method itself, else a sibling named for streams), read it with timestamps. */
  | {
      kind: "stream";
      binding: PyBinding;
      /** Look at sibling methods whose name holds stream or iter when the method itself returns no stream. Default true. */
      siblings?: boolean;
      read?: number;
      /** Stop and close after this many items. */
      closeAfter?: number;
      extraKwargs?: Record<string, unknown>;
      /** Attributes to read off the first item. */
      itemAttrs?: string[];
      /** Report where this value shows on the stream or the client (the last event id). */
      lastIdValue?: string;
    }
  /** Enter client.with_streaming_response.<path>(...) and report the response it yields. */
  | { kind: "streamingResponse"; binding: PyBinding }
  /** A request to a path the API does not declare, through client.get(path, cast_to=object) or client.request("GET", path). */
  | { kind: "generic"; path: string }
  /** Docstring, parameters and deprecation marker of each callable path on the client. */
  | { kind: "docs"; paths: string[][] }
  | { kind: "introspect"; module: string; schemas?: string[]; deep?: boolean }
  | { kind: "exec"; code: string; env?: Record<string, string | null> }
  | { kind: "pyright"; node: string; script: string; cwd: string; argv: string[]; pythonPath: string }
  | { kind: "importtime"; module: string; importRoot: string; runs: number }
  /** Run a file with this environment's interpreter in a fresh process (cwd, args, env on top of the host's). */
  | { kind: "script"; file: string; args?: string[]; cwd: string; pythonPath: string; env?: Record<string, string | null>; timeoutS?: number }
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
  access?: Array<{ path: Array<string | number>; ok: boolean; type?: string; error?: string; value?: unknown }>;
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
import ast
import asyncio
import builtins
import collections.abc
import importlib
import inspect
import json
import logging
import os
import re
import subprocess
import sys
import textwrap
import threading
import time
import typing
import warnings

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


_HTTP_LIBRARIES = ("httpx2", "httpx")


def _http_library(module):
    """The httpx-family module the SDK itself imports (openai-python 3.54 imports httpx2, a Lockstep kit httpx)."""
    top = module.__name__.split(".")[0]
    for name, mod in list(sys.modules.items()):
        if mod is None or not (name == top or name.startswith(top + ".")):
            continue
        try:
            values = list(vars(mod).values())
        except Exception:
            continue
        for value in values:
            if inspect.ismodule(value) and value.__name__.split(".")[0] in _HTTP_LIBRARIES:
                return sys.modules[value.__name__.split(".")[0]]
    import httpx
    return httpx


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
            httpx = _http_library(module)
            USER_HTTP["lib"] = httpx.__name__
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
# Settings an SDK may take per request through a derived client (openai-python documents
# client.with_options(max_retries=...).<resource>.<method>(...) as its per-request form).
_DERIVABLE = ("max_retries", "timeout")


def _options(fn, kwargs, options, missing_values=None):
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
        converted = value / 1000.0 if key == "timeoutMs" else value
        if name in params or open_kwargs:
            kwargs[name] = converted
        else:
            missing.append(name)
            if missing_values is not None:
                missing_values[name] = converted
    return missing


def _derived_call(client, path, kwargs, options):
    """The method and the options it could not take, trying the client's with_options for those that are derivable."""
    fn = _walk(client, path)
    values = {}
    missing = _options(fn, kwargs, options, values)
    derivable = {name: values[name] for name in missing if name in _DERIVABLE}
    derive = getattr(client, "with_options", None)
    if derivable and callable(derive):
        try:
            derived = derive(**derivable)
        except Exception:
            derived = None
        target = _walk(derived, path) if derived is not None else None
        if callable(target):
            return target, [name for name in missing if name not in derivable], "with_options"
    return fn, missing, None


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
    for name, value in (probe.get("extraKwargs") or {}).items():
        kwargs[name] = value
    fn, missing, via = _derived_call(client, path, kwargs, options)
    report = {"missingOptions": missing}
    if via:
        report["optionsVia"] = via
    first = len(SLEEPS)
    capture = None
    root = logging.getLogger()
    old_level = root.level
    if probe.get("logs"):
        capture = _Capture()
        root.addHandler(capture)
        if not probe.get("logsKeepLevel"):
            root.setLevel(logging.DEBUG)
    caught = None
    recorded = []
    if probe.get("warnings"):
        caught = warnings.catch_warnings(record=True)
        recorded = caught.__enter__()
        warnings.simplefilter("always")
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
                if current is None or isinstance(current, (bool, int, float, str)):
                    entry["value"] = current if not isinstance(current, str) else current[:500]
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
        if probe.get("serialize"):
            report["serialize"] = _serialize(value)
        if probe.get("fieldDocs"):
            report["fieldDocs"] = _field_docs(value, fn, probe["fieldDocs"])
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
        if probe.get("leaves"):
            report["leafHits"] = _leaf_search(error, probe["leaves"])
            report["bodyHolders"] = _body_holders(error, probe.get("bodyShapes") or [])
    finally:
        if caught is not None:
            caught.__exit__(None, None, None)
            report["warnings"] = [w.category.__name__ + ": " + str(w.message)[:300] for w in recorded]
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


def _norm_name(text):
    """A class or schema name compared the PEP 8 way: case and separators ignored (AdminApiKey is AdminAPIKey)."""
    return re.sub(r"[^a-z0-9]", "", str(text).lower())


def _load_types(name):
    """Import every module of the package's types subpackage, which a lazy package loads only on use."""
    import pkgutil
    try:
        types_pkg = importlib.import_module(name + ".types")
    except Exception:
        return 0
    count = 0
    for info in pkgutil.walk_packages(getattr(types_pkg, "__path__", []), types_pkg.__name__ + "."):
        if count >= 5000:
            break
        try:
            importlib.import_module(info.name)
            count += 1
        except Exception:
            pass
    return count


def _introspect(probe):
    name = probe["module"]
    module = sys.modules.get(name) or importlib.import_module(name)
    loaded_types = _load_types(name) if probe.get("deep") else 0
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
    by_norm = {}
    if probe.get("deep"):
        for entry in classes.values():
            by_norm.setdefault(_norm_name(entry["name"]), entry)
    for schema in probe.get("schemas") or []:
        found = None
        for holder in (module, types_module):
            value = getattr(holder, schema, None) if holder is not None else None
            if isinstance(value, type):
                found = {"where": holder.__name__, "kind": _fields_of(value)[0], "how": "exact"}
                break
        if found is None and probe.get("deep"):
            entry = by_norm.get(_norm_name(schema))
            if entry is not None:
                found = {"where": entry["module"], "kind": entry["kind"], "how": "name " + entry["name"]}
        schemas[schema] = found
    return {
        "loadedTypes": loaded_types,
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
    stdout = done.stdout
    # --verifytypes lists every symbol; on a large package that is many MB. Keep the counts and the
    # diagnostics, drop the per-symbol list, so the report is whole JSON (a tail of it is not).
    try:
        parsed = json.loads(stdout)
        completeness = parsed.get("typeCompleteness") if isinstance(parsed, dict) else None
        if isinstance(completeness, dict) and isinstance(completeness.get("symbols"), list):
            completeness["symbolCount"] = len(completeness["symbols"])
            completeness["unknownSymbols"] = [s.get("name") for s in completeness["symbols"] if isinstance(s, dict) and s.get("isExported") and s.get("category") != "module" and s.get("isTypeKnown") is False][:50]
            del completeness["symbols"]
        if isinstance(parsed, dict) and isinstance(parsed.get("generalDiagnostics"), list):
            parsed["generalDiagnostics"] = parsed["generalDiagnostics"][:2000]
        stdout = json.dumps(parsed)
    except Exception:
        stdout = stdout[-4000000:]
    return {"ok": True, "exit": done.returncode, "stdout": stdout, "stderr": done.stderr[-4000:], "python": sys.version.split()[0]}


def _script(probe):
    """Run a project file in a fresh interpreter of this environment, the way a CI step runs it."""
    env = dict(os.environ)
    env["PYTHONPATH"] = probe["pythonPath"]
    for key, value in (probe.get("env") or {}).items():
        if value is None:
            env.pop(key, None)
        else:
            env[key] = value
    started = time.monotonic()
    try:
        done = subprocess.run([sys.executable, probe["file"]] + list(probe.get("args") or []), cwd=probe["cwd"], env=env, capture_output=True, text=True, timeout=float(probe.get("timeoutS", 60)))
    except Exception as error:
        return {"ok": True, "exit": None, "error": type(error).__name__ + ": " + str(error)[:300]}
    return {"ok": True, "exit": done.returncode, "stderr": done.stderr[-1500:], "ms": int((time.monotonic() - started) * 1000)}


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


_SCALARS = (bool, int, float, str)


def _public_attrs(node, cap=120):
    try:
        names = [name for name in dir(node) if not name.startswith("_")]
    except Exception:
        return []
    return names[:cap]


def _same_scalar(value, wanted):
    return isinstance(value, _SCALARS) and type(value) is type(wanted) and value == wanted


def _leaf_search(root, leaves, depth=3):
    """For each [path, value]: an attribute chain from root (no mapping subscripts) whose value equals it."""
    hits = []
    for path, wanted in leaves:
        found = None
        frontier = [((), root)]
        seen = set()
        for _level in range(depth):
            following = []
            for chain, node in frontier:
                if id(node) in seen:
                    continue
                seen.add(id(node))
                for name in _public_attrs(node):
                    try:
                        value = getattr(node, name)
                    except Exception:
                        continue
                    if _same_scalar(value, wanted):
                        found = chain + (name,)
                        break
                    if value is None or isinstance(value, _SCALARS) or isinstance(value, (bytes, bytearray, collections.abc.Mapping, list, tuple, set, frozenset)):
                        continue
                    if callable(value) or isinstance(value, type) or inspect.ismodule(value):
                        continue
                    following.append((chain + (name,), value))
                if found:
                    break
            if found:
                break
            frontier = following[:200]
        hits.append({"path": path, "via": ".".join(found) if found else None})
    return hits


def _body_holders(root, shapes):
    """Attributes of root whose plain value equals one of the given JSON shapes (the body, or an object in it)."""
    out = []
    for name in _public_attrs(root):
        try:
            value = getattr(root, name)
        except Exception:
            continue
        if callable(value) or value is None or isinstance(value, _SCALARS):
            continue
        plain = _plain(value)
        for index, shape in enumerate(shapes):
            if plain == shape:
                out.append({"attr": name, "shape": index, "mapping": isinstance(value, collections.abc.Mapping)})
    return out


def _public_path(cls):
    """The shortest public module attribute (no underscore segment) that holds cls, among the modules loaded."""
    module = getattr(cls, "__module__", "") or ""
    top = module.split(".")[0]
    found = []
    for key, mod in list(sys.modules.items()):
        if mod is None or not (key == top or key.startswith(top + ".")):
            continue
        if any(part.startswith("_") for part in key.split(".")):
            continue
        try:
            items = list(vars(mod).items())
        except Exception:
            continue
        for attr, value in items:
            if value is cls and not attr.startswith("_"):
                found.append(key + "." + attr)
    return min(found, key=lambda path: (path.count("."), len(path))) if found else None


def _class_info(cls):
    return {"name": cls.__name__, "module": getattr(cls, "__module__", ""), "publicPath": _public_path(cls)}


def _serialize(value):
    out = {"type": type(value).__name__}
    for name in ("to_dict", "to_json"):
        fn = getattr(value, name, None)
        if not callable(fn):
            out[name] = None
            continue
        try:
            produced = fn()
        except Exception as error:
            out[name] = {"error": type(error).__name__ + ": " + str(error)[:200]}
            continue
        if name == "to_json":
            try:
                out[name] = {"type": type(produced).__name__, "parsed": json.loads(produced)}
            except Exception:
                out[name] = {"type": type(produced).__name__, "parsed": None}
        else:
            out[name] = {"type": type(produced).__name__, "plain": _plain(produced), "isDict": isinstance(produced, dict)}
    fields_set = getattr(value, "model_fields_set", None)
    out["model_fields_set"] = sorted(str(item) for item in fields_set) if isinstance(fields_set, (set, frozenset)) else None
    try:
        full = repr(value)
    except Exception:
        full = ""
    out["repr"] = full[:3000]
    out["reprLen"] = len(full)
    return out


def _flatten_types(hint, depth=0):
    if hint is None or depth > 5:
        return []
    if isinstance(hint, type):
        return [hint]
    out = []
    for arg in getattr(hint, "__args__", None) or ():
        out.extend(_flatten_types(arg, depth + 1))
    return out


def _class_field_docs(cls):
    try:
        source = textwrap.dedent(inspect.getsource(cls))
        tree = ast.parse(source)
    except Exception as error:
        return {"name": cls.__name__, "module": cls.__module__, "error": type(error).__name__}
    node = next((item for item in tree.body if isinstance(item, ast.ClassDef)), None)
    if node is None:
        return {"name": cls.__name__, "module": cls.__module__, "error": "no class body"}
    fields = []
    documented = []
    body = node.body
    for index, stmt in enumerate(body):
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
            annotation = ast.unparse(stmt.annotation) if hasattr(ast, "unparse") else ""
            if annotation.startswith("ClassVar") or annotation.startswith("typing.ClassVar"):
                continue
            fields.append(stmt.target.id)
            following = body[index + 1] if index + 1 < len(body) else None
            if isinstance(following, ast.Expr) and isinstance(getattr(following, "value", None), ast.Constant) and isinstance(following.value.value, str) and following.value.value.strip():
                documented.append(stmt.target.id)
    return {"name": cls.__name__, "module": cls.__module__, "fields": fields, "documented": documented}


def _field_docs(value, fn, spec):
    top = spec.get("package") or ""
    classes = []

    def add(cls):
        if isinstance(cls, type) and cls not in classes and (getattr(cls, "__module__", "") or "").split(".")[0] == top:
            classes.append(cls)

    if value is not None and not isinstance(value, (dict, list, tuple, str, int, float, bool)):
        add(type(value))
    try:
        returned = typing.get_type_hints(fn).get("return")
    except Exception:
        returned = None
    for cls in _flatten_types(returned):
        add(cls)
    for cls in list(classes):
        try:
            hints = typing.get_type_hints(cls)
        except Exception:
            hints = getattr(cls, "__annotations__", {}) or {}
        for hint in hints.values():
            for inner in _flatten_types(hint):
                add(inner)
    return [_class_field_docs(cls) for cls in classes[:30]]


def _doc_of(func):
    """The docstring an editor shows: the function's own, else its first @overload's (an overloaded method
    such as openai-python's chat.completions.create documents its overloads, not the implementation)."""
    doc = inspect.getdoc(func) or ""
    if doc:
        return doc
    for name in ("typing_extensions", "typing"):
        try:
            module = importlib.import_module(name)
        except Exception:
            continue
        getter = getattr(module, "get_overloads", None)
        if not callable(getter):
            continue
        try:
            overloads = getter(func)
        except Exception:
            overloads = []
        for overload in overloads:
            found = inspect.getdoc(overload) or ""
            if found:
                return found
    return ""


def _docs(probe, client):
    methods = []
    for path in probe.get("paths") or []:
        fn = _walk(client, path)
        if not callable(fn):
            methods.append({"path": path, "ok": False})
            continue
        try:
            params = inspect.signature(fn).parameters
        except (TypeError, ValueError):
            params = {}
        func = getattr(fn, "__func__", fn)
        methods.append({
            "path": path,
            "ok": True,
            "doc": _doc_of(func),
            "params": [{"name": p.name, "kind": str(p.kind), "default": p.default is not inspect.Parameter.empty} for p in params.values()],
            "deprecated": getattr(func, "__deprecated__", None) is not None,
        })
    return {"ok": True, "methods": methods}


def _streamlike(value):
    if value is None or isinstance(value, (str, bytes, bytearray, collections.abc.Mapping, list, tuple, set, frozenset)):
        return False
    if _is_model_iter(value):
        return False
    return hasattr(value, "__aiter__") or hasattr(value, "__next__") or hasattr(value, "__iter__")


def _find_value(holders, wanted):
    for label, node in holders:
        for name in _public_attrs(node):
            try:
                value = getattr(node, name)
            except Exception:
                continue
            if _same_scalar(value, wanted):
                return label + "." + name
    return None


async def _consume(probe, client, stream, path, started, tried):
    out = {
        "ok": True,
        "streamFound": True,
        "entry": path,
        "tried": tried,
        "streamClass": _class_info(type(stream)),
        "hasClose": callable(getattr(stream, "close", None)) or callable(getattr(stream, "aclose", None)),
        "hasEnter": hasattr(stream, "__enter__") and hasattr(stream, "__exit__"),
        "hasAsyncEnter": hasattr(stream, "__aenter__") and hasattr(stream, "__aexit__"),
        "returnedMs": int((time.monotonic() - started) * 1000),
    }
    times = []
    items = []
    cap = int(probe.get("read") or 10)
    close_after = probe.get("closeAfter")
    # The documented use is "with stream as events: for event in events"; a stream that is also a
    # context manager is entered first (a Lockstep _SseStream opens its response on enter).
    entered = None
    source = stream
    try:
        if out["hasAsyncEnter"] and hasattr(stream, "__aiter__"):
            source = await stream.__aenter__()
            entered = "async"
        elif out["hasEnter"]:
            source = stream.__enter__()
            entered = "sync"
    except BaseException as error:
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        out["enterError"] = _describe_error(error)
    if source is None:
        source = stream
    try:
        if hasattr(source, "__aiter__"):
            iterator = source.__aiter__()
            while len(items) < cap:
                try:
                    item = await iterator.__anext__()
                except StopAsyncIteration:
                    break
                times.append(int((time.monotonic() - started) * 1000))
                items.append(item)
                if close_after and len(items) >= close_after:
                    break
        else:
            iterator = iter(source)
            while len(items) < cap:
                try:
                    item = next(iterator)
                except StopIteration:
                    break
                times.append(int((time.monotonic() - started) * 1000))
                items.append(item)
                if close_after and len(items) >= close_after:
                    break
    except BaseException as error:
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        out["error"] = _describe_error(error)
    closing = time.monotonic()
    closer = getattr(source, "aclose", None) if hasattr(source, "__aiter__") and callable(getattr(source, "aclose", None)) else getattr(source, "close", None)
    if callable(closer):
        try:
            produced = closer()
            if inspect.isawaitable(produced):
                await produced
            out["closed"] = True
        except Exception as error:
            out["closeError"] = type(error).__name__ + ": " + str(error)[:200]
    out["closeMs"] = int((time.monotonic() - closing) * 1000)
    try:
        if entered == "async":
            await stream.__aexit__(None, None, None)
        elif entered == "sync":
            stream.__exit__(None, None, None)
    except Exception as error:
        out["exitError"] = type(error).__name__ + ": " + str(error)[:200]
    out["times"] = times
    out["items"] = [_plain(item) for item in items]
    out["itemClasses"] = [_class_info(type(item)) for item in items[:3]]
    access = []
    for attr in probe.get("itemAttrs") or []:
        if not items:
            break
        try:
            got = getattr(items[0], attr)
            access.append({"attr": attr, "ok": True, "type": type(got).__name__})
        except Exception as error:
            access.append({"attr": attr, "ok": False, "error": type(error).__name__})
    out["itemAccess"] = access
    wanted = probe.get("lastIdValue")
    if wanted:
        out["lastIdOn"] = _find_value([("stream", stream), ("client", client)], wanted)
    return out


async def _stream(probe, client, args, options, is_async):
    binding = probe["binding"]
    base = list((binding.get("asyncPath") or binding["path"]) if is_async else binding["path"])
    resource = _walk(client, base[:-1]) if len(base) > 1 else client
    siblings = []
    if probe.get("siblings", True) and resource is not None:
        names = [name for name in _public_attrs(resource) if name != base[-1] and re.search("stream|iter", name)]
        names.sort(key=lambda name: (0 if "stream" in name else 1, name))
        siblings = [base[:-1] + [name] for name in names]
    try:
        kwargs = _kwargs(binding, args)
    except LookupError as error:
        return {"ok": False, "hostArg": str(error)}
    for name, value in (probe.get("extraKwargs") or {}).items():
        kwargs[name] = value
    tried = []
    for path in [base] + siblings:
        fn = _walk(client, path)
        if not callable(fn):
            continue
        call_kwargs = dict(kwargs)
        _options(fn, call_kwargs, options)
        try:
            params = inspect.signature(fn).parameters
        except (TypeError, ValueError):
            params = {}
        resume = [name for name in params if re.search("last.?event.?id|resume", name, re.I)]
        started = time.monotonic()
        try:
            value = fn(**call_kwargs)
            if inspect.isawaitable(value):
                value = await value
        except BaseException as error:
            if isinstance(error, (KeyboardInterrupt, SystemExit)):
                raise
            tried.append({"path": path, "raised": type(error).__name__ + ": " + str(error)[:200]})
            continue
        if not _streamlike(value):
            tried.append({"path": path, "returned": type(value).__name__, "ms": int((time.monotonic() - started) * 1000)})
            continue
        out = await _consume(probe, client, value, path, started, tried)
        out["resumeKwargs"] = resume
        return out
    return {"ok": True, "streamFound": False, "tried": tried}


async def _streaming_response(probe, client, args, is_async):
    binding = probe["binding"]
    path = list((binding.get("asyncPath") or binding["path"]) if is_async else binding["path"])
    root = getattr(client, "with_streaming_response", None)
    fn = _walk(root, path) if root is not None else None
    if not callable(fn):
        return {"ok": True, "present": False}
    try:
        kwargs = _kwargs(binding, args)
    except LookupError as error:
        return {"ok": False, "hostArg": str(error)}
    try:
        manager = fn(**kwargs)
        if inspect.isawaitable(manager) and not hasattr(manager, "__aenter__"):
            manager = await manager
        if hasattr(manager, "__aenter__"):
            async with manager as response:
                status = getattr(response, "status_code", None)
                kind = type(response).__name__
        else:
            with manager as response:
                status = getattr(response, "status_code", None)
                kind = type(response).__name__
        return {"ok": True, "present": True, "status": status if isinstance(status, int) else None, "type": kind}
    except BaseException as error:
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        report = _describe_error(error)
        report["present"] = True
        return report


def _generic(probe, client):
    path = probe["path"]
    attempts = []
    for name in ("get", "request"):
        fn = getattr(client, name, None)
        if not callable(fn):
            continue
        try:
            params = inspect.signature(fn).parameters
        except (TypeError, ValueError):
            params = {}
        try:
            if name == "get":
                value = fn(path, cast_to=object) if "cast_to" in params else fn(path)
            else:
                value = fn("GET", path)
            return {"ok": True, "via": name, "type": type(value).__name__}
        except BaseException as error:
            if isinstance(error, (KeyboardInterrupt, SystemExit)):
                raise
            attempts.append(name + ": " + type(error).__name__ + ": " + str(error)[:160])
    return {"ok": True, "via": None, "attempts": attempts}


async def _dispatch(client, key, args, options, is_async):
    probe = PROBES.get(key)
    if probe is None:
        return {"ok": False, "hostArg": "no probe " + key}
    kind = probe["kind"]
    if kind == "call":
        return await _call(probe, client, args, options, is_async)
    if kind == "stream":
        return await _stream(probe, client, args, options, is_async)
    if kind == "streamingResponse":
        return await _streaming_response(probe, client, args, is_async)
    if kind == "generic":
        return _generic(probe, client)
    if kind == "docs":
        return _docs(probe, client)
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
    if kind == "script":
        return _script(probe)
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
        out["lib"] = USER_HTTP.get("lib")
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
  /** Extra keyword options for the client constructor (validate=True), merged over the host's own. */
  clientOptions?: Record<string, unknown>;
}

/** A Python host with the probe adapter loaded and every probe bound. */
export async function pyWorker(ctx: RunContext, config: PyAdapterConfig, options: PyWorkerOptions = {}): Promise<WorkerClient> {
  const adapter = writePyAdapter(ctx.scratch, config, `py-probe-${Math.random().toString(16).slice(2, 8)}.py`);
  const bindings: Record<string, OpBinding> = {};
  if (options.manifestBindings !== false) for (const row of ctx.subject.manifest?.operations ?? []) if (row.python) bindings[row.key] = row.python;
  for (const key of Object.keys(config.probes)) bindings[key] = { kind: "adapter" };
  const base = options.clientOptions ? (ctx as OwnedRunContext).loadSpec(options.target ?? "python") : undefined;
  return ctx.worker(options.target ?? "python", {
    adapter,
    bindings,
    ...(base ? { client: { ...(base.client ?? {}), options: { ...(base.client?.options ?? {}), ...options.clientOptions } } } : {}),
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

/**
 * The unpacked wheel a published exemplar is (its import root holds `<dist>-<version>.dist-info`): the
 * METADATA headers, the long description PyPI renders (the README), and the RECORD entries (the wheel's
 * files). Undefined for a source tree such as a Lockstep kit, which has a pyproject.toml instead.
 */
export interface WheelInfo {
  distInfo: string;
  headers: Record<string, string[]>;
  description: string;
  entries: string[];
}

export function wheelOf(pkg: PyPackage): WheelInfo | undefined {
  if (!existsSync(pkg.importRoot)) return undefined;
  const top = pkg.module.split(".")[0]!.toLowerCase();
  const infos = readdirSync(pkg.importRoot).filter((name) => name.endsWith(".dist-info"));
  const normal = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "_");
  const distInfo = infos.find((name) => normal(name).startsWith(`${normal(top)}_`)) ?? (infos.length === 1 ? infos[0] : undefined);
  if (!distInfo) return undefined;
  const metadata = readText(join(pkg.importRoot, distInfo, "METADATA"));
  if (!metadata) return undefined;
  const split = metadata.search(/\r?\n\r?\n/);
  const head = split >= 0 ? metadata.slice(0, split) : metadata;
  const headers: Record<string, string[]> = {};
  for (const line of head.split(/\r?\n/)) {
    const match = /^([A-Za-z][A-Za-z0-9-]*):\s?(.*)$/.exec(line);
    if (match) (headers[match[1]!] ??= []).push(match[2]!);
  }
  const description = split >= 0 ? metadata.slice(split).replace(/^\s+/, "") : "";
  const record = readText(join(pkg.importRoot, distInfo, "RECORD")) ?? "";
  const entries = record.split(/\r?\n/).map((line) => line.split(",")[0]!).filter(Boolean);
  return { distInfo, headers, description, entries };
}

/** The one header value of a wheel's METADATA, or undefined. */
export function wheelHeader(wheel: WheelInfo, name: string): string | undefined {
  return wheel.headers[name]?.[0];
}

/** The note for a row whose rule lives in the SDK's source repo, on a subject that is only its published wheel. */
export const WHEEL_ONLY = "the subject is the published wheel; the SDK's tests, CI files, samples and CHANGELOG live in its source repository, which the exemplar lock does not pin (pin the sdist or the repo commit)";

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Follow local $refs in the spec document. */
export function specDeref(root: unknown, node: unknown): unknown {
  let current = node;
  for (let hop = 0; hop < 16 && isJson(current) && typeof current.$ref === "string"; hop += 1) {
    const ref = current.$ref as string;
    if (!ref.startsWith("#/")) return undefined;
    let next: unknown = root;
    for (const raw of ref.slice(2).split("/")) next = isJson(next) ? next[raw.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
    current = next;
  }
  return current;
}

/** The raw operation object of the spec for a role (bench's own reading of the spec file), or undefined. */
export function rawSpecOperation(ctx: Pick<RunContext, "spec">, role: RoleBinding | undefined): Json | undefined {
  const model = ctx.spec();
  const op = role?.spec;
  if (!model || !op || !isJson(model.root)) return undefined;
  const paths = model.root.paths;
  const item = isJson(paths) ? specDeref(model.root, paths[op.path]) : undefined;
  const raw = isJson(item) ? specDeref(model.root, item[op.method.toLowerCase()]) : undefined;
  return isJson(raw) ? raw : undefined;
}

/** Every raw operation of the spec with its key ("GET /v1/x"), for rows that look for a property across the API. */
export function rawSpecOperations(ctx: Pick<RunContext, "spec">): Array<{ key: string; method: string; path: string; op: Json; pathItem: Json }> {
  const model = ctx.spec();
  if (!model || !isJson(model.root) || !isJson(model.root.paths)) return [];
  const out: Array<{ key: string; method: string; path: string; op: Json; pathItem: Json }> = [];
  for (const [path, rawItem] of Object.entries(model.root.paths)) {
    const item = specDeref(model.root, rawItem);
    if (!isJson(item)) continue;
    for (const method of ["get", "put", "post", "delete", "patch"]) {
      const op = specDeref(model.root, item[method]);
      if (isJson(op)) out.push({ key: `${method.toUpperCase()} ${path}`, method: method.toUpperCase(), path, op, pathItem: item });
    }
  }
  return out;
}

/** The error statuses (4xx and 5xx, not default) an operation documents. */
export function documentedErrorStatuses(op: Json | undefined): number[] {
  const responses = op && isJson(op.responses) ? op.responses : {};
  return Object.keys(responses).filter((code) => /^[45]\d\d$/.test(code)).map(Number).sort((a, b) => a - b);
}

/** The parameters of an operation (path-item level and operation level), refs resolved. */
export function rawParams(root: unknown, pathItem: Json | undefined, op: Json): Json[] {
  const list = [...(Array.isArray(pathItem?.parameters) ? pathItem!.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])];
  return list.map((entry) => specDeref(root, entry)).filter(isJson);
}

/** A schema's properties, refs and allOf members resolved one level. */
export function schemaProperties(root: unknown, schema: unknown): { properties: Record<string, Json>; required: string[] } {
  const node = specDeref(root, schema);
  const out: { properties: Record<string, Json>; required: string[] } = { properties: {}, required: [] };
  if (!isJson(node)) return out;
  for (const member of Array.isArray(node.allOf) ? node.allOf : []) {
    const inner = schemaProperties(root, member);
    Object.assign(out.properties, inner.properties);
    out.required.push(...inner.required);
  }
  if (isJson(node.properties)) for (const [name, value] of Object.entries(node.properties)) {
    const resolved = specDeref(root, value);
    if (isJson(resolved)) out.properties[name] = resolved;
  }
  if (Array.isArray(node.required)) out.required.push(...node.required.filter((name): name is string => typeof name === "string"));
  return out;
}

/** The first JSON request body schema of an operation. */
export function rawBodySchema(root: unknown, op: Json): unknown {
  const body = specDeref(root, op.requestBody);
  const content = isJson(body) && isJson(body.content) ? body.content : undefined;
  const type = content ? Object.keys(content).find((name) => /json/i.test(name)) : undefined;
  const media = type && content ? content[type] : undefined;
  return isJson(media) ? media.schema : undefined;
}

/**
 * The spec's own operation (bench's reading of the spec file, never the subject's model) for a role or
 * an operation key: the role's spec reading first, else the key. Undefined when no spec is pinned.
 */
export function specOpOf(ctx: Pick<RunContext, "spec">, roleOrKey: RoleBinding | string | undefined): SpecOperation | undefined {
  const model = ctx.spec();
  if (!model || roleOrKey === undefined) return undefined;
  if (typeof roleOrKey !== "string" && roleOrKey.spec) return roleOrKey.spec;
  return specOperation(model, typeof roleOrKey === "string" ? roleOrKey : roleOrKey.opKey);
}

/** The first property of an object schema (refs and allOf resolved) that passes test and is a Python identifier. */
export function specField(root: unknown, schema: unknown, test: (node: Json) => boolean): { name: string; node: Json } | undefined {
  const { properties } = schemaProperties(root, schema);
  for (const [name, node] of Object.entries(properties)) if (/^[a-z_][a-z0-9_]*$/i.test(name) && test(node)) return { name, node };
  return undefined;
}

/** A schema node's JSON type names ("string", or ["string", "null"] in OpenAPI 3.1). */
export function schemaTypes(node: Json): string[] {
  return Array.isArray(node.type) ? node.type.filter((entry): entry is string => typeof entry === "string") : typeof node.type === "string" ? [node.type] : [];
}

/** The schema of the first 2xx JSON response. */
export function rawSuccessSchema(root: unknown, op: Json): unknown {
  const responses = isJson(op.responses) ? op.responses : {};
  const code = Object.keys(responses).filter((key) => /^2\d\d$/.test(key)).sort()[0];
  const response = code ? specDeref(root, responses[code]) : undefined;
  const content = isJson(response) && isJson(response.content) ? response.content : undefined;
  const type = content ? Object.keys(content).find((name) => /json/i.test(name)) : undefined;
  const media = type && content ? content[type] : undefined;
  return isJson(media) ? media.schema : undefined;
}

/** The Python methods the manifest binds, one per operation key, with the binding. */
export function boundMethods(subject: Subject): Array<{ key: string; binding: PyBinding }> {
  const out: Array<{ key: string; binding: PyBinding }> = [];
  for (const row of subject.manifest?.operations ?? []) if (row.python?.kind === "python") out.push({ key: row.key, binding: row.python });
  return out;
}

/** What the docs probe reports for one method. */
export interface PyMethodDoc {
  path: string[];
  ok: boolean;
  doc?: string;
  params?: Array<{ name: string; kind: string; default: boolean }>;
  deprecated?: boolean;
}

/** Docstrings and parameters of the bound methods, read on the loaded client. */
export async function methodDocs(ctx: RunContext, paths: string[][]): Promise<{ methods?: PyMethodDoc[]; failure?: string }> {
  const worker = await pyWorker(ctx, { probes: { "probe:docs": { kind: "docs", paths } } }, { env: NO_EGRESS_LOCAL, manifestBindings: false });
  const { report, failure } = await runProbe(worker, "probe:docs", NO_ARGS);
  if (!report?.ok) return { failure: failure ?? String(report?.hostArg ?? "the docs probe did not run") };
  return { methods: report.methods as PyMethodDoc[] };
}

/** The same refusing proxies as auth.ts NO_EGRESS (kept here so support.ts does not import a criterion file). */
export const NO_EGRESS_LOCAL: Record<string, string> = {
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  ALL_PROXY: "http://127.0.0.1:9",
  http_proxy: "http://127.0.0.1:9",
  https_proxy: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  no_proxy: "127.0.0.1,localhost",
};

/** The section of a Google or NumPy style docstring that starts with one of these headings, up to the next heading. */
export function docSection(doc: string, names: RegExp): string | undefined {
  const lines = doc.split("\n");
  const heading = (line: string) => /^\s*([A-Z][A-Za-z ]{1,30}):\s*(\S.*)?$/.exec(line) ?? /^\s*([A-Z][A-Za-z ]{1,30})\s*$/.exec(line);
  const start = lines.findIndex((line) => {
    const match = heading(line);
    return Boolean(match && names.test(match[1]!.trim()));
  });
  if (start < 0) return undefined;
  const out: string[] = [lines[start]!.replace(/^\s*[A-Za-z ]+:\s*/, "")];
  for (const line of lines.slice(start + 1)) {
    const match = heading(line);
    if (match && /^(Args|Arguments|Parameters|Params|Returns|Return|Yields|Raises|Exceptions|Example|Examples|Notes?|Attributes|See Also|Warning|Deprecated)$/i.test(match[1]!.trim()) && !/^\s{4,}/.test(line)) break;
    if (/^-{3,}\s*$/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n");
}

/** The JSON body of a Respond, or undefined. */
export function respondJson(respond: { body?: unknown }): unknown {
  const body = respond.body as { json?: unknown } | undefined;
  return body && typeof body === "object" && "json" in body ? body.json : undefined;
}

/** The schema of the first 2xx text/event-stream response of a raw spec operation. */
function rawEventSchema(root: unknown, op: Json): unknown {
  const responses = isJson(op.responses) ? op.responses : {};
  const code = Object.keys(responses).filter((key) => /^2\d\d$/.test(key)).sort()[0];
  const response = code ? specDeref(root, responses[code]) : undefined;
  const content = isJson(response) && isJson(response.content) ? response.content : undefined;
  const media = content ? content["text/event-stream"] : undefined;
  return isJson(media) ? media.schema : undefined;
}

/**
 * Script steps that answer, in the spec's own response shape, the requests of a run that met bench's
 * empty fallback (stepIndex -1): code bench did not write (a README block, a sample file) may call an
 * operation no role covers, and an empty body then fails it for a reason that is bench's, not the
 * SDK's. Each such request is matched to the spec operation of its method and path and gets one 2xx
 * answer synthesized from that operation's success schema. An operation whose 2xx response also
 * declares text/event-stream answers a request whose body asks for a stream ("stream": true) with two
 * events of that schema. `unanswered` lists the requests the spec has no operation or no JSON success
 * schema for; no pinned spec leaves every request unanswered.
 */
export function specAnswerSteps(ctx: Pick<RunContext, "spec">, wire: Exchange[]): { steps: Script["steps"]; unanswered: string[] } {
  const model = ctx.spec();
  const raw = model ? rawSpecOperations(ctx) : [];
  const steps: Script["steps"] = [];
  const unanswered: string[] = [];
  const seen = new Set<string>();
  for (const exchange of wire) {
    if (exchange.stepIndex !== -1) continue;
    const { method, path } = exchange.request;
    const id = `${method} ${path}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const op = model?.operations.find((candidate) => candidate.method === method && pathFits(candidate.path, path, model.basePaths));
    if (!model || !op || op.success?.schema === undefined) {
      unanswered.push(id);
      continue;
    }
    const match = { method, pathPattern: "^" + path.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&") + "$" };
    const rawOp = raw.find((entry) => entry.method.toUpperCase() === op.method && entry.path === op.path)?.op;
    const eventSchema = rawOp ? rawEventSchema(model.root, rawOp) : undefined;
    if (eventSchema !== undefined) {
      const data = JSON.stringify(synth(synthSchema(model.root, eventSchema) as Schema, {}));
      for (const needle of ['"stream":true', '"stream": true']) steps.push({ match: { ...match, bodyContains: needle }, respond: [{ status: op.success.status, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" }, body: { sse: [{ data }, { data }] } }] });
    }
    steps.push({ match, respond: [{ status: op.success.status, headers: { "content-type": "application/json" }, body: { json: synth(synthSchema(model.root, op.success.schema) as Schema, {}) } }] });
  }
  return { steps, unanswered };
}

/**
 * A binding for one operation the subject binds, built from the spec alone: path arguments
 * synthesized from the spec's parameters, a 2xx answer synthesized from its success schema, a match
 * on its method and path. `like` lends its error shape. For a row that needs an operation with a
 * property (a date field, a deprecation) that no role of an exemplar's roles.json happens to have,
 * while the exemplar's bindings.json binds one. Undefined when the spec has no such operation.
 */
export function specBoundBinding(ctx: Pick<RunContext, "spec">, key: string, like: RoleBinding): RoleBinding | undefined {
  const model = ctx.spec();
  const op = model ? specOperation(model, key.split("#")[0]!) : undefined;
  if (!model || !op) return undefined;
  const path: Record<string, string> = {};
  for (const param of op.params.filter((entry) => entry.in === "path")) {
    const value = synth(synthSchema(model.root, param.schema) as Schema, {}, 0, param.name);
    path[param.name] = typeof value === "string" && value ? value : typeof value === "number" ? String(value) : `bench-${param.name}`;
  }
  const pattern = op.path.split(/\{[^}]+\}/).map((part) => part.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&")).join("[^/]+");
  const body = op.success?.schema !== undefined ? synth(synthSchema(model.root, op.success.schema) as Schema, {}) : {};
  return {
    role: like.role,
    opKey: key,
    args: { path, query: {}, headers: {}, cookies: {} },
    ok: () => ({ status: op.success?.status ?? 200, headers: { "content-type": "application/json" }, body: { json: structuredClone(body) } }),
    error: like.error,
    match: { method: op.method, pathPattern: `${pattern}$` },
    spec: op,
  };
}
