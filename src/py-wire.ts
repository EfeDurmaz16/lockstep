/** Process-local Python wire recorder. Covers httpx (Polar), urllib (Harbor), aiohttp (Twilio async), and requests (Stripe). */
export const PYTHON_WIRE_PRELUDE = `
import hashlib, hmac, json, math, os, time
from urllib.parse import parse_qsl, quote, unquote, urlencode, urlsplit, urlunsplit

WIRE = []
WIRE_PATH_TEMPLATE = None
WIRE_MAX_REQUESTS = None
WIRE_REQUESTS = 0

class _WireBudgetReached(Exception):
    pass

def _wire_before_request():
    global WIRE_REQUESTS
    if WIRE_MAX_REQUESTS is not None and WIRE_REQUESTS >= WIRE_MAX_REQUESTS:
        raise _WireBudgetReached()
    WIRE_REQUESTS += 1

def _credential_like(name):
    compact = str(name).lower().replace("-", "").replace("_", "")
    return compact == "password" or compact == "privatekey" or compact.endswith("secret") or compact.endswith("key") or "token" in compact or "credential" in compact or compact.endswith("signature")

# A tag nobody holds the key for is not evidence: the old no-key branch returned one
# constant for every credential, so two different secrets compared equal. Mint a
# process-local key instead, the way the TypeScript recorder does.
_WIRE_KEY = os.environ.get("LOCKSTEP_WIRE_KEY") or os.urandom(32).hex()

def _credential_tag(value):
    digest = hmac.new(_WIRE_KEY.encode(), str(value).encode(), hashlib.sha256).hexdigest()
    return "<credential:" + digest + ">"

def _canonical_credential(value):
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            return "null"
        # JSON.stringify is the reference text: plain digits below 1e21, and an
        # exponent with no zero padding above it. json.dumps disagrees on both.
        if value.is_integer() and abs(value) < 1e21:
            return str(int(value))
        text = repr(value)
        if "e" in text:
            mantissa, _, exponent = text.partition("e")
            digits = exponent.lstrip("+-").lstrip("0") or "0"
            return mantissa + "e" + ("-" if exponent.startswith("-") else "+") + digits
        return text
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(_canonical_credential(item) for item in value) + "]"
    if isinstance(value, dict):
        parts = []
        for key in sorted(value, key=lambda item: str(item)):
            parts.append(json.dumps(str(key), ensure_ascii=False) + ":" + _canonical_credential(value[key]))
        return "{" + ",".join(parts) + "}"
    return json.dumps(str(value), ensure_ascii=False)

def _safe_wire_url(value):
    secret = os.environ.get("LOCKSTEP_CLIENT_TOKEN") or ""
    try:
        parsed = urlsplit(value)
        path = parsed.path
        if WIRE_PATH_TEMPLATE:
            actual = path.split("/")
            template = str(WIRE_PATH_TEMPLATE).split("/")
            start = len(actual) - len(template)
            for index, segment in enumerate(template):
                if segment.startswith("{") and segment.endswith("}") and _credential_like(segment[1:-1]):
                    actual_index = start + index
                    if actual_index >= 0:
                        actual[actual_index] = quote(_credential_tag(unquote(actual[actual_index])), safe=":")
            path = "/".join(actual)
        query = [
            (key, _credential_tag(item)) if _credential_like(key) else (key, item.replace(secret, "<credential>") if secret else item)
            for key, item in parse_qsl(parsed.query, keep_blank_values=True)
        ]
        safe = urlunsplit((parsed.scheme, parsed.netloc, path, urlencode(query, doseq=True), parsed.fragment))
        return safe.replace(secret, "<credential>") if secret else safe
    except Exception:
        return value.replace(secret, "<credential>") if secret else value

def _safe_wire(value, key=None):
    if key is not None and _credential_like(key):
        return _credential_tag(_canonical_credential(value))
    secret = os.environ.get("LOCKSTEP_CLIENT_TOKEN") or ""
    if isinstance(value, str):
        safe = value.replace(secret, "<credential>") if secret else value
        return safe
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            out[str(key)] = _safe_wire(item, key)
        return out
    if isinstance(value, (list, tuple)):
        return [_safe_wire(item) for item in value]
    return value

def _safe_public(value, key=None):
    if key is not None and _credential_like(key):
        return "[REDACTED]"
    secret = os.environ.get("LOCKSTEP_CLIENT_TOKEN") or ""
    if isinstance(value, str):
        return value.replace(secret, "<credential>") if secret else value
    if isinstance(value, dict):
        return {str(name): _safe_public(item, name) for name, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_safe_public(item) for item in value]
    return value

def _safe_headers(value):
    out = {}
    for key, item in (value.items() if hasattr(value, "items") else []):
        sensitive = str(key).lower() in ("authorization", "proxy-authorization", "cookie", "set-cookie") or _credential_like(key)
        out[str(key)] = _credential_tag(item) if sensitive else _safe_wire(item)
    return out

def _wire_header(headers, name):
    for key, value in (headers or {}).items():
        if str(key).lower() == name.lower():
            return str(value)
    return ""

def _decode_wire_body(raw, headers):
    if raw is None or raw == b"" or raw == "":
        return None
    data = raw.encode() if isinstance(raw, str) else bytes(raw) if isinstance(raw, (bytes, bytearray)) else raw
    content_type = _wire_header(headers, "content-type")
    if isinstance(data, bytes) and content_type.startswith("application/x-www-form-urlencoded"):
        out = {}
        for key, value in parse_qsl(data.decode("utf-8", "replace"), keep_blank_values=True):
            _add_wire_value(out, key, value)
        return out
    if isinstance(data, bytes) and content_type.startswith("multipart/form-data"):
        from email.parser import BytesParser
        from email.policy import default
        message = BytesParser(policy=default).parsebytes(
            ("Content-Type: " + content_type + "\\r\\nMIME-Version: 1.0\\r\\n\\r\\n").encode() + data
        )
        out = {}
        for part in message.iter_parts():
            name = part.get_param("name", header="content-disposition")
            if not name:
                continue
            payload = part.get_payload(decode=True) or b""
            filename = part.get_filename()
            if filename:
                import hashlib
                value = {
                    "filename": filename,
                    "contentType": part.get_content_type(),
                    "bytes": len(payload),
                    "sha256": hashlib.sha256(payload).hexdigest(),
                }
            else:
                value = payload.decode(part.get_content_charset() or "utf-8", "replace")
            _add_wire_value(out, str(name), value)
        return out
    if isinstance(data, bytes):
        text = data.decode("utf-8", "replace")
        try:
            return json.loads(text)
        except Exception:
            return text
    return data

def _add_wire_value(out, key, value):
    if key not in out:
        out[key] = value
    elif isinstance(out[key], list):
        out[key].append(value)
    else:
        out[key] = [out[key], value]

def _wire_omitted(headers):
    content_type = _wire_header(headers, "content-type")
    lowered = content_type.lower()
    declared = _wire_header(headers, "content-length")
    streaming = "text/event-stream" in lowered
    too_large = declared.isdigit() and int(declared) > 1048576
    if not (streaming or too_large or ("json" not in lowered and not declared)):
        return None
    out = {"contentType": content_type or "application/octet-stream", "omitted": "stream" if streaming else "unbuffered"}
    if declared.isdigit():
        out["bytes"] = int(declared)
    return out

def _wire_response_body(raw, headers):
    if raw is None:
        return None
    data = raw.encode() if isinstance(raw, str) else bytes(raw)
    content_type = _wire_header(headers, "content-type")
    if "json" in content_type.lower():
        try:
            return json.loads(data.decode("utf-8")) if data else None
        except Exception:
            pass
    return {
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "contentType": content_type or "application/octet-stream",
    }

def _wire_response_from_object(response):
    try:
        headers = dict(response.headers)
        omitted = _wire_omitted(headers)
        if omitted is not None:
            return omitted
        if getattr(response, "is_stream_consumed", True) is False or getattr(response, "_content_consumed", True) is False:
            return {"contentType": _wire_header(headers, "content-type") or "application/octet-stream", "omitted": "stream"}
        return _wire_response_body(response.content, headers)
    except Exception:
        return None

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
            return as_jsonable(value.model_dump(by_alias=True, exclude_unset=True), _depth, _seen)
        except TypeError:
            try:
                # Published clients may expose a model_dump-compatible method
                # without Pydantic's keyword options.
                return as_jsonable(value.model_dump(), _depth, _seen)
            except Exception:
                pass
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
        "url": _safe_wire_url(url),
        "requestHeaders": _safe_headers(headers or {}),
        "requestBody": _safe_wire(body),
        "status": status,
        "responseHeaders": _safe_headers(resp_headers or {}),
        "responseBody": _safe_public(resp_body),
        "ms": ms,
        "error": _safe_public(error),
    })

def _install_wire():
    try:
        import httpx
        _send = httpx.Client.send
        def send(self, request, **kwargs):
            _wire_before_request()
            started = time.time()
            try:
                resp = _send(self, request, **kwargs)
            except Exception as exc:
                _record(getattr(request, "method", "GET"), str(getattr(request, "url", "")), dict(getattr(request, "headers", {}) or {}), None, None, {}, None, int((time.time() - started) * 1000), str(exc))
                raise
            parsed = _wire_response_from_object(resp)
            try:
                req_body = _decode_wire_body(request.content, dict(request.headers))
            except Exception:
                req_body = None
            _record(request.method, str(request.url), dict(request.headers), req_body, resp.status_code, dict(resp.headers), parsed, int((time.time() - started) * 1000))
            return resp
        httpx.Client.send = send

        _async_send = httpx.AsyncClient.send
        async def async_send(self, request, **kwargs):
            _wire_before_request()
            started = time.time()
            try:
                resp = await _async_send(self, request, **kwargs)
            except Exception as exc:
                _record(getattr(request, "method", "GET"), str(getattr(request, "url", "")), dict(getattr(request, "headers", {}) or {}), None, None, {}, None, int((time.time() - started) * 1000), str(exc))
                raise
            # _wire_response_from_object already tags an unconsumed stream. Answering None
            # here instead made the async recorder the one client that dropped the marker.
            parsed = _wire_response_from_object(resp)
            try:
                req_body = _decode_wire_body(request.content, dict(request.headers))
            except Exception:
                req_body = None
            _record(request.method, str(request.url), dict(request.headers), req_body, resp.status_code, dict(resp.headers), parsed, int((time.time() - started) * 1000))
            return resp
        httpx.AsyncClient.send = async_send
    except Exception:
        pass
    try:
        import urllib.error
        import urllib.request
        _urlopen = urllib.request.urlopen
        def urlopen(req, *args, **kwargs):
            _wire_before_request()
            started = time.time()
            url = req.full_url if hasattr(req, "full_url") else str(req)
            method = req.get_method() if hasattr(req, "get_method") else "GET"
            headers = {}
            for attr in ("headers", "unredirected_hdrs"):
                raw = getattr(req, attr, None)
                if raw:
                    headers.update({str(k): str(v) for k, v in dict(raw).items()})
            data = getattr(req, "data", None)
            body = _decode_wire_body(data, headers)
            try:
                resp = _urlopen(req, *args, **kwargs)
            except urllib.error.HTTPError as exc:
                _record(method, url, headers, body, getattr(exc, "code", None), dict(getattr(exc, "headers", {}) or {}), None, int((time.time() - started) * 1000), str(exc))
                raise
            except Exception as exc:
                _record(method, url, headers, body, None, {}, None, int((time.time() - started) * 1000), str(exc))
                raise
            response_headers = dict(resp.headers)
            omitted = _wire_omitted(response_headers)
            if omitted is not None:
                _record(method, url, headers, body, getattr(resp, "status", 200), response_headers, omitted, int((time.time() - started) * 1000))
                return resp
            raw = resp.read()
            parsed = _wire_response_body(raw, response_headers)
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
            _record(method, url, headers, body, getattr(resp, "status", 200), response_headers, parsed, int((time.time() - started) * 1000))
            return Replay(resp, raw)
        urllib.request.urlopen = urlopen
    except Exception:
        pass
    try:
        import aiohttp
        _aio_request = aiohttp.ClientSession._request
        async def aio_request(self, method, str_or_url, **kwargs):
            _wire_before_request()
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
            response_headers = dict(resp.headers)
            omitted = _wire_omitted(response_headers)
            parsed = omitted if omitted is not None else _wire_response_body(await resp.read(), response_headers)
            _record(method, str(resp.url), dict(kwargs.get("headers") or {}), body, resp.status, response_headers, parsed, int((time.time() - started) * 1000))
            return resp
        aiohttp.ClientSession._request = aio_request
    except Exception:
        pass
    try:
        import requests
        _req_send = requests.Session.send
        def req_send(self, request, **kwargs):
            _wire_before_request()
            started = time.time()
            try:
                body = _decode_wire_body(request.body, dict(request.headers or {}))
            except Exception:
                body = None
            try:
                resp = _req_send(self, request, **kwargs)
            except Exception as exc:
                _record(request.method, request.url, dict(request.headers or {}), body, None, {}, None, int((time.time() - started) * 1000), str(exc))
                raise
            parsed = _wire_response_from_object(resp)
            _record(request.method, str(resp.url), dict(request.headers or {}), body, resp.status_code, dict(resp.headers), parsed, int((time.time() - started) * 1000))
            return resp
        requests.Session.send = req_send
    except Exception:
        pass

_install_wire()
`;
