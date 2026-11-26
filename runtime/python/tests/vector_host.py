"""The `runtime` subject host of the shared behavior vectors (design 4.8, 5.13).

Speaks the wirekit NDJSON protocol (src/wirekit/protocol.ts) on stdin and stdout and calls the runtime
with each operation's descriptor: no generated code is involved. `load.entry` is a descriptors file in the
descriptors.lock.json shape; `load.client.options.spec` picks the fixture spec. Every binding is an adapter.

    python tests/vector_host.py --mode sync|async --scratch <dir>

The runner sets PYTHONPATH to runtime/python. Nothing but protocol lines is written to stdout.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import concurrent.futures
import io
import json
import logging
import math
import os
import platform
import sys
import time
import warnings
from typing import Any, Dict, List, Optional, Tuple, Union

from lockstep_runtime import (
    ApiError,
    AsyncAPIClient,
    BinaryResponse,
    CallInput,
    KitConstants,
    OperationDescriptor,
    SyncAPIClient,
    Upload,
    descriptor_of,
    kit_constants,
    make_options,
)
from lockstep_runtime._raw import ApiResponse

_PROTO = sys.__stdout__
sys.stdout = sys.stderr
SAFE_INTEGER = 2**53 - 1
MAX_ITEMS = 10000
# Neutral constructor option names (design 4.8) to the runtime's keywords.
CLIENT_OPTIONS = {"maxRetries": "max_retries", "defaultHeaders": "default_headers", "defaultQuery": "default_query", "apiVersion": "api_version", "logLevel": "log_level", "strictResponses": "strict_responses"}
HOST_ONLY_OPTIONS = ("spec", "target", "pythonFloor")
START_ENV = dict(os.environ)

Client = Union[SyncAPIClient, AsyncAPIClient]


class HostArgError(Exception):
    pass


class State:
    def __init__(self, mode: str) -> None:
        self.mode = mode
        self.loop = asyncio.new_event_loop()
        self.client: Optional[Client] = None
        # The client derived at load with with_options (load.client.derive), for calls via "derived".
        self.derived: Optional[Client] = None
        self.construct_error: Optional[ApiError] = None
        self.operations: Dict[str, OperationDescriptor] = {}
        self.files: Dict[str, Any] = {}


def send(message: Dict[str, Any]) -> None:
    assert _PROTO is not None
    _PROTO.write(json.dumps(message, separators=(",", ":")) + "\n")
    _PROTO.flush()


def reply(id_: int, type_: str, **fields: Any) -> None:
    send({"v": 1, "id": id_, "type": type_, **fields})


def jsonable(value: Any, depth: int = 0) -> Any:
    if depth > 64:
        return "[too deep]"
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        # The runner reads JSON in JavaScript: an integer outside the safe range goes as its exact digits.
        return str(value) if abs(value) > SAFE_INTEGER else value
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if isinstance(value, BinaryResponse):
        return {"base64": base64.b64encode(value.content).decode("ascii")}
    if isinstance(value, (bytes, bytearray)):
        return {"base64": base64.b64encode(bytes(value)).decode("ascii")}
    if isinstance(value, dict):
        return {str(key): jsonable(item, depth + 1) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [jsonable(item, depth + 1) for item in value]
    to_dict = getattr(value, "to_dict", None)
    if callable(to_dict):
        return jsonable(to_dict(), depth + 1)
    return str(value)


def typed_error(error: BaseException) -> Dict[str, Any]:
    out: Dict[str, Any] = {"className": type(error).__name__, "isSdkError": True, "message": str(error) or type(error).__name__}
    if isinstance(error, ApiError):
        if error.status is not None:
            out["status"] = error.status
        if error.code is not None:
            out["code"] = error.code
        if error.request_id is not None:
            out["requestId"] = error.request_id
        out["retryable"] = error.retryable
        if error.body is not None:
            out["bodyBase64"] = base64.b64encode(json.dumps(jsonable(error.body)).encode()).decode("ascii")
    return out


def host_failure(message: str, class_name: str = "HostError") -> Dict[str, Any]:
    return {"kind": "error", "error": {"className": class_name, "isSdkError": False, "message": message}}


def apply_env(env: Optional[Dict[str, Optional[str]]]) -> None:
    for key in list(os.environ):
        if key not in START_ENV:
            del os.environ[key]
    os.environ.update(START_ENV)
    for key, value in (env or {}).items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value


def read_lock(state: State, path: str) -> Any:
    if path not in state.files:
        with open(path, encoding="utf-8") as handle:
            state.files[path] = json.load(handle)
    return state.files[path]


class WarningLines(logging.Handler):
    """Every warning a call logs, through the logging module or warnings.warn, for that call's outcome."""

    def __init__(self) -> None:
        super().__init__(logging.WARNING)
        self.lines: Optional[List[str]] = None

    def emit(self, record: logging.LogRecord) -> None:
        if self.lines is not None:
            self.lines.append(record.getMessage())


WARNINGS = WarningLines()
logging.getLogger().addHandler(WARNINGS)


def client_keywords(options: Dict[str, Any]) -> Dict[str, Any]:
    keywords: Dict[str, Any] = {}
    for name, value in options.items():
        if name in HOST_ONLY_OPTIONS:
            continue
        if name == "timeoutMs":
            keywords["timeout"] = float(value) / 1000.0
        elif name in CLIENT_OPTIONS:
            keywords[CLIENT_OPTIONS[name]] = value
        else:
            raise ValueError(f"client option {name} has no runtime keyword")
    return keywords


def close_client(state: State) -> None:
    state.derived = None
    client, state.client = state.client, None
    if isinstance(client, AsyncAPIClient):
        state.loop.run_until_complete(client.close())
    elif client is not None:
        client.close()


def load(state: State, message: Dict[str, Any]) -> Dict[str, Any]:
    close_client(state)
    apply_env(message.get("env"))
    options = dict((message.get("client") or {}).get("options") or {})
    spec = options.get("spec")
    entry = read_lock(state, message["entry"])
    data = (entry.get("specs") or {}).get(spec, {}).get("python")
    if not isinstance(data, dict):
        raise ValueError(f"the descriptors file has no python entry for spec {spec!r}")
    constants: KitConstants = kit_constants(data["constants"])
    state.operations = {key: descriptor_of(value) for key, value in data["operations"].items()}
    keywords = client_keywords(options)
    derive = (message.get("client") or {}).get("derive")
    keywords.update(message.get("credentials") or {})
    state.construct_error = None
    try:
        if state.mode == "async":

            async def make() -> AsyncAPIClient:
                return AsyncAPIClient(constants=constants, base_url=message["baseUrl"], **keywords)

            state.client = state.loop.run_until_complete(make())
        else:
            state.client = SyncAPIClient(constants=constants, base_url=message["baseUrl"], **keywords)
    except ApiError as error:
        # A construction failure (MissingCredentialError) is the SDK's answer to every call of this load.
        state.construct_error = error
    if state.client is not None and isinstance(derive, dict):
        state.derived = state.client.with_options(**client_keywords(derive))
    bindings = message.get("bindings") or {}
    missing = sorted(key for key, binding in bindings.items() if binding.get("kind") != "adapter" or key not in state.operations)
    return {"operations": len(bindings) - len(missing), "missing": missing}


def file_input(spec: Dict[str, Any]) -> object:
    """The vector file convention { "$file": { base64, filename?, contentType?, as } } as a Python file input."""
    data = base64.b64decode(spec.get("base64", ""))
    name = spec.get("filename")
    kind = spec.get("as", "bytes")
    if kind == "bytes":
        return data
    if kind == "stream":
        handle = io.BytesIO(data)
        if name:
            handle.name = name  # type: ignore[attr-defined]
        return handle
    return Upload(data, name or "upload", spec.get("contentType") or "application/octet-stream")


def with_files(value: Any) -> Any:
    if isinstance(value, dict):
        if set(value) == {"$file"} and isinstance(value["$file"], dict):
            return file_input(value["$file"])
        return {key: with_files(item) for key, item in value.items()}
    if isinstance(value, list):
        return [with_files(item) for item in value]
    return value


def call_input(args: Dict[str, Any]) -> CallInput:
    kwargs: Dict[str, Any] = {"path": args.get("path") or {}, "query": args.get("query") or {}, "headers": args.get("headers") or {}, "cookies": args.get("cookies") or {}}
    if "body" in args:
        kwargs["body"] = with_files(args["body"])
    return CallInput(**kwargs)


def call_options(options: Dict[str, Any]) -> Any:
    kwargs: Dict[str, Any] = {}
    if "idempotencyKey" in options:
        kwargs["idempotency_key"] = options["idempotencyKey"]
    if "maxRetries" in options:
        kwargs["max_retries"] = options["maxRetries"]
    if "timeoutMs" in options:
        kwargs["timeout"] = options["timeoutMs"] / 1000.0
    if "headers" in options:
        kwargs["extra_headers"] = options["headers"]
    if "query" in options:
        kwargs["extra_query"] = options["query"]
    unknown = set(options) - {"idempotencyKey", "maxRetries", "timeoutMs", "headers", "query"}
    if unknown:
        raise HostArgError("call options the runtime host cannot pass: " + ", ".join(sorted(unknown)))
    return make_options(**kwargs)


def with_request_id(outcome: Dict[str, Any], request_id: Optional[str]) -> Dict[str, Any]:
    if request_id is not None:
        outcome["requestId"] = request_id
    return outcome


def concurrently(outcomes: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Every copy of a concurrent call: the first error, else every value and every request id."""
    for outcome in outcomes:
        if outcome["kind"] == "error":
            return outcome
    return {"kind": "value", "value": [outcome["value"] for outcome in outcomes], "requestIds": [outcome["requestId"] for outcome in outcomes if "requestId" in outcome]}


def raw_value(result: ApiResponse[Any]) -> Dict[str, Any]:
    return {"status": result.status_code, "headers": [[key.lower(), value] for key, value in result.headers.items()], "body": result.text}


async def run_async(client: AsyncAPIClient, op: OperationDescriptor, mode: str, inputs: CallInput, options: Any, limit: Optional[int]) -> Dict[str, Any]:
    cap = min(limit if limit is not None else MAX_ITEMS, MAX_ITEMS)
    if mode == "call":
        if op["response"]["kind"] in ("sse", "jsonOrSse"):
            return {"kind": "value", "value": jsonable(await client.call(op, input=inputs, options=options))}
        answer = await client.with_raw_response.call(op, input=inputs, options=options)
        return with_request_id({"kind": "value", "value": jsonable(answer.parse())}, answer.request_id)
    if mode == "raw":
        result = await client.with_raw_response.call(op, input=inputs, options=options)
        return {"kind": "value", "value": raw_value(result)}
    if mode == "iterate":
        pager = client.list(op, input=inputs, options=options)
        items: List[Any] = []
        if cap > 0:
            async for item in pager:
                items.append(jsonable(item))
                if len(items) >= cap:
                    break
        return {"kind": "value", "value": None, "items": items, "pages": pager.pages_fetched}
    stream = await client.stream(op, input=inputs, options=options)
    chunks: List[Any] = []
    try:
        if cap > 0:
            async for event in stream:
                chunks.append(jsonable(event))
                if len(chunks) >= cap:
                    break
    finally:
        await stream.close()
    return {"kind": "value", "value": None, "chunks": chunks}


def run_sync(client: SyncAPIClient, op: OperationDescriptor, mode: str, inputs: CallInput, options: Any, limit: Optional[int]) -> Dict[str, Any]:
    cap = min(limit if limit is not None else MAX_ITEMS, MAX_ITEMS)
    if mode == "call":
        if op["response"]["kind"] in ("sse", "jsonOrSse"):
            return {"kind": "value", "value": jsonable(client.call(op, input=inputs, options=options))}
        answer = client.with_raw_response.call(op, input=inputs, options=options)
        return with_request_id({"kind": "value", "value": jsonable(answer.parse())}, answer.request_id)
    if mode == "raw":
        return {"kind": "value", "value": raw_value(client.with_raw_response.call(op, input=inputs, options=options))}
    if mode == "iterate":
        pager = client.list(op, input=inputs, options=options)
        items: List[Any] = []
        if cap > 0:
            for item in pager:
                items.append(jsonable(item))
                if len(items) >= cap:
                    break
        return {"kind": "value", "value": None, "items": items, "pages": pager.pages_fetched}
    stream = client.stream(op, input=inputs, options=options)
    chunks: List[Any] = []
    try:
        if cap > 0:
            for event in stream:
                chunks.append(jsonable(event))
                if len(chunks) >= cap:
                    break
    finally:
        stream.close()
    return {"kind": "value", "value": None, "chunks": chunks}


def call(state: State, message: Dict[str, Any]) -> Tuple[Optional[Dict[str, Any]], Optional[Tuple[str, str]]]:
    WARNINGS.lines = []
    try:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            outcome, problem = call_once(state, message)
        # A ResourceWarning is the interpreter's note about an unclosed socket, not a warning the SDK gave.
        lines = [str(item.message) for item in caught if not issubclass(item.category, ResourceWarning)] + WARNINGS.lines
    finally:
        WARNINGS.lines = None
    if outcome is not None and lines:
        outcome["warnings"] = lines
    return outcome, problem


def call_once(state: State, message: Dict[str, Any]) -> Tuple[Optional[Dict[str, Any]], Optional[Tuple[str, str]]]:
    op = state.operations.get(message["opKey"])
    if op is None:
        return None, ("unknown-op", "no descriptor for " + message["opKey"])
    if state.construct_error is not None:
        error = typed_error(state.construct_error)
        error["at"] = "construct"
        return {"kind": "error", "error": error}, None
    via = message.get("via") or "client"
    client = state.derived if via == "derived" else state.client
    if client is None:
        return host_failure("call via derived, but the load named no client.derive" if via == "derived" else "no client was constructed"), None
    if message.get("abortAfterMs") is not None:
        # The runtime has no caller cancellation of its own: asyncio cancellation propagates CancelledError as it is.
        return host_failure("the Python runtime has no caller abort to call (abortAfterMs)", "HostArgError"), None
    if via == "alias":
        renamed = op.get("renamedFrom") or []
        if not renamed:
            return host_failure(op["id"] + " has no deprecated alias (the descriptor lists no renamedFrom)"), None
        # What a generated alias does before it calls the renamed method (src/emit/python/resources.ts).
        client.warn_renamed(renamed[0], op["id"])
    try:
        inputs = call_input(message["args"])
        options = call_options(message.get("options") or {})
    except HostArgError as error:
        return host_failure(str(error), "HostArgError"), None
    mode = message["mode"]
    limit = message.get("limit")
    copies = max(1, int(message.get("concurrent") or 1))

    def failed(error: BaseException) -> Dict[str, Any]:
        return {"kind": "error", "error": typed_error(error)}

    if isinstance(client, AsyncAPIClient):
        aclient = client

        async def one() -> Dict[str, Any]:
            try:
                return await run_async(aclient, op, mode, inputs, options, limit)
            except Exception as error:
                return failed(error)

        async def many() -> List[Dict[str, Any]]:
            return list(await asyncio.gather(*(one() for _ in range(copies))))

        if copies == 1:
            return state.loop.run_until_complete(one()), None
        return concurrently(state.loop.run_until_complete(many())), None
    sclient = client

    def sync_one() -> Dict[str, Any]:
        try:
            return run_sync(sclient, op, mode, inputs, options, limit)
        except Exception as error:
            return failed(error)

    if copies == 1:
        return sync_one(), None
    with concurrent.futures.ThreadPoolExecutor(max_workers=copies) as pool:
        return concurrently(list(pool.map(lambda _: sync_one(), range(copies)))), None


def handle(state: State, line: str) -> bool:
    try:
        message = json.loads(line)
    except ValueError:
        reply(-1, "error", code="bad-message", message="not JSON")
        return True
    if not isinstance(message, dict) or message.get("v") != 1 or not isinstance(message.get("id"), int):
        reply(-1, "error", code="bad-message", message="not a v1 message with an integer id")
        return True
    id_ = message["id"]
    kind = message.get("type")
    if kind == "hello":
        runtime = platform.python_implementation().lower() + " " + platform.python_version()
        reply(id_, "ready", language="python", runtime=runtime, host="lockstep-runtime-python/1 " + state.mode, modes=["call", "iterate", "stream", "raw"])
        return True
    if kind == "load":
        try:
            result = load(state, message)
        except Exception as error:
            reply(id_, "error", code="load-failed", message=type(error).__name__ + ": " + str(error))
            return True
        reply(id_, "loaded", operations=result["operations"], missing=result["missing"])
        return True
    if kind == "call":
        started = time.perf_counter()
        try:
            outcome, problem = call(state, message)
        except Exception as error:
            outcome, problem = host_failure("host failed: " + type(error).__name__ + ": " + str(error)), None
        if problem is not None:
            reply(id_, "error", code=problem[0], message=problem[1])
        else:
            reply(id_, "result", callId=message.get("callId"), outcome=outcome, ms=round((time.perf_counter() - started) * 1000))
        return True
    if kind == "close":
        close_client(state)
        reply(id_, "closed")
        return False
    reply(id_, "error", code="bad-message", message="unknown request type " + str(kind))
    return True


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("sync", "async"), default="sync")
    parser.add_argument("--scratch", default=".")
    args = parser.parse_args()
    state = State(args.mode)
    asyncio.set_event_loop(state.loop)
    try:
        sys.stdin.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass
    while True:
        line = sys.stdin.readline()
        if not line:
            break
        if line.strip() and not handle(state, line):
            break
    close_client(state)


if __name__ == "__main__":
    main()
