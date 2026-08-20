/** Process-local Python wire recorder. Covers httpx (Polar), urllib (Harbor), aiohttp (Twilio async), and requests (Stripe). */
export const PYTHON_WIRE_PRELUDE = `
WIRE = []

def as_jsonable(value, _depth=0, _seen=None):
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if _seen is None:
        _seen = set()
    if id(value) in _seen:
        return "<circular>"
    _seen = _seen | {id(value)}
    if hasattr(value, "model_dump"):
        try:
            return as_jsonable(value.model_dump(), _depth, _seen)
        except Exception:
            pass
    if hasattr(value, "dict") and callable(value.dict) and not isinstance(value, dict):
        try:
            return as_jsonable(value.dict(), _depth, _seen)
        except Exception:
            pass
    if isinstance(value, dict):
        return {str(key): as_jsonable(item, _depth, _seen) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [as_jsonable(item, _depth, _seen) for item in value]
    if hasattr(value, "__dict__"):
        # Object-style SDK returns (pokebase APIResource): dump loaded attributes, never crash on cycles.
        if _depth > 8:
            return "<max-depth>"
        return {str(key): as_jsonable(item, _depth + 1, _seen) for key, item in vars(value).items() if not str(key).startswith("_") and not callable(item)}
    return str(value)


def _record(method, url, headers, body, status, resp_headers, resp_body, ms, error=None):
    WIRE.append({
        "method": method,
        "url": url,
        "requestHeaders": headers or {},
        "requestBody": body,
        "status": status,
        "responseHeaders": resp_headers or {},
        "responseBody": resp_body,
        "ms": ms,
        "error": error,
    })

def _install_wire():
    try:
        import httpx
        _send = httpx.Client.send
        def send(self, request, **kwargs):
            started = time.time()
            try:
                resp = _send(self, request, **kwargs)
            except Exception as exc:
                _record(getattr(request, "method", "GET"), str(getattr(request, "url", "")), dict(getattr(request, "headers", {}) or {}), None, None, {}, None, int((time.time() - started) * 1000), str(exc))
                raise
            parsed = None
            try:
                parsed = resp.json()
            except Exception:
                parsed = resp.text[:2000] if getattr(resp, "text", None) else None
            req_body = None
            try:
                raw_req = request.content
                if raw_req:
                    req_body = raw_req.decode() if isinstance(raw_req, (bytes, bytearray)) else raw_req
                    try:
                        req_body = json.loads(req_body)
                    except Exception:
                        pass
            except Exception:
                req_body = None
            _record(request.method, str(request.url), dict(request.headers), req_body, resp.status_code, dict(resp.headers), parsed, int((time.time() - started) * 1000))
            return resp
        httpx.Client.send = send
    except Exception:
        pass
    try:
        import urllib.error
        import urllib.request
        _urlopen = urllib.request.urlopen
        def urlopen(req, *args, **kwargs):
            started = time.time()
            url = req.full_url if hasattr(req, "full_url") else str(req)
            method = req.get_method() if hasattr(req, "get_method") else "GET"
            headers = {}
            for attr in ("headers", "unredirected_hdrs"):
                raw = getattr(req, attr, None)
                if raw:
                    headers.update({str(k): str(v) for k, v in dict(raw).items()})
            data = getattr(req, "data", None)
            body = data.decode() if isinstance(data, (bytes, bytearray)) else data
            if isinstance(body, str):
                try:
                    body = json.loads(body)
                except Exception:
                    pass
            try:
                resp = _urlopen(req, *args, **kwargs)
            except urllib.error.HTTPError as exc:
                _record(method, url, headers, body, getattr(exc, "code", None), dict(getattr(exc, "headers", {}) or {}), None, int((time.time() - started) * 1000), str(exc))
                raise
            except Exception as exc:
                _record(method, url, headers, body, None, {}, None, int((time.time() - started) * 1000), str(exc))
                raise
            raw = resp.read()
            parsed = None
            if raw:
                try:
                    parsed = json.loads(raw.decode())
                except Exception:
                    parsed = raw[:200].decode("utf-8", "replace")
            class Replay:
                def __init__(self, inner, payload):
                    self._inner = inner
                    self._payload = payload
                    self.status = getattr(inner, "status", 200)
                    self.headers = inner.headers
                def read(self, *a, **k):
                    return self._payload
                def __enter__(self):
                    return self
                def __exit__(self, *a):
                    closer = getattr(self._inner, "close", None)
                    if closer:
                        closer()
                    return False
                def __getattr__(self, name):
                    return getattr(self._inner, name)
            _record(method, url, headers, body, getattr(resp, "status", 200), dict(resp.headers), parsed, int((time.time() - started) * 1000))
            return Replay(resp, raw)
        urllib.request.urlopen = urlopen
    except Exception:
        pass
    try:
        import aiohttp
        _aio_request = aiohttp.ClientSession._request
        async def aio_request(self, method, str_or_url, **kwargs):
            started = time.time()
            body = kwargs.get("json")
            if body is None and kwargs.get("data") is not None:
                data = kwargs.get("data")
                if isinstance(data, dict):
                    from urllib.parse import urlencode
                    body = urlencode(data, doseq=True)
                else:
                    body = data.decode() if isinstance(data, (bytes, bytearray)) else data
            try:
                resp = await _aio_request(self, method, str_or_url, **kwargs)
            except Exception as exc:
                _record(method, str(str_or_url), dict(kwargs.get("headers") or {}), body, None, {}, None, int((time.time() - started) * 1000), str(exc))
                raise
            parsed = None
            try:
                parsed = await resp.json()
            except Exception:
                parsed = None
            _record(method, str(resp.url), dict(kwargs.get("headers") or {}), body, resp.status, dict(resp.headers), parsed, int((time.time() - started) * 1000))
            return resp
        aiohttp.ClientSession._request = aio_request
    except Exception:
        pass
    try:
        import requests
        _req_send = requests.Session.send
        def req_send(self, request, **kwargs):
            started = time.time()
            body = None
            try:
                raw = request.body
                if raw:
                    body = raw.decode() if isinstance(raw, (bytes, bytearray)) else raw
                    try:
                        body = json.loads(body)
                    except Exception:
                        pass
            except Exception:
                body = None
            try:
                resp = _req_send(self, request, **kwargs)
            except Exception as exc:
                _record(request.method, request.url, dict(request.headers or {}), body, None, {}, None, int((time.time() - started) * 1000), str(exc))
                raise
            parsed = None
            try:
                parsed = resp.json()
            except Exception:
                parsed = resp.text[:2000] if getattr(resp, "text", None) else None
            _record(request.method, str(resp.url), dict(request.headers or {}), body, resp.status_code, dict(resp.headers), parsed, int((time.time() - started) * 1000))
            return resp
        requests.Session.send = req_send
    except Exception:
        pass

import time
_install_wire()
`;
