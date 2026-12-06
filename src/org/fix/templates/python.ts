// The Python test of a fix plan, as text (design PR 10 section 4.8). A unittest file run with
// `python -m unittest <file>`: standard library only, no Lockstep import, no network beyond the loopback server the
// test starts itself. The SDK is reached through its own base URL keyword; every request is recorded and answered 200 {}.
import { commentLines, EXPECTED_MARKER, NOT_SENT_MARKER, type ExpectedRequest } from "./marker.js";

export interface PythonTestData {
  title: string;
  header: readonly string[];
  /** The import name of the package ("harbor_sdk"). */
  module: string;
  /** The client class the package exports. */
  entryClass: string;
  /** Constructor arguments, as Python source that reads the loopback origin from `url`. */
  constructArgs: string;
  expected: ExpectedRequest;
}

export interface PythonCallData extends PythonTestData {
  /** The call path on the client ("customers.update"). */
  callPath: string;
  /** Arguments always passed, by keyword, as JSON. */
  kwargs: Record<string, unknown>;
  /** Arguments passed only when the method's signature takes them (a field the reference requires), as JSON. */
  extra: Record<string, unknown>;
}

export interface PythonPresenceData extends PythonTestData {
  region: readonly string[];
}

/** A JSON value as a Python expression: json.loads of its text, so true, false and null read right. */
function pyJson(value: unknown): string {
  return `json.loads(${JSON.stringify(JSON.stringify(value))})`;
}

const PRELUDE = (data: PythonTestData): string => `${commentLines("#", data.header)}
import asyncio
import inspect
import itertools
import json
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

import ${data.module} as sdk

EXPECTED = ${pyJson(data.expected)}
SEEN = []


def _body_keys(raw, content_type):
    if not raw:
        return []
    if "json" in content_type:
        try:
            value = json.loads(raw.decode("utf-8"))
        except ValueError:
            return []
        return list(value.keys()) if isinstance(value, dict) else []
    if "x-www-form-urlencoded" in content_type:
        return list(urllib.parse.parse_qs(raw.decode("utf-8"), keep_blank_values=True).keys())
    return []


class _Recorder(BaseHTTPRequestHandler):
    def _record(self):
        length = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(length) if length else b""
        url = urllib.parse.urlsplit(self.path)
        query = list(urllib.parse.parse_qs(url.query, keep_blank_values=True).keys())
        SEEN.append({"method": self.command, "path": url.path, "query": query, "body": _body_keys(raw, self.headers.get("content-type") or "")})
        payload = b"{}"
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = _record

    def log_message(self, *args):
        pass


def _serve():
    server = HTTPServer(("127.0.0.1", 0), _Recorder)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, "http://127.0.0.1:%d" % server.server_address[1]


def _shown(request):
    query = "?" + "&".join(request["query"]) if request["query"] else ""
    body = " body {" + ", ".join(request["body"]) + "}" if request["body"] else ""
    return request["method"] + " " + request["path"] + query + body


def _wanted():
    query = " with query " + ", ".join(EXPECTED["query"]) if EXPECTED["query"] else ""
    body = " with body fields " + ", ".join(EXPECTED["body"]) if EXPECTED["body"] else ""
    return EXPECTED["method"] + " " + EXPECTED["path"] + query + body


def _matches(request):
    if request["method"].upper() != EXPECTED["method"]:
        return False
    if request["path"] != EXPECTED["path"] and not any(request["path"] == base + EXPECTED["path"] for base in EXPECTED["basePaths"]):
        return False
    return all(name in request["query"] for name in EXPECTED["query"]) and all(name in request["body"] for name in EXPECTED["body"])


def _settle(value):
    if inspect.iscoroutine(value):
        asyncio.run(value)
    elif inspect.isgenerator(value) or (hasattr(value, "__next__") and hasattr(value, "__iter__")):
        list(itertools.islice(value, 1))


def _client(url):
    return sdk.${data.entryClass}(${data.constructArgs})
`;

/** A call test: the method the reader found, called once; exactly one recorded request must match. */
export function pythonCallTest(data: PythonCallData): string {
  return `${PRELUDE(data)}

def _accepted(fn, kwargs, extra):
    # A field the reference requires is passed only when the method takes it, so the test turns green once it does.
    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        return dict(kwargs)
    open_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    out = dict(kwargs)
    for name, value in extra.items():
        if name in params or open_kwargs:
            out[name] = value
    return out


class LockstepTest(unittest.TestCase):
    def test_lockstep(self):
        """${data.title.replace(/["\\]/g, "")}"""
        server, url = _serve()
        error = None
        try:
            client = _client(url)
            fn = client
            for part in ${JSON.stringify(data.callPath)}.split("."):
                fn = getattr(fn, part)
            try:
                _settle(fn(**_accepted(fn, ${pyJson(data.kwargs)}, ${pyJson(data.extra)})))
            except Exception as caught:
                error = caught
        finally:
            server.shutdown()
            server.server_close()
        if not SEEN:
            raise AssertionError("${NOT_SENT_MARKER}: no request reached the loopback server" + ("; the call raised: %r" % (error,) if error else ""))
        hits = [request for request in SEEN if _matches(request)]
        if len(hits) != 1:
            raise AssertionError("${EXPECTED_MARKER}: expected one " + _wanted() + ", sent %d; recorded: " % len(hits) + "; ".join(_shown(r) for r in SEEN))


if __name__ == "__main__":
    unittest.main()
`;
}

/**
 * A presence test: every public method of the operation's region (and of the objects those methods sit on, two
 * levels deep, at most 200) is called once with sample arguments; some recorded request must match.
 */
export function pythonPresenceTest(data: PythonPresenceData): string {
  return `${PRELUDE(data)}
REGION = ${pyJson(data.region)}
# The owner may name the call here when the walk below cannot reach it: lambda client: client.orders.list_items("x1").
EXPECTED_CALL = None


def _owners(client):
    out = []
    for path in REGION:
        owner = client
        for part in path.split(".")[:-1]:
            owner = getattr(owner, part, None)
        if owner is not None and all(owner is not seen for seen in out):
            out.append(owner)
    return out or [client]


def _targets(client):
    out = []
    seen = []
    queue = [(owner, 0) for owner in _owners(client)]
    while queue and len(out) < 200:
        owner, depth = queue.pop(0)
        if any(owner is other for other in seen):
            continue
        seen.append(owner)
        for name in dir(owner):
            if name.startswith("_"):
                continue
            try:
                value = getattr(owner, name)
            except Exception:
                continue
            if inspect.ismethod(value) or inspect.isfunction(value):
                out.append(value)
            elif depth < 1 and hasattr(value, "__dict__") and not inspect.isclass(value) and not inspect.ismodule(value):
                queue.append((value, depth + 1))
    return out[:200]


def _sample_call(fn):
    args, kwargs = [], {}
    try:
        params = inspect.signature(fn).parameters.values()
    except (TypeError, ValueError):
        params = []
    for index, param in enumerate(params):
        if param.default is not inspect.Parameter.empty or param.kind in (param.VAR_POSITIONAL, param.VAR_KEYWORD):
            continue
        if param.kind == param.KEYWORD_ONLY:
            kwargs[param.name] = "x%d" % (index + 1)
        else:
            args.append("x%d" % (index + 1))
    return fn(*args, **kwargs)


class LockstepTest(unittest.TestCase):
    def test_lockstep(self):
        """${data.title.replace(/["\\]/g, "")}"""
        server, url = _serve()
        count = 0
        try:
            client = _client(url)
            calls = [lambda fn=fn: _sample_call(fn) for fn in _targets(client)]
            if EXPECTED_CALL is not None:
                calls.insert(0, lambda: EXPECTED_CALL(client))
            count = len(calls)
            for call in calls:
                try:
                    _settle(call())
                except Exception:
                    # A method that refuses sample arguments says nothing about the expected request.
                    pass
        finally:
            server.shutdown()
            server.server_close()
        if not SEEN:
            raise AssertionError("${NOT_SENT_MARKER}: no request reached the loopback server from %d methods" % count)
        if not any(_matches(request) for request in SEEN):
            raise AssertionError("${EXPECTED_MARKER}: no method sent " + _wanted() + "; recorded: " + "; ".join(_shown(r) for r in SEEN[:30]))


if __name__ == "__main__":
    unittest.main()
`;
}
