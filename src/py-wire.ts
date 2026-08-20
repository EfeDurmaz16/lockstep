/** Process-local Python wire recorder. Covers httpx (Polar) and urllib (Harbor). */
export const PYTHON_WIRE_PRELUDE = `
WIRE = []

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
            _record(request.method, str(request.url), dict(request.headers), None, resp.status_code, dict(resp.headers), parsed, int((time.time() - started) * 1000))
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
            headers = dict(getattr(req, "headers", {}) or {})
            data = getattr(req, "data", None)
            body = data.decode() if isinstance(data, (bytes, bytearray)) else data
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

import time
_install_wire()
`;
