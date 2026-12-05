/**
 * Python host: one process for the sync and the async client, async calls on one event
 * loop kept for the life of the process. The source is a string constant written to
 * scratch at spawn (the repo already ships Python this way, src/py-wire.ts); the
 * interpreter comes from src/python-floor.ts (uv with the floor version and the runtime
 * dependencies a Lockstep kit imports).
 *
 * Arguments are keywords only, taken from the binding's KwField lists. A path, query,
 * header, cookie or body key the binding has no keyword for is a host failure, never
 * dropped in silence. Python 3.9 syntax.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandOnPath, isolatedPythonEnv, pythonArgv } from "../../python-floor.js";
import { WirekitError } from "../protocol.js";
import type { HostProgram } from "./index.js";

export const PYTHON_HOST_FILE = "wirekit_host.py";

export const PYTHON_HOST_SOURCE = String.raw`# wirekit Python host. Speaks the NDJSON protocol on stdin and stdout.
import asyncio
import base64
import collections.abc
import dataclasses
import datetime
import decimal
import enum
import importlib
import importlib.util
import inspect
import io
import json
import logging
import os
import platform
import sys
import threading
import time
import uuid
import warnings

_PROTO = sys.__stdout__
# print() from SDK code goes to stderr; only a raw write to fd 1 can reach the protocol stream.
sys.stdout = sys.stderr
try:
    sys.stdin.reconfigure(encoding="utf-8")
except Exception:
    pass

MAX_ITEMS = 10000
# The runner reads JSON in JavaScript: an integer outside the safe range goes as its exact digits.
SAFE_INTEGER = 2**53 - 1
_START_ENV = dict(os.environ)
_LOOP = asyncio.new_event_loop()
asyncio.set_event_loop(_LOOP)
_STATE = {"loaded": False, "client": None, "aclient": None, "dclient": None, "adclient": None, "construct_error": None, "adapter": None, "bindings": {}, "missing": set(), "loads": 0}


class _WarningLines(logging.Handler):
    """Every warning a call logs through the logging module, for that call's outcome."""

    def __init__(self):
        logging.Handler.__init__(self, logging.WARNING)
        self.lines = None

    def emit(self, record):
        if self.lines is not None:
            self.lines.append(record.getMessage())


_WARNINGS = _WarningLines()
logging.getLogger().addHandler(_WARNINGS)


class HostArgError(Exception):
    pass


def send(message):
    # The stderr mark first (ready.stderrMarks): whatever the call wrote to stderr is ahead of it in the pipe.
    sys.__stderr__.write("\n\x1fwirekit-mark:%s\n" % message.get("id"))
    sys.__stderr__.flush()
    _PROTO.write(json.dumps(message, separators=(",", ":")) + "\n")
    _PROTO.flush()


def reply(id_, type_, **fields):
    message = {"v": 1, "id": id_, "type": type_}
    message.update(fields)
    send(message)


def safe_attr(value, name):
    try:
        return getattr(value, name, None)
    except Exception:
        return None


def _is_pydantic_iter(value):
    pydantic = sys.modules.get("pydantic")
    base = getattr(pydantic, "BaseModel", None) if pydantic else None
    return base is not None and getattr(type(value), "__iter__", None) is getattr(base, "__iter__", None)


def jsonable(value, depth=0):
    if depth > 64:
        return "[too deep]"
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        return str(value) if abs(value) > SAFE_INTEGER else value
    if isinstance(value, float):
        return value if value == value and value not in (float("inf"), float("-inf")) else str(value)
    if isinstance(value, enum.Enum):
        return jsonable(value.value, depth + 1)
    if isinstance(value, (bytes, bytearray)):
        return {"base64": base64.b64encode(bytes(value)).decode("ascii")}
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return value.isoformat()
    if isinstance(value, (decimal.Decimal, uuid.UUID)):
        return str(value)
    if isinstance(value, collections.abc.Mapping):
        return {str(k): jsonable(v, depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [jsonable(v, depth + 1) for v in value]
    content = safe_attr(value, "content")
    if isinstance(content, (bytes, bytearray)) and safe_attr(value, "response") is not None:
        # A binary response object (a Lockstep BinaryResponse): its bytes.
        return {"base64": base64.b64encode(bytes(content)).decode("ascii")}
    if callable(safe_attr(value, "has_next_page")) and safe_attr(value, "body") is not None:
        # A first page: the body it decoded.
        return jsonable(value.body, depth + 1)
    dump = safe_attr(value, "model_dump")
    if callable(dump):
        # Wire names (aliases): a field the SDK renamed (type_) is compared under the name the server sent. Only the
        # fields the model was given (exclude_unset): a member the answer left out stays out, and an explicit null
        # stays null, as the SDK's own to_dict() reads them.
        try:
            return jsonable(dump(mode="json", by_alias=True, exclude_unset=True), depth + 1)
        except TypeError:
            return jsonable(dump(), depth + 1)
    to_dict = safe_attr(value, "to_dict")
    if callable(to_dict):
        return jsonable(to_dict(), depth + 1)
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return jsonable(dataclasses.asdict(value), depth + 1)
    if hasattr(value, "__dict__"):
        return {k: jsonable(v, depth + 1) for k, v in vars(value).items() if not k.startswith("_")}
    return str(value)


def typed_error(error, is_sdk):
    out = {"className": type(error).__name__, "isSdkError": is_sdk, "message": str(error) or type(error).__name__}
    status = safe_attr(error, "status_code")
    if not isinstance(status, int) or isinstance(status, bool):
        status = safe_attr(error, "status")
    if isinstance(status, int) and not isinstance(status, bool):
        out["status"] = status
    code = safe_attr(error, "code")
    if isinstance(code, str):
        out["code"] = code
    request_id = safe_attr(error, "request_id")
    if isinstance(request_id, str):
        out["requestId"] = request_id
    retryable = safe_attr(error, "retryable")
    if isinstance(retryable, bool):
        out["retryable"] = retryable
    body = safe_attr(error, "body")
    if body is not None:
        try:
            if isinstance(body, (bytes, bytearray)):
                raw = bytes(body)
            elif isinstance(body, str):
                raw = body.encode("utf-8")
            else:
                raw = json.dumps(jsonable(body)).encode("utf-8")
            out["bodyBase64"] = base64.b64encode(raw).decode("ascii")
        except Exception:
            pass
    return out


def host_failure(message, class_name="HostError"):
    return {"kind": "error", "error": {"className": class_name, "isSdkError": False, "message": message}}


def apply_env(env):
    for key in list(os.environ.keys()):
        if key not in _START_ENV:
            del os.environ[key]
    for key, value in _START_ENV.items():
        os.environ[key] = value
    for key, value in (env or {}).items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value


def purge(name):
    for key in list(sys.modules):
        if key == name or key.startswith(name + "."):
            del sys.modules[key]


def infer_module(entry):
    packages = sorted(name for name in os.listdir(entry) if os.path.isfile(os.path.join(entry, name, "__init__.py")))
    if len(packages) != 1:
        raise ValueError("set client.module: the import root holds " + (", ".join(packages) or "no packages"))
    return packages[0]


def own_classes(module):
    prefix = module.__name__
    out = []
    for name, value in vars(module).items():
        if isinstance(value, type) and (getattr(value, "__module__", "") == prefix or getattr(value, "__module__", "").startswith(prefix + ".")):
            out.append(value)
    return out


def pick_class(module, name):
    if name:
        found = getattr(module, name, None)
        if not isinstance(found, type):
            raise ValueError("module " + module.__name__ + " has no class " + name)
        return found
    candidates = [c for c in own_classes(module) if c.__name__.endswith("Client") and not c.__name__.startswith("Async")]
    if not candidates:
        raise ValueError("module " + module.__name__ + " exports no class ending in Client; set client.export")
    return candidates[0]


def pick_async_class(module, name, sync_class):
    if name:
        found = getattr(module, name, None)
        if not isinstance(found, type):
            raise ValueError("module " + module.__name__ + " has no class " + name)
        return found
    found = getattr(module, "Async" + sync_class.__name__, None)
    return found if isinstance(found, type) else None


def run(awaitable):
    return _LOOP.run_until_complete(awaitable)


def close_clients():
    for key in ("client", "aclient"):
        client = _STATE.get(key)
        _STATE[key] = None
        if client is None:
            continue
        try:
            closer = safe_attr(client, "aclose") or safe_attr(client, "close")
            if callable(closer):
                result = closer()
                if inspect.isawaitable(result):
                    run(result)
        except Exception:
            pass


def walk(root, path):
    current = root
    for part in path:
        if current is None:
            return None
        current = safe_attr(current, part)
    return current if callable(current) else None


def load(message):
    close_clients()
    apply_env(message.get("env"))
    entry = message["entry"]
    if entry not in sys.path:
        sys.path.insert(0, entry)
    spec = message.get("client") or {}
    module_name = spec.get("module") or infer_module(entry)
    purge(module_name)
    importlib.invalidate_caches()
    module = importlib.import_module(module_name)
    _STATE["loads"] += 1
    adapter = None
    if message.get("adapter"):
        adapter_spec = importlib.util.spec_from_file_location("wirekit_adapter_%d" % _STATE["loads"], message["adapter"])
        if adapter_spec is None or adapter_spec.loader is None:
            raise ImportError("cannot load adapter " + message["adapter"])
        adapter = importlib.util.module_from_spec(adapter_spec)
        adapter_spec.loader.exec_module(adapter)
    options = dict(spec.get("options") or {})
    options.pop("pythonFloor", None)
    credentials = message.get("credentials") or {}
    base_url = message["baseUrl"]
    client = None
    aclient = None
    construct_error = None
    by_adapter = adapter is not None and callable(safe_attr(adapter, "construct"))
    sync_class = None if by_adapter else pick_class(module, spec.get("export"))
    async_class = None if by_adapter else pick_async_class(module, spec.get("asyncExport"), sync_class)
    try:
        if by_adapter:
            client = adapter.construct(module, base_url, credentials, options)
            aconstruct = safe_attr(adapter, "aconstruct")
            aclient = run(aconstruct(module, base_url, credentials, options)) if callable(aconstruct) else None
        else:
            client = sync_class(base_url=base_url, **credentials, **options)
            if async_class is not None:
                async def make():
                    return async_class(base_url=base_url, **credentials, **options)
                aclient = run(make())
    except Exception as error:
        # The SDK refused to build the client (a missing credential): its answer to every call of this load.
        construct_error = typed_error(error, True)
        construct_error["at"] = "construct"
    derive = spec.get("derive")
    dclient = None
    adclient = None
    if isinstance(derive, dict) and construct_error is None:
        if not callable(safe_attr(client, "with_options")):
            raise TypeError("load.client.derive given, but the client has no with_options()")
        dclient = client.with_options(**derive)
        adclient = aclient.with_options(**derive) if aclient is not None and callable(safe_attr(aclient, "with_options")) else None
    bindings = message.get("bindings") or {}
    missing = set()
    for key, binding in bindings.items():
        kind = binding.get("kind")
        if kind == "python":
            if construct_error is None and walk(client, binding.get("path") or []) is None:
                missing.add(key)
        elif kind == "adapter":
            if adapter is None or not callable(safe_attr(adapter, "invoke")):
                missing.add(key)
        else:
            missing.add(key)
    _STATE.update({"loaded": True, "module": module, "client": client, "aclient": aclient, "dclient": dclient, "adclient": adclient, "construct_error": construct_error, "adapter": adapter, "bindings": bindings, "missing": missing})
    return {"operations": len(bindings) - len(missing), "missing": sorted(missing)}


def bind_group(out, fields, values, group, lower=False):
    names = {}
    for field in fields:
        names[field["wire"].lower() if lower else field["wire"]] = field["name"]
    for key, value in (values or {}).items():
        lookup = key.lower() if lower else key
        if lookup not in names:
            raise HostArgError(group + " parameter " + key + " has no keyword in the binding")
        out[names[lookup]] = value


def file_input(spec):
    """The vector file convention { "$file": { base64, filename?, contentType?, as } } as a Python file input."""
    data = base64.b64decode(spec.get("base64", ""))
    name = spec.get("filename")
    kind = spec.get("as", "bytes")
    if kind == "bytes":
        return data
    if kind == "stream":
        handle = io.BytesIO(data)
        if name:
            handle.name = name
        return handle
    content_type = spec.get("contentType") or "application/octet-stream"
    # The SDK's own Upload type when it exports one (a Lockstep kit), else the (name, content, type) tuple.
    upload = safe_attr(_STATE.get("module"), "Upload")
    if isinstance(upload, type):
        return upload(data, name or "upload", content_type)
    return (name or "upload", data, content_type)


def with_files(value):
    if isinstance(value, dict):
        if set(value) == {"$file"} and isinstance(value["$file"], dict):
            return file_input(value["$file"])
        return {key: with_files(item) for key, item in value.items()}
    if isinstance(value, list):
        return [with_files(item) for item in value]
    return value


def build_kwargs(binding, args, pager=None):
    kwargs = binding.get("kwargs") or {}
    out = {}
    bind_group(out, kwargs.get("path") or [], args.get("path"), "path")
    if pager is not None and pager.get("queryArg"):
        if args.get("query"):
            out[pager["queryArg"]] = dict(args["query"])
    else:
        bind_group(out, kwargs.get("query") or [], args.get("query"), "query")
    bind_group(out, kwargs.get("headers") or [], args.get("headers"), "header", lower=True)
    bind_group(out, kwargs.get("cookies") or [], args.get("cookies"), "cookie")
    body_plan = kwargs.get("body")
    if "body" in args:
        body = with_files(args["body"])
        if body_plan is None:
            raise HostArgError("the call has a body and the binding names no body keyword")
        if body_plan.get("mode") == "fields" and (body is None or body == {}):
            # A body passed field by field cannot say {} or null through its fields: the runtime's whole-body
            # option does (body=JSON_NULL sends null), so an omitted body stays omitted.
            json_null = safe_attr(_STATE.get("module"), "JSON_NULL")
            if body is None and json_null is None:
                raise HostArgError("a JSON null body needs the SDK's JSON_NULL, and the module exports none")
            out["body"] = json_null if body is None else {}
        elif body_plan.get("mode") == "fields":
            if not isinstance(body, dict):
                raise HostArgError("a fields body binding needs a JSON object body")
            bind_group(out, body_plan.get("fields") or [], body, "body")
        else:
            out[body_plan["name"]] = body
    return out


def option_kwargs(fn, options):
    wanted = {}
    if "idempotencyKey" in options:
        wanted["idempotency_key"] = options["idempotencyKey"]
    if "maxRetries" in options:
        wanted["max_retries"] = options["maxRetries"]
    if "timeoutMs" in options:
        wanted["timeout"] = options["timeoutMs"] / 1000.0
    if "headers" in options:
        wanted["extra_headers"] = options["headers"]
    if "query" in options:
        wanted["extra_query"] = options["query"]
    if not wanted:
        return {}
    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        return wanted
    open_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    for name in wanted:
        if name not in params and not open_kwargs:
            raise HostArgError("the method takes no " + name + " keyword")
    return wanted


async def acollect(iterator, cap):
    items = []
    try:
        async for item in iterator:
            items.append(jsonable(item))
            if len(items) >= cap:
                break
    finally:
        closer = safe_attr(iterator, "aclose")
        if callable(closer):
            try:
                await closer()
            except Exception:
                pass
    return items


def collect(produced, limit):
    cap = min(limit if limit is not None else MAX_ITEMS, MAX_ITEMS)
    value = produced
    if inspect.isawaitable(value) and not hasattr(value, "__aiter__"):
        value = run(value)
    if hasattr(value, "__aiter__"):
        return run(acollect(value, cap)) if cap > 0 else []
    if value is None or isinstance(value, (str, bytes, bytearray, collections.abc.Mapping)) or _is_pydantic_iter(value):
        return None
    if not hasattr(value, "__iter__"):
        return None
    items = []
    if cap > 0:
        for item in value:
            items.append(jsonable(item))
            if len(items) >= cap:
                break
    closer = safe_attr(value, "close")
    if inspect.isgenerator(value) and callable(closer):
        closer()
    return items


def raw_value(result):
    response = safe_attr(result, "response") or safe_attr(result, "http_response") or result
    status = safe_attr(response, "status_code")
    headers = safe_attr(response, "headers")
    text = safe_attr(response, "text")
    out = {
        "status": status if isinstance(status, int) else None,
        "headers": [[str(k).lower(), str(v)] for k, v in (headers.items() if headers is not None else [])],
    }
    if isinstance(text, str):
        out["body"] = text
    data = safe_attr(result, "data")
    parse = safe_attr(result, "parse")
    if data is None and callable(parse):
        # A Lockstep runtime ApiResponse: parse() returns what the method would have returned.
        data = parse()
        if inspect.isawaitable(data):
            data = run(data)
    if data is not None and data is not result:
        out["data"] = jsonable(data)
    return out


def call(message):
    _WARNINGS.lines = []
    try:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            outcome, problem = call_once(message)
        # A ResourceWarning is the interpreter's note about an unclosed socket, not a warning the SDK gave.
        lines = [str(item.message) for item in caught if not issubclass(item.category, ResourceWarning)] + _WARNINGS.lines
    finally:
        _WARNINGS.lines = None
    if outcome is not None and lines:
        outcome["warnings"] = lines
    return outcome, problem


def request_id_of(value):
    found = safe_attr(value, "_request_id")
    return found if isinstance(found, str) else None


def call_once(message):
    key = message["opKey"]
    binding = _STATE["bindings"].get(key)
    if binding is None or key in _STATE["missing"]:
        return None, ("unknown-op", "no resolved binding for " + key)
    if _STATE["construct_error"] is not None:
        return {"kind": "error", "error": dict(_STATE["construct_error"])}, None
    mode = message["mode"]
    variant = message.get("variant") or "sync"
    args = message["args"]
    options = message.get("options") or {}
    limit = message.get("limit")
    via = message.get("via") or "client"
    if via == "derived":
        target = _STATE["adclient"] if variant == "async" else _STATE["dclient"]
        if target is None:
            return host_failure("call via derived, but no " + variant + " client was derived (load.client.derive)"), None
    else:
        target = _STATE["aclient"] if variant == "async" else _STATE["client"]
    if target is None:
        return host_failure("no " + variant + " client was constructed"), None
    if message.get("abortAfterMs") is not None:
        return host_failure("the Python host has no caller abort to call (abortAfterMs)", "HostArgError"), None
    copies = max(1, int(message.get("concurrent") or 1))
    adapter = _STATE["adapter"]
    if binding.get("kind") == "adapter":
        if via == "alias" or copies > 1:
            return host_failure("an adapter binding cannot call via alias or concurrently", "HostArgError"), None
        name = "ainvoke" if variant == "async" else "invoke"
        fn = safe_attr(adapter, name)
        if not callable(fn):
            return host_failure("the adapter has no " + name + "()"), None
        try:
            produced = fn(target, key, args, mode, limit, options)
        except HostArgError as error:
            # The adapter could not hand an input over (the method has no keyword for it): the host's failure, not the SDK's.
            return host_failure(str(error), "HostArgError"), None
        except Exception as error:
            return {"kind": "error", "error": typed_error(error, True)}, None
        return finish(produced, mode, limit)
    pager = binding.get("pager") if mode == "iterate" else None
    if via == "alias":
        path = message.get("alias") or []
        if not path:
            return host_failure("call via alias, but the runner named no alias path"), None
        if mode != "call":
            return host_failure("a call via alias runs in mode call only", "HostArgError"), None
        fn = walk(target, path)
        if fn is None:
            return host_failure(".".join(path) + " does not resolve on the " + variant + " client"), None
    elif mode == "raw":
        path = binding.get("asyncPath") if variant == "async" and binding.get("asyncPath") else binding["path"]
        fn = walk(target, ["with_raw_response"] + list(path)) or walk(target, list(path[:-1]) + ["with_raw_response", path[-1]])
        if fn is None:
            return None, ("unsupported-mode", "no with_raw_response form for " + ".".join(path))
    elif pager is not None:
        path = pager.get("asyncPath") if variant == "async" and pager.get("asyncPath") else pager["path"]
        fn = walk(target, path)
        if fn is None:
            return host_failure("pager " + ".".join(path) + " does not resolve"), None
    else:
        path = binding.get("asyncPath") if variant == "async" and binding.get("asyncPath") else binding["path"]
        fn = walk(target, path)
        if fn is None:
            return host_failure(".".join(path) + " does not resolve on the " + variant + " client"), None
    try:
        kwargs = build_kwargs(binding, args, pager)
        kwargs.update(option_kwargs(fn, options))
    except HostArgError as error:
        return host_failure(str(error), "HostArgError"), None
    if copies == 1:
        try:
            produced = fn(**kwargs)
        except Exception as error:
            return {"kind": "error", "error": typed_error(error, True)}, None
        return finish(produced, mode, limit)
    if mode != "call":
        return host_failure("concurrent copies run in mode call only", "HostArgError"), None
    if variant == "async":
        async def one():
            try:
                return ("value", await fn(**kwargs))
            except Exception as error:
                return ("error", error)

        async def many():
            return await asyncio.gather(*[one() for _ in range(copies)])

        answers = run(many())
    else:
        answers = [None] * copies

        def sync_one(index):
            try:
                answers[index] = ("value", fn(**kwargs))
            except Exception as error:
                answers[index] = ("error", error)

        threads = [threading.Thread(target=sync_one, args=(index,)) for index in range(copies)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
    for kind, item in answers:
        if kind == "error":
            return {"kind": "error", "error": typed_error(item, True)}, None
    ids = [request_id_of(item) for _, item in answers]
    return {"kind": "value", "value": [jsonable(item) for _, item in answers], "requestIds": [found for found in ids if found is not None]}, None


def finish(produced, mode, limit):
    try:
        if mode == "call":
            value = run(produced) if inspect.isawaitable(produced) else produced
            first_page = safe_attr(value, "first_page")
            if callable(first_page) and not callable(safe_attr(value, "has_next_page")):
                # A sync paginator: calling the list without iterating is its first page.
                value = first_page()
                if inspect.isawaitable(value):
                    value = run(value)
            outcome = {"kind": "value", "value": jsonable(value)}
            found = request_id_of(value)
            if found is not None:
                outcome["requestId"] = found
            return outcome, None
        if mode == "raw":
            value = run(produced) if inspect.isawaitable(produced) else produced
            return {"kind": "value", "value": raw_value(value)}, None
        items = collect(produced, limit)
        if items is None:
            return host_failure("the call returned nothing iterable", "NotIterable"), None
        if mode == "stream":
            return {"kind": "value", "value": None, "chunks": items}, None
        return {"kind": "value", "value": None, "items": items}, None
    except Exception as error:
        return {"kind": "error", "error": typed_error(error, True)}, None


def handle(line):
    try:
        message = json.loads(line)
    except ValueError:
        reply(-1, "error", code="bad-message", message="not JSON")
        return True
    if not isinstance(message, dict) or message.get("v") != 1 or not isinstance(message.get("id"), int):
        reply(message.get("id", -1) if isinstance(message, dict) and isinstance(message.get("id"), int) else -1, "error", code="bad-message", message="not a v1 message with an integer id")
        return True
    id_ = message["id"]
    kind = message.get("type")
    if kind == "hello":
        runtime = platform.python_implementation().lower() + " " + platform.python_version()
        reply(id_, "ready", language="python", runtime=runtime, host="wirekit-python/1", modes=["call", "iterate", "stream", "raw"], stderrMarks=True)
        return True
    if kind == "load":
        try:
            result = load(message)
        except BaseException as error:
            if isinstance(error, KeyboardInterrupt):
                raise
            _STATE["loaded"] = False
            reply(id_, "error", code="load-failed", message=type(error).__name__ + ": " + str(error))
            return True
        reply(id_, "loaded", operations=result["operations"], missing=result["missing"])
        return True
    if kind == "call":
        if not _STATE["loaded"]:
            reply(id_, "error", code="not-loaded", message="call before a successful load")
            return True
        started = time.perf_counter()
        try:
            outcome, problem = call(message)
        except BaseException as error:
            if isinstance(error, KeyboardInterrupt):
                raise
            outcome, problem = host_failure("host failed: " + type(error).__name__ + ": " + str(error)), None
        if problem is not None:
            reply(id_, "error", code=problem[0], message=problem[1])
            return True
        reply(id_, "result", callId=message.get("callId"), outcome=outcome, ms=int(round((time.perf_counter() - started) * 1000)))
        return True
    if kind == "close":
        close_clients()
        reply(id_, "closed")
        return False
    reply(id_, "error", code="bad-message", message="unknown request type " + str(kind))
    return True


def main():
    while True:
        line = sys.stdin.readline()
        if not line:
            break
        if not line.strip():
            continue
        if not handle(line):
            break
    close_clients()


main()
`;

/** The uv launcher for the host, with the floor taken from client.options.pythonFloor (default 3.9). */
export function pythonHost(spec: { client?: { options?: Record<string, unknown> } }, scratch: string): HostProgram {
  const floor = typeof spec.client?.options?.pythonFloor === "string" ? spec.client.options.pythonFloor : undefined;
  const env = isolatedPythonEnv();
  if (!commandOnPath("uv", env.PATH)) throw new WirekitError("toolchain-missing", "toolchain-missing: uv (Lockstep runs Python through uv; it is not on PATH)");
  const file = join(scratch, PYTHON_HOST_FILE);
  const { command, args } = pythonArgv(floor, true);
  return {
    command,
    args: [...args, file],
    cwd: scratch,
    env,
    prepare: async () => {
      writeFileSync(file, PYTHON_HOST_SOURCE);
    },
  };
}
