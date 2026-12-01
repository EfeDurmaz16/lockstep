/**
 * The fixed part of the generated Python SDK: sentinels, transport, retries,
 * auth, errors and streaming. Everything here is the same for every API except
 * the values in `PyRuntimeContext`. Per-operation code is emitted by
 * `generatePySdk` in `generate.ts`.
 *
 * Every function and attribute is annotated so the package passes
 * `mypy --strict` and pyright. Behavior matches the single-module SDK this
 * replaced, except where a doc comment below names the change.
 */

import type { PyBrand } from "./brand.js";

export interface PyRuntimeContext {
  /** Renders `Optional[inner]` or `inner | None` for the configured floor. */
  opt: (inner: string) => string;
  /** Emit the SSE stream classes. `_parse_sse` is always emitted. */
  stream: boolean;
  authSchemes: Record<string, unknown>;
  legacyAuthScheme: string;
  sensitiveHeaders: string[];
  sensitiveQuery: string[];
  cursorKeys: readonly string[];
  nestedCursorKeys: readonly string[];
  cursorEnvelopes: readonly string[];
  looseRowKeys: readonly string[];
  envelopeSkip: readonly string[];
  idempotencyHeader: string;
  safeMethods: readonly string[];
  graphqlDocuments?: Record<string, string>;
  /** `ValidationError` and the response validator, when the kit validates. */
  validationSource?: string;
  brand: PyBrand;
}

/** Python literal for JSON-shaped data: dicts, lists, strings, numbers, booleans and null. */
export function pyLiteral(value: unknown, indent = ""): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "None";
  if (typeof value === "string") return JSON.stringify(value);
  const inner = `${indent}    `;
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return `[\n${value.map((item) => `${inner}${pyLiteral(item, inner)},`).join("\n")}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) return "{}";
  return `{\n${entries.map(([key, item]) => `${inner}${JSON.stringify(key)}: ${pyLiteral(item, inner)},`).join("\n")}\n${indent}}`;
}

export function versionModule(brand: PyBrand): string {
  return `__title__ = ${JSON.stringify(brand.distribution)}
__version__ = ${JSON.stringify(brand.version)}`;
}

export function constantsModule(ctx: PyRuntimeContext): string {
  const { brand } = ctx;
  return `_TOKEN_ENV = ${JSON.stringify(brand.tokenEnv)}
_BASE_URL_ENV = ${JSON.stringify(brand.baseUrlEnv)}
_DEFAULT_BASE_URL = ${JSON.stringify(brand.defaultBaseUrl)}
_USER_AGENT = ${JSON.stringify(`${brand.userAgentName}/Python `)} + __version__
_LOG_ENV = ${JSON.stringify(brand.logEnv)}
_REQUEST_ID_HEADER = "x-request-id"
_DEFAULT_TIMEOUT = 80.0
# A Retry-After above this many seconds is not slept through: the error is raised with retry_after set.
_MAX_RETRY_AFTER_SECONDS = 60.0
_IDEMPOTENCY_HEADER = ${JSON.stringify(ctx.idempotencyHeader)}
_SAFE_METHODS = (${ctx.safeMethods.map((method) => JSON.stringify(method)).join(", ")},)

_AUTH_SCHEMES: dict[str, dict[str, Any]] = ${pyLiteral(ctx.authSchemes)}
_LEGACY_AUTH_SCHEME = ${JSON.stringify(ctx.legacyAuthScheme)}
_SENSITIVE_HEADER_NAMES: set[str] = set(${pyLiteral(ctx.sensitiveHeaders)})
_SENSITIVE_QUERY_NAMES: set[str] = set(${pyLiteral(ctx.sensitiveQuery)})${ctx.graphqlDocuments ? `

_GRAPHQL_DOCUMENTS: dict[str, str] = ${pyLiteral(ctx.graphqlDocuments)}` : ""}`;
}

export function typesModule(ctx: PyRuntimeContext): string {
  const { opt } = ctx;
  return `class _NotGiven:
    """Sentinel type for an omitted optional request value. Distinct from None, which sends null."""

    __slots__ = ()

    def __repr__(self) -> str:
        return "NOT_GIVEN"


NOT_GIVEN = _NotGiven()


class JsonNull:
    """Explicit JSON null request body. Distinct from an omitted body."""

    __slots__ = ()

    def __repr__(self) -> str:
        return "JSON_NULL"


JSON_NULL = JsonNull()


class BearerAuth(NamedTuple):
    """Bearer credential supplied to a declared authentication scheme."""

    token: str
    kind: str = "bearer"


class ApiKeyAuth(NamedTuple):
    """API key credential supplied to a declared authentication scheme."""

    value: str
    kind: str = "apiKey"


class BasicAuth(NamedTuple):
    """Basic authentication credential."""

    username: str
    password: str = ""
    kind: str = "basic"


_ResponseT = TypeVar("_ResponseT")


class ApiResponse(tuple[_ResponseT, httpx.Response, ${opt("str")}], Generic[_ResponseT]):
    """Call-scoped result: the decoded data, the httpx response, and the request id.

    Returned by \`client.with_raw_response\`. The default methods return data directly.
    """

    __slots__ = ()

    def __new__(cls, data: _ResponseT, response: httpx.Response, request_id: ${opt("str")} = None) -> ApiResponse[_ResponseT]:
        return super().__new__(cls, (data, response, request_id))

    @property
    def data(self) -> _ResponseT:
        return self[0]

    @property
    def response(self) -> httpx.Response:
        return self[1]

    @property
    def request_id(self) -> ${opt("str")}:
        return self[2]


AuthCredential = Union[BearerAuth, ApiKeyAuth, BasicAuth]
AuthProvider = Union[AuthCredential, Callable[[], AuthCredential]]
AsyncAuthProvider = Union[AuthCredential, Callable[[], Union[AuthCredential, Awaitable[AuthCredential]]]]
AuthConfig = Union[AuthProvider, Mapping[str, AuthProvider]]
AsyncAuthConfig = Union[AsyncAuthProvider, Mapping[str, AsyncAuthProvider]]


class RetryContext(TypedDict, total=False):
    """Inputs supplied to a caller-provided retry backoff function."""

    attempt: int
    response: ${opt("httpx.Response")}
    error: object
    retry_after: ${opt("float")}


Backoff = Callable[[RetryContext], float]
AsyncBackoff = Callable[[RetryContext], Union[float, Awaitable[float]]]
Sleep = Callable[[float], None]
AsyncSleep = Callable[[float], Union[None, Awaitable[None]]]


class Upload:
    """A binary multipart part with explicit wire metadata."""

    def __init__(self, data: bytes, filename: str, content_type: str = "application/octet-stream") -> None:
        self.data: bytes = bytes(data)
        self.filename: str = filename
        self.content_type: str = content_type


# Decoded JSON is \`object\` until checked. These narrow it for type checkers exactly
# as isinstance does at runtime, so the code after a check is typed, not Unknown.
def _is_dict(value: object) -> TypeIs[dict[str, object]]:
    return isinstance(value, dict)


def _is_list(value: object) -> TypeIs[list[object]]:
    return isinstance(value, list)


def _is_sequence(value: object) -> TypeIs[Union[list[object], tuple[object, ...]]]:
    return isinstance(value, (list, tuple))


def _is_mapping(value: object) -> TypeIs[Mapping[str, object]]:
    return isinstance(value, Mapping)


def _is_page(value: object) -> TypeIs[dict[str, Any]]:
    """A decoded list page. Pagers read its fields loosely, so they are Any, not object."""
    return isinstance(value, dict)`;
}

export function utilsModule(ctx: PyRuntimeContext): string {
  const { opt } = ctx;
  return `_CAPTURED_RESPONSE: ContextVar[${opt("ApiResponse[Any]")}] = ContextVar(${JSON.stringify(`${ctx.brand.importName}_captured_response`)}, default=None)

_MultipartValue = Union[Upload, bytes, bytearray, memoryview, str]

# One logger per package. Set the env switch to "debug" or "info" to print it to stderr.
# Records carry the redacted URL, the status and retry waits; never headers or bodies.
_logger = logging.getLogger(${JSON.stringify(ctx.brand.importName)})


def _configure_logging() -> None:
    level = (os.environ.get(_LOG_ENV) or "").strip().lower()
    if level in ("debug", "info") and not _logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("[%(asctime)s %(name)s %(levelname)s] %(message)s"))
        _logger.addHandler(handler)
        _logger.setLevel(logging.DEBUG if level == "debug" else logging.INFO)


_configure_logging()


def _path_seg(value: object) -> str:
    return _urlquote(str(value), safe="-_.!~*'()")


def _path_param(value: object, name: str) -> str:
    """A path parameter as one URL segment.

    An empty value or a dot segment is refused: \`get("")\` would request the collection and
    \`get("..")\` the parent path, which httpx normalizes away, so the call would reach another
    resource with the caller's credentials.
    """
    text = str(value)
    if text in ("", ".", ".."):
        raise ValueError(f"path parameter {name} cannot be {text!r}")
    return _path_seg(text)


def _credential_like(name: object) -> bool:
    compact = str(name).lower().replace("-", "").replace("_", "")
    return compact == "password" or compact == "privatekey" or compact.endswith("secret") or compact.endswith("key") or "token" in compact or "credential" in compact or compact.endswith("signature")


def _body_credential_like(name: object) -> bool:
    compact = str(name).lower().replace("-", "").replace("_", "")
    return _credential_like(name) or compact == "password" or compact.endswith("secret") or compact == "privatekey"


def _redact_headers(headers: Mapping[str, object]) -> dict[str, str]:
    return {
        str(key): "[REDACTED]" if str(key).lower() in _SENSITIVE_HEADER_NAMES or _credential_like(key) else str(value)
        for key, value in headers.items()
    }


def _redact_url(url: str, path_template: str = "") -> str:
    parsed = urlsplit(url)
    path = parsed.path
    if path_template:
        actual = path.split("/")
        template = path_template.split("/")
        start = len(actual) - len(template)
        for index, segment in enumerate(template):
            if segment.startswith("{") and segment.endswith("}") and _credential_like(segment[1:-1]):
                actual_index = start + index
                if actual_index >= 0:
                    actual[actual_index] = "%5BREDACTED%5D"
        path = "/".join(actual)
    query = [
        (key, "[REDACTED]" if key.lower() in _SENSITIVE_QUERY_NAMES or _credential_like(key) else value)
        for key, value in parse_qsl(parsed.query, keep_blank_values=True)
    ]
    return urlunsplit((parsed.scheme, parsed.netloc, path, urlencode(query, doseq=True), parsed.fragment))


def _redact_body(value: object, seen: ${opt("set[int]")} = None) -> object:
    if isinstance(value, (Upload, bytes, bytearray, memoryview)):
        if isinstance(value, Upload):
            return {"data": "[BINARY]", "filename": value.filename, "content_type": value.content_type}
        return "[BINARY]"
    if not (_is_dict(value) or _is_sequence(value)):
        return value
    seen = set() if seen is None else seen
    marker = id(value)
    if marker in seen:
        return "[CIRCULAR]"
    seen.add(marker)
    if _is_dict(value):
        return {
            key: "[REDACTED]" if _body_credential_like(key) else _redact_body(item, seen)
            for key, item in value.items()
        }
    return [_redact_body(item, seen) for item in value]


def _form_pairs(body: object) -> list[tuple[str, str]]:
    """Flatten a form body to wire pairs (style=form, explode=true), mirroring the TypeScript client."""
    out: list[tuple[str, str]] = []

    def walk(prefix: str, value: object) -> None:
        if value is None:
            return
        if _is_sequence(value):
            for item in value:
                walk(prefix, item)
        elif _is_dict(value):
            for key, inner in value.items():
                walk(f"{prefix}[{key}]" if prefix else str(key), inner)
        else:
            out.append((prefix, str(value)))

    if _is_dict(body):
        for key, value in body.items():
            walk(str(key), value)
    return out


def _multipart_pairs(body: object) -> list[tuple[str, _MultipartValue]]:
    """Flatten multipart values while preserving Upload and raw byte values."""
    out: list[tuple[str, _MultipartValue]] = []

    def walk(prefix: str, value: object) -> None:
        if value is None:
            return
        if isinstance(value, (Upload, bytes, bytearray)):
            out.append((prefix, value))
        elif isinstance(value, memoryview):
            out.append((prefix, value.tobytes()))
        elif _is_sequence(value):
            for item in value:
                walk(prefix, item)
        elif _is_dict(value):
            for key, inner in value.items():
                walk(f"{prefix}[{key}]" if prefix else str(key), inner)
        else:
            out.append((prefix, str(value)))

    if _is_dict(body):
        for key, value in body.items():
            walk(str(key), value)
    return out


def _multipart_boundary(pairs: list[tuple[str, _MultipartValue]]) -> str:
    """Choose a runtime boundary that cannot occur in any part payload."""
    payloads: list[bytes] = []
    for _, value in pairs:
        if isinstance(value, Upload):
            payloads.append(value.data)
        elif isinstance(value, (bytes, bytearray, memoryview)):
            payloads.append(bytes(value))
        else:
            payloads.append(str(value).encode())
    while True:
        boundary = "----boundary-" + secrets.token_hex(16)
        marker = boundary.encode()
        if all(marker not in payload for payload in payloads):
            return boundary


def _safe_multipart_metadata(value: object, label: str) -> str:
    text = str(value)
    if "\\r" in text or "\\n" in text:
        raise ValueError(f"multipart {label} must not contain CR or LF")
    return text.replace('"', "%22")


def _error_code(body: object) -> ${opt("str")}:
    if not _is_dict(body):
        return None
    error = body.get("error")
    nested = error if _is_dict(error) else body
    value = nested.get("code")
    return value if isinstance(value, str) else None


def _error_param(body: object) -> ${opt("str")}:
    if not _is_dict(body):
        return None
    error = body.get("error")
    nested = error if _is_dict(error) else body
    value = nested.get("param")
    return value if isinstance(value, str) else None


def _error_detail(body: object) -> ${opt("str")}:
    """The server's own words about a failure, read from the common error envelopes."""
    if isinstance(body, str):
        text = " ".join(body.split())
        return text[:300] if text else None
    if not _is_dict(body):
        return None
    for holder in (body.get("error"), body):
        if isinstance(holder, str) and holder.strip():
            return holder.strip()[:300]
        if _is_dict(holder):
            for key in ("message", "detail", "title", "error_description", "description"):
                value = holder.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()[:300]
    errors = body.get("errors")
    if _is_list(errors) and errors:
        first = errors[0]
        if isinstance(first, str) and first.strip():
            return first.strip()[:300]
        if _is_dict(first):
            message = first.get("message")
            if isinstance(message, str) and message.strip():
                return message.strip()[:300]
    return None


def _status_message(status: int, body: object, request_id: ${opt("str")}) -> str:
    """\`Error code: 404 - No such customer (request id req_123)\`."""
    detail = _error_detail(body)
    reason = httpx.codes.get_reason_phrase(status) if status else ""
    head = f"Error code: {status}" + (f" {reason}" if reason and not detail else "")
    text = f"{head} - {detail}" if detail else head
    return text + (f" (request id {request_id})" if request_id else "")


def _retry_after_ms(headers: Mapping[str, str]) -> ${opt("float")}:
    raw_ms = headers.get("Retry-After-Ms")
    if raw_ms is None:
        raw_ms = headers.get("retry-after-ms")
    if raw_ms is not None:
        try:
            value = float(raw_ms)
            if math.isfinite(value) and value >= 0:
                return value
        except (TypeError, ValueError):
            pass
    raw = headers.get("Retry-After")
    if raw is None:
        raw = headers.get("retry-after")
    if raw is None:
        return None
    try:
        seconds = float(raw)
        return seconds * 1000.0 if math.isfinite(seconds) and seconds >= 0 else None
    except (TypeError, ValueError):
        try:
            return max(0.0, (parsedate_to_datetime(str(raw)).timestamp() - time.time()) * 1000.0)
        except (TypeError, ValueError, OverflowError):
            return None


def _cursor_value(holder: Mapping[str, object], keys: list[str]) -> object:
    for key in keys:
        value = holder.get(key)
        if isinstance(value, str) and value:
            return value
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return value
    return None


def _loose_cursor(page: Mapping[str, object]) -> object:
    """Read the next cursor from the one shared list of names and envelopes."""
    top = _cursor_value(page, ${pyLiteral(ctx.cursorKeys)})
    if top is not None:
        return top
    # A nested next is a cursor. A top-level next is usually a link.
    for envelope in ${pyLiteral(ctx.cursorEnvelopes)}:
        holder = page if not envelope else page.get(envelope)
        if not _is_dict(holder):
            continue
        block = holder.get("pagination")
        if not _is_dict(block):
            continue
        nested = _cursor_value(block, ${pyLiteral(ctx.nestedCursorKeys)})
        if nested is not None:
            return nested
    return None


def _wire_origin(parts: SplitResult) -> tuple[str, str, ${opt("int")}]:
    """URL.origin, which the TypeScript pager compares: host casing and a default port carry no meaning."""
    default = {"http": 80, "https": 443}.get(parts.scheme.lower())
    return (parts.scheme.lower(), (parts.hostname or "").lower(), parts.port or default)


def _continuation_query(next_value: object, base_url: str, path: str, current_query: Mapping[str, Any]) -> ${opt("dict[str, Any]")}:
    if not isinstance(next_value, str) or not next_value:
        return None
    lower = next_value.lower()
    if not (lower.startswith("http://") or lower.startswith("https://") or next_value.startswith(("/", "?", "./", "../")) or "?" in next_value or "/" in next_value):
        return None
    root = base_url[:-1] if base_url.endswith("/") else base_url
    expected_url = root + (path if path.startswith("/") else "/" + path)
    current_url = expected_url + (("?" + urlencode(current_query, doseq=True)) if current_query else "")
    expected = urlsplit(expected_url)
    linked = urlsplit(urljoin(current_url, next_value))
    if (_wire_origin(linked), linked.path) != (_wire_origin(expected), expected.path):
        return None
    out: dict[str, Any] = {}
    for key, value in parse_qsl(linked.query, keep_blank_values=True):
        current: object = out.get(key)
        if key not in out:
            out[key] = value
        elif _is_list(current):
            current.append(value)
        else:
            out[key] = [current, value]
    return out


def _loose_rows(page: object, strict: bool = False) -> list[Any]:
    """Rows for an undeclared itemsPath: the same keys the harness reads."""
    if _is_list(page):
        return page
    if not _is_dict(page):
        return []
    for key in ${pyLiteral(ctx.looseRowKeys)}:
        rows = page.get(key)
        if _is_list(rows):
            return rows
    # One array-valued field outside the error/meta envelope keys is unambiguously the rows.
    skip = ${pyLiteral([...ctx.envelopeSkip])}
    arrays = [value for key, value in page.items() if key not in skip and _is_list(value)]
    if len(arrays) == 1:
        return arrays[0]
    # A paginated page whose rows cannot be located must not read as an empty API. A page with no field at all
    # (an answer with no body, as a spec with no response schema gives) holds no rows.
    if strict and len(page) > 0:
        raise RuntimeError("cannot locate rows in page; keys were [" + ", ".join(str(key) for key in page.keys()) + "]")
    return []


def _pagination_page_key(rows: list[Any]) -> str:
    """Canonical row content used to reject a replayed page before yielding it twice."""
    return json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _last_row_id(rows: list[Any]) -> object:
    """The next cursor of a \`has_more\` page that names none: its last row's id (Stripe and Resend style)."""
    last: object = rows[-1] if rows else None
    if _is_dict(last):
        value = last.get("id")
        if (isinstance(value, str) and value) or (isinstance(value, int) and not isinstance(value, bool)):
            return value
    return None


def _has_more_next(page: object, rows: list[Any]) -> object:
    """The continuation of a \`has_more\` page that names no cursor: its last row's id, or a last_id beside the rows."""
    if not _is_page(page) or (page.get("has_more") is not True and page.get("hasMore") is not True):
        return None
    row_id = _last_row_id(rows)
    if row_id is not None:
        return row_id
    for key in ("last_id", "lastId"):
        value = page.get(key)
        if isinstance(value, str) and value:
            return value
    return None


def _retry_delay(attempt: int, headers: Mapping[str, str]) -> float:
    retry_after_ms = _retry_after_ms(headers)
    if retry_after_ms is not None:
        return min(60.0, retry_after_ms / 1000.0)
    base = min(2.0 ** attempt, 8.0)
    jitter = random.random() * 0.2 * base
    return max(0.0, base - jitter)


def _is_credential(value: object) -> bool:
    if isinstance(value, (BearerAuth, ApiKeyAuth, BasicAuth)):
        return True
    return _is_dict(value) and value.get("kind") in ("bearer", "apiKey", "basic")


def _origin(url: str) -> tuple[str, str, ${opt("int")}]:
    """Effective HTTP origin: scheme and host case-insensitive, default ports explicit.
    http://API.example.com:80 and http://api.example.com are the same origin."""
    parts = urlsplit(url)
    scheme = (parts.scheme or "").lower()
    try:
        port = parts.port
    except ValueError:
        port = None
    if port is None:
        port = {"http": 80, "https": 443}.get(scheme)
    return (scheme, (parts.hostname or "").lower(), port)


def _credential_kind(value: object) -> object:
    return value.get("kind") if _is_dict(value) else getattr(value, "kind", None)


def _credential_value(value: object, name: str, default: object = None) -> object:
    return value.get(name, default) if _is_dict(value) else getattr(value, name, default)


def _legacy_credential(token: ${opt("str")}, scheme: Mapping[str, Any]) -> ${opt("AuthCredential")}:
    if not token:
        return None
    kind = scheme.get("kind")
    if kind == "basic":
        username, separator, password = token.partition(":")
        return BasicAuth(username, password if separator else "")
    if kind == "apiKey":
        return ApiKeyAuth(token)
    return BearerAuth(token)


def _provider_for(configured: object, scheme_name: str, alternative_size: int) -> object:
    if _is_mapping(configured) and not _is_credential(configured):
        return configured.get(scheme_name)
    return configured if alternative_size == 1 else None


def _has_explicit_auth(url: str, headers: Mapping[str, str], scheme: Mapping[str, Any]) -> bool:
    lowered = {str(key).lower(): str(value) for key, value in headers.items()}
    kind = scheme.get("kind")
    if kind in ("bearer", "basic"):
        return "authorization" in lowered
    if kind != "apiKey" or not scheme.get("name"):
        return False
    wire_name = str(scheme.get("name"))
    if scheme.get("in") == "query":
        return any(key == wire_name for key, _value in parse_qsl(urlsplit(url).query, keep_blank_values=True))
    if scheme.get("in") == "cookie":
        return any(part.strip().startswith(wire_name + "=") for part in lowered.get("cookie", "").split(";") if part.strip())
    return wire_name.lower() in lowered


def _apply_credentials(url: str, headers: dict[str, str], resolved: list[tuple[Mapping[str, Any], object]]) -> tuple[str, dict[str, str]]:
    parsed = urlsplit(url)
    query = list(parse_qsl(parsed.query, keep_blank_values=True))
    query_names = {key for key, _ in query}
    for scheme, credential in resolved:
        kind = scheme.get("kind")
        if kind == "bearer" and "authorization" not in {key.lower() for key in headers}:
            raw = str(_credential_value(credential, "token", ""))
            headers["authorization"] = raw if " " in raw else "Bearer " + raw
        elif kind == "basic" and "authorization" not in {key.lower() for key in headers}:
            raw = str(_credential_value(credential, "username", "")) + ":" + str(_credential_value(credential, "password", ""))
            headers["authorization"] = "Basic " + base64.b64encode(raw.encode()).decode()
        elif kind == "apiKey":
            wire_name = scheme.get("name")
            value = str(_credential_value(credential, "value", ""))
            if scheme.get("in") == "query" and wire_name and wire_name not in query_names:
                query.append((str(wire_name), value))
                query_names.add(str(wire_name))
            elif scheme.get("in") == "cookie" and wire_name:
                current = headers.get("cookie", "")
                present = any(part.strip().startswith(str(wire_name) + "=") for part in current.split(";") if part.strip())
                if not present:
                    headers["cookie"] = "; ".join(part for part in (current, str(wire_name) + "=" + value) if part)
            elif wire_name and str(wire_name).lower() not in {key.lower() for key in headers}:
                headers[str(wire_name).lower()] = value
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, urlencode(query, doseq=True), parsed.fragment)), headers


def _response_result(response: httpx.Response, data: _ResponseT) -> ApiResponse[_ResponseT]:
    result = ApiResponse(data, response, response.headers.get(_REQUEST_ID_HEADER))
    _CAPTURED_RESPONSE.set(result)
    return result


def _captured_with_data(data: _ResponseT) -> ApiResponse[_ResponseT]:
    captured = _CAPTURED_RESPONSE.get()
    if captured is None:
        raise RuntimeError("no response was captured for this call")
    return ApiResponse(data, captured.response, captured.request_id)


def _is_text_media(content_type: str) -> bool:
    """Media types decoded to str. JSON and event streams are handled before this; the rest are bytes."""
    return content_type.startswith("text/") or any(marker in content_type for marker in ("xml", "x-www-form-urlencoded", "javascript", "yaml", "csv", "html"))`;
}

export function exceptionsModule(ctx: PyRuntimeContext): string {
  const { opt } = ctx;
  const head = `headers: ${opt("Mapping[str, str]")} = None, response: ${opt("httpx.Response")} = None`;
  const status = (name: string, doc: string, type: string, extra = "") => `class ${name}(ApiError):
    """${doc}"""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, ${head}) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), ${JSON.stringify(type)}, response=response)${extra}`;
  return `class ApiError(RuntimeError):
    """Base class for every error a request can raise.

    \`str(error)\` reads \`Error code: 404 - <server message> (request id <id>)\` for an
    HTTP error and names the failure for a transport error.

    Attributes:
        status: HTTP status code, or 0 when no response arrived.
        message: The text of \`str(error)\`.
        body: Parsed response body, with credential-like fields redacted.
        request_id: The response's request id header, when the server sent one.
        headers: Response headers, with credentials redacted.
        code: Machine-readable error code from the body, when present.
        type: Error category, such as \`not_found\` or \`timeout\`.
        response: The httpx response, when one arrived.
    """

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("Mapping[str, str]")} = None, code: ${opt("str")} = None, type: ${opt("str")} = None, cause: object = None, message: ${opt("str")} = None, response: ${opt("httpx.Response")} = None) -> None:
        self.status: int = status
        self.body: object = _redact_body(body)
        self.request_id: ${opt("str")} = request_id
        self.headers: dict[str, str] = _redact_headers(headers or {})
        self.code: ${opt("str")} = code if code is not None else _error_code(body)
        self.type: ${opt("str")} = type
        self.response: ${opt("httpx.Response")} = response
        self.__cause__: ${opt("BaseException")}
        if cause is not None:
            self.__cause__ = cause if isinstance(cause, BaseException) else RuntimeError(str(cause))
        self.message: str = message if message is not None else _status_message(status, self.body, request_id)
        super().__init__(self.message)

    @property
    def status_code(self) -> int:
        """Alias of \`status\`, the name httpx and most SDKs use."""
        return self.status

    def __reduce__(self) -> tuple[Any, ...]:
        # copy and pickle rebuild the error from its attributes. The default would call
        # __init__ again with the message as \`status\` (and subclasses take other arguments).
        return (_restore_error, (type(self), self.args), dict(self.__dict__))


def _restore_error(cls: type[ApiError], args: tuple[object, ...]) -> ApiError:
    """Recreate an error for copy and pickle without running __init__; its attributes follow."""
    error = cls.__new__(cls)
    error.args = args
    return error


${status("AuthenticationError", "The server rejected the supplied authentication (401).", "authentication_error")}


${status("ForbiddenError", "The authenticated caller lacks permission (403).", "permission_error")}


class RateLimitError(ApiError):
    """The server rate limited the request (429).

    \`retry_after\` is the server's hint in seconds, like every other duration in this SDK, and
    \`retry_after_ms\` the same hint in milliseconds. Both are None when the server sent none.
    """

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, ${head}, retry_after: ${opt("float")} = None) -> None:
        super().__init__(status, body, request_id, headers, _error_code(body), "rate_limit_error", response=response)
        hinted_ms = retry_after * 1000.0 if retry_after is not None else _retry_after_ms(headers or {})
        self.retry_after_ms: ${opt("float")} = hinted_ms
        self.retry_after: ${opt("float")} = hinted_ms / 1000.0 if hinted_ms is not None else None


${status("BadRequestError", "The server rejected the request as invalid (400). \`param\` names the field when the body says.", "invalid_request", `
        self.param: ${opt("str")} = _error_param(body)`)}


class UnprocessableEntityError(BadRequestError):
    """The request was well formed but could not be processed (422)."""

    def __init__(self, status: int, body: object = None, request_id: ${opt("str")} = None, ${head}) -> None:
        super().__init__(status, body, request_id, headers, response)
        self.type: ${opt("str")} = "unprocessable_entity"


class ApiConnectionError(ApiError):
    """The transport could not complete the request: no HTTP response arrived."""

    def __init__(self, cause: object = None) -> None:
        reason = type(cause).__name__ if isinstance(cause, BaseException) else ""
        super().__init__(0, {"error": "connection failed"}, None, None, None, "connection_error", cause, "Connection error" + (f" ({reason})" if reason else "") + ": no response from the server.")


class ApiTimeoutError(ApiConnectionError):
    """The request exceeded its configured timeout. A subclass of ApiConnectionError."""

    def __init__(self, cause: object = None) -> None:
        ApiError.__init__(self, 0, {"error": "timeout"}, None, None, None, "timeout", cause, "Request timed out.")
        self.aborted: bool = False


# Kept for code written against earlier kits. Not in __all__, so a star import never
# shadows the builtin TimeoutError.
TimeoutError = ApiTimeoutError


class RequestAbortedError(ApiError):
    """The caller cancelled or aborted the request."""

    def __init__(self, cause: object = None) -> None:
        super().__init__(0, {"error": "request aborted"}, None, None, None, "request_aborted", cause, "Request aborted by the caller.")
        self.aborted: bool = True


class AuthProviderError(ApiError):
    """No credential could be resolved, or a caller-provided authentication provider failed."""

    def __init__(self, message: str, cause: object = None) -> None:
        super().__init__(0, {"error": message}, None, None, None, "auth_provider_error", cause, message)


class ResponseDecodeError(ApiError):
    """A successful response could not be decoded as declared."""

    def __init__(self, status: int, headers: Mapping[str, str], request_id: ${opt("str")} = None, cause: object = None) -> None:
        reason = type(cause).__name__ if isinstance(cause, BaseException) else "invalid body"
        message = f"Error code: {status} - response body could not be decoded ({reason})" + (f" (request id {request_id})" if request_id else "")
        super().__init__(status, {"error": "invalid response body"}, request_id, dict(headers.items()), None, "response_decode_error", cause, message)


class PaginationError(ApiError):
    """A pager could not continue safely: the server repeated a page, or said there is more without a way to reach it."""

    def __init__(self, message: str) -> None:
        super().__init__(0, {"error": message}, None, None, None, "pagination_error", None, message)


${status("InternalServerError", "The server returned an internal failure (5xx).", "server_error")}


${status("NotFoundError", "The requested resource was not found (404).", "not_found")}


${status("ConflictError", "The request conflicted with current server state (409).", "conflict")}


class GraphqlError(ApiError):
    """A GraphQL response carried errors or omitted the selected field."""

    def __init__(self, status: int, errors: object = None, partial_data: object = None, request_id: ${opt("str")} = None, headers: ${opt("Mapping[str, str]")} = None) -> None:
        super().__init__(status, {"errors": errors}, request_id, headers, None, "graphql_error")
        self.errors: object = _redact_body(errors)
        self.partial_data: object = _redact_body(partial_data)


def _graphql_unwrap(payload: object, field: str, last_response: object) -> object:
    """A GraphQL error or missing selected field fails and preserves partial data."""
    data = payload.get("data") if _is_dict(payload) else None
    errors = payload.get("errors") if _is_dict(payload) else None
    record: dict[str, object] = last_response if _is_dict(last_response) else {}
    raw_status = record.get("status", 200)
    status = int(raw_status) if isinstance(raw_status, (int, float, str)) else 200
    raw_request_id = record.get("request_id")
    request_id = raw_request_id if isinstance(raw_request_id, str) else None
    raw_headers = record.get("headers")
    headers = {str(key): str(value) for key, value in raw_headers.items()} if _is_dict(raw_headers) else {}
    if errors:
        if _is_dict(last_response):
            last_response["graphql_errors"] = _redact_body(errors)
        raise GraphqlError(status, errors, data, request_id, headers)
    if not _is_dict(data) or field not in data:
        raise GraphqlError(status, [{"message": f'GraphQL response carried neither data for "{field}" nor an error'}], data, request_id, headers)
    return data[field]


def _error_from_status(status: int, body: object = None, request_id: ${opt("str")} = None, headers: ${opt("Mapping[str, str]")} = None, response: ${opt("httpx.Response")} = None) -> ApiError:
    hdrs = dict(headers.items()) if headers is not None else {}
    if status == 401:
        return AuthenticationError(status, body, request_id, hdrs, response)
    if status == 403:
        return ForbiddenError(status, body, request_id, hdrs, response)
    if status == 429:
        return RateLimitError(status, body, request_id, hdrs, response)
    if status == 400:
        return BadRequestError(status, body, request_id, hdrs, response)
    if status == 422:
        return UnprocessableEntityError(status, body, request_id, hdrs, response)
    if status == 404:
        return NotFoundError(status, body, request_id, hdrs, response)
    if status == 409:
        return ConflictError(status, body, request_id, hdrs, response)
    if status >= 500:
        return InternalServerError(status, body, request_id, hdrs, response)
    return ApiError(status, body, request_id, hdrs, response=response)`;
}

export function streamingModule(ctx: PyRuntimeContext): string {
  const { opt } = ctx;
  const parse = `def _sse_value(payload: str) -> object:
    try:
        return json.loads(payload)
    except Exception:
        return payload


def _sse_line(raw: Union[str, bytes, bytearray]) -> str:
    line = raw.decode() if isinstance(raw, (bytes, bytearray)) else raw
    return line.rstrip("\\r\\n")


def _sse_frames(lines: Iterable[Union[str, bytes, bytearray]], on_id: Callable[[str], None]) -> Iterator[object]:
    data: list[str] = []
    event_id: ${opt("str")} = None
    for raw in lines:
        line = _sse_line(raw)
        if line == "":
            payload = "\\n".join(data)
            data = []
            if payload and payload != "[DONE]":
                # Committed at dispatch, as EventSource does, so a resume asks for what comes after.
                if event_id is not None:
                    on_id(event_id)
                yield _sse_value(payload)
            event_id = None
        elif line.startswith("data:"):
            value = line[5:]
            data.append(value[1:] if value.startswith(" ") else value)
        elif line.startswith("id:"):
            event_id = line[3:].strip()
    payload = "\\n".join(data)
    if payload and payload != "[DONE]":
        if event_id is not None:
            on_id(event_id)
        yield _sse_value(payload)


def _parse_sse(text: str) -> list[object]:
    """Decode a fully buffered event-stream body into its event payloads."""
    return list(_sse_frames(text.splitlines(), lambda _event_id: None))`;
  if (!ctx.stream) return parse;
  return `${parse}


async def _asse_frames(lines: AsyncIterator[str], on_id: Callable[[str], None]) -> AsyncGenerator[object, None]:
    data: list[str] = []
    event_id: ${opt("str")} = None
    async for raw in lines:
        line = _sse_line(raw)
        if line == "":
            payload = "\\n".join(data)
            data = []
            if payload and payload != "[DONE]":
                if event_id is not None:
                    on_id(event_id)
                yield _sse_value(payload)
            event_id = None
        elif line.startswith("data:"):
            value = line[5:]
            data.append(value[1:] if value.startswith(" ") else value)
        elif line.startswith("id:"):
            event_id = line[3:].strip()
    payload = "\\n".join(data)
    if payload and payload != "[DONE]":
        if event_id is not None:
            on_id(event_id)
        yield _sse_value(payload)


class _SseStream:
    """A live Server-Sent Events response. Use inside \`with\`; events decode as they arrive."""

    def __init__(self, open_response: Callable[[], httpx.Response], on_id: Callable[[str], None]) -> None:
        self._open_response = open_response
        self._on_id = on_id
        self._response: ${opt("httpx.Response")} = None
        self._events: ${opt("Iterator[object]")} = None
        self.last_event_id: ${opt("str")} = None

    def _record_id(self, event_id: str) -> None:
        self.last_event_id = event_id
        self._on_id(event_id)

    def __enter__(self) -> _SseStream:
        self._response = self._open_response()
        self._events = _sse_frames(self._response.iter_lines(), self._record_id)
        return self

    def __iter__(self) -> _SseStream:
        if self._events is None:
            raise RuntimeError("use stream inside with")
        return self

    def __next__(self) -> object:
        if self._events is None:
            raise RuntimeError("use stream inside with")
        try:
            return next(self._events)
        except httpx.TimeoutException as cause:
            self.close()
            raise ApiTimeoutError(cause) from cause
        except httpx.TransportError as cause:
            self.close()
            raise ApiConnectionError(cause) from cause

    def close(self) -> None:
        response, self._response = self._response, None
        self._events = None
        if response is not None:
            response.close()

    def __exit__(self, exc_type: object, exc: object, traceback: object) -> None:
        self.close()


class _AsyncSseStream:
    """A live Server-Sent Events response. Use inside \`async with\`."""

    def __init__(self, open_response: Callable[[], Awaitable[httpx.Response]], on_id: Callable[[str], None]) -> None:
        self._open_response = open_response
        self._on_id = on_id
        self._response: ${opt("httpx.Response")} = None
        self._events: ${opt("AsyncGenerator[object, None]")} = None
        self.last_event_id: ${opt("str")} = None

    def _record_id(self, event_id: str) -> None:
        self.last_event_id = event_id
        self._on_id(event_id)

    async def __aenter__(self) -> _AsyncSseStream:
        response = await self._open_response()
        self._response = response
        self._events = _asse_frames(response.aiter_lines(), self._record_id)
        return self

    def __aiter__(self) -> _AsyncSseStream:
        return self

    async def __anext__(self) -> object:
        if self._events is None:
            raise RuntimeError("use stream inside async with")
        try:
            return await self._events.__anext__()
        except asyncio.CancelledError:
            await self.aclose()
            raise
        except httpx.TimeoutException as cause:
            await self.aclose()
            raise ApiTimeoutError(cause) from cause
        except httpx.TransportError as cause:
            await self.aclose()
            raise ApiConnectionError(cause) from cause

    async def aclose(self) -> None:
        events, self._events = self._events, None
        response, self._response = self._response, None
        if events is not None:
            await events.aclose()
        if response is not None:
            await response.aclose()

    async def __aexit__(self, exc_type: object, exc: object, traceback: object) -> None:
        await self.aclose()`;
}

/**
 * One core for both clients. `_BaseClient` holds configuration, request
 * preparation, the retry budget, response decoding and the retry decision. The
 * sync and async transports differ only in the calls that block or await.
 */
export function baseClientModule(ctx: PyRuntimeContext): string {
  const { opt } = ctx;
  const requestArgs = `method: str, path: str, body: object = None, query: ${opt("Mapping[str, Any]")} = None, retry: bool = False, extra_headers: ${opt("Mapping[str, object]")} = None, extra_cookies: ${opt("Mapping[str, object]")} = None, max_retries: ${opt("int")} = None, timeout: ${opt("float")} = None, idempotency_key: ${opt("str")} = None, last_event_id: ${opt("str")} = None, form: bool = False, multipart: bool = False, graphql_query: ${opt("str")} = None, graphql_field: ${opt("str")} = None`;
  const authLoop = (asyncMode: boolean) => `    ${asyncMode ? "async " : ""}def _apply_auth(self, url: str, headers: dict[str, str], requirements: list[dict[str, Any]]) -> tuple[str, dict[str, str]]:
        if not requirements:
            return url, headers
        # An anonymous alternative permits the call without credentials, but must not
        # discard auth the caller explicitly configured: authenticated alternatives run first.
        anonymous_allowed = False
        for alternative in requirements:
            required_schemes = alternative.get("schemes", [])
            if not required_schemes:
                anonymous_allowed = True
                continue
            resolved: list[tuple[Mapping[str, Any], object]] = []
            complete = True
            for required in required_schemes:
                scheme_name = required.get("name")
                scheme = _AUTH_SCHEMES.get(scheme_name)
                if not isinstance(scheme, dict) or scheme.get("kind") == "none":
                    complete = False
                    break
                if _has_explicit_auth(url, headers, scheme):
                    continue
                provider = _provider_for(self._auth, scheme_name, len(required_schemes))
                credential: object = None
                if provider is not None:
                    try:
                        credential = provider() if callable(provider) else provider
${asyncMode ? `                        if inspect.isawaitable(credential):
                            credential = await credential
                    except asyncio.CancelledError:
                        raise
                    except BaseException as cause:
                        raise AuthProviderError("authentication provider failed", cause) from cause` : `                    except BaseException as cause:
                        raise AuthProviderError("authentication provider failed", cause) from cause
                    if inspect.isawaitable(credential):
                        close = getattr(credential, "close", None)
                        if callable(close):
                            close()
                        raise AuthProviderError("async authentication provider requires the async client")`}
                elif scheme_name == _LEGACY_AUTH_SCHEME or len(required_schemes) == 1:
                    credential = _legacy_credential(self._token, scheme)
                if credential is None or _credential_kind(credential) != scheme.get("kind"):
                    complete = False
                    break
                resolved.append((scheme, credential))
            if complete:
                return _apply_credentials(url, headers, resolved)
        if anonymous_allowed:
            return url, headers
        raise AuthProviderError(self._missing_credential_message())`;
  const send = (asyncMode: boolean) => `    ${asyncMode ? "async def _asend" : "def _send"}(self, method: str, url: str, data: ${opt("bytes")}, headers: dict[str, str], timeout: Union[float, httpx.Timeout], stream: bool = False) -> httpx.Response:
        current_url = url
        current_method = method
        current_data = data
        current_headers = headers
        auth_query_names = {str(scheme.get("name")) for scheme in _AUTH_SCHEMES.values() if scheme.get("kind") == "apiKey" and scheme.get("in") == "query" and scheme.get("name")}
        for redirects in range(6):
            request = self._http.build_request(current_method, current_url, content=current_data, headers=current_headers, timeout=timeout)
            response = ${asyncMode ? "await " : ""}self._http.send(request, stream=stream, follow_redirects=False)
            if response.status_code not in (301, 302, 303, 307, 308) or not response.headers.get("location"):
                return response
            if redirects == 5:
                ${asyncMode ? "await response.aclose()" : "response.close()"}
                raise ApiConnectionError(ValueError("too many redirects"))
            next_url = urljoin(current_url, response.headers["location"])
            if _origin(next_url) != _origin(current_url):
                ${asyncMode ? "await response.aclose()" : "response.close()"}
                raise ApiConnectionError(ValueError("refused cross-origin redirect from authenticated SDK request"))
            previous_query = dict(parse_qsl(urlsplit(current_url).query, keep_blank_values=True))
            next_parts = urlsplit(next_url)
            next_query = list(parse_qsl(next_parts.query, keep_blank_values=True))
            next_names = {key for key, _value in next_query}
            for name in auth_query_names:
                if name in previous_query and name not in next_names:
                    next_query.append((name, previous_query[name]))
            next_url = urlunsplit((next_parts.scheme, next_parts.netloc, next_parts.path, urlencode(next_query, doseq=True), next_parts.fragment))
            ${asyncMode ? "await response.aclose()" : "response.close()"}
            if response.status_code == 303 or (response.status_code in (301, 302) and current_method == "POST"):
                current_method = "GET"
                current_data = None
                # The body is dropped, so the headers that described it go too.
                current_headers = {key: value for key, value in current_headers.items() if key.lower() not in ("content-type", "content-length")}
            current_url = next_url
        raise ApiConnectionError(ValueError("too many redirects"))`;
  const wait = (asyncMode: boolean) => `    ${asyncMode ? "async " : ""}def _wait_before_retry(self, attempt: int, response: ${opt("httpx.Response")} = None, error: object = None, started: float = 0.0) -> bool:
        retry_after = self._retry_after_seconds(response)
        # A hint longer than the cap is not slept through: the caller gets the error now.
        if retry_after is not None and retry_after > _MAX_RETRY_AFTER_SECONDS:
            return False
        delay: object
        if self._backoff is not None:
            delay = self._backoff({"attempt": attempt, "response": response, "error": error, "retry_after": retry_after})
${asyncMode ? `            if inspect.isawaitable(delay):
                delay = await delay
` : ""}        else:
            delay = retry_after if retry_after is not None else _retry_delay(attempt, {})
        if not isinstance(delay, (int, float)) or isinstance(delay, bool) or not math.isfinite(delay) or delay < 0:  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("retry delay must be a non-negative finite number")
        if time.monotonic() - started + delay > self._max_elapsed_time:
            return False
        _logger.info("%s: retrying in %.2f s (attempt %d, %s)", _logger.name, delay, attempt + 1, f"status {response.status_code}" if response is not None else type(error).__name__)
${asyncMode ? `        try:
            waited = self._sleep(delay)
            if inspect.isawaitable(waited):
                await waited
        except asyncio.CancelledError as cause:
            raise RequestAbortedError(cause) from cause` : `        self._sleep(delay)`}
        return True`;
  const transportFailure = (asyncMode: boolean, indent: string) => `${indent}except httpx.TimeoutException as cause:
${indent}    last = ApiTimeoutError(cause)
${indent}    if not replayable or attempt >= retries or not ${asyncMode ? "await " : ""}self._wait_before_retry(attempt, error=last, started=started):
${indent}        raise last from cause
${indent}    continue
${indent}except httpx.TransportError as cause:
${indent}    last = ApiConnectionError(cause)
${indent}    if not replayable or attempt >= retries or not ${asyncMode ? "await " : ""}self._wait_before_retry(attempt, error=last, started=started):
${indent}        raise last from cause
${indent}    continue`;
  const openSse = (asyncMode: boolean) => ctx.stream ? `

    ${asyncMode ? "async " : ""}def _open_sse(self, ${requestArgs}, auth_requirements: ${opt("list[dict[str, Any]]")} = None) -> httpx.Response:
        """Open a Server-Sent Events response and hand back the live stream, unread."""
        url, headers, data = self._prepare(method, path, body, query, extra_headers, extra_cookies, idempotency_key, "text/event-stream", last_event_id, form, multipart, graphql_query)
        unsafe, retries = self._retry_budget(method, retry, max_retries, headers)
        if self._closed:
            raise RuntimeError("client is closed")
${asyncMode ? "        await self._ensure_http_client()\n" : ""}        timeout_s = self._timeout_for(timeout)
        replayable = retry or not unsafe or _IDEMPOTENCY_HEADER in headers
        last: ${opt("ApiError")} = None
        started = time.monotonic()
        for attempt in range(retries + 1):
            attempt_url, attempt_headers = ${asyncMode ? "await " : ""}self._apply_auth(url, dict(headers), auth_requirements or [])
            try:
                response = ${asyncMode ? "await self._asend" : "self._send"}(method, attempt_url, data, attempt_headers, timeout_s, stream=True)
${asyncMode ? `            except asyncio.CancelledError as cause:
                raise RequestAbortedError(cause) from cause
` : ""}${transportFailure(asyncMode, "            ")}
            request_id = response.headers.get(_REQUEST_ID_HEADER)
            self._record_response(response, request_id)
            if response.status_code >= 400:
                raw_error = ${asyncMode ? "await response.aread()" : "response.read()"}
                ${asyncMode ? "await response.aclose()" : "response.close()"}
                parsed: object
                try:
                    parsed = json.loads(raw_error.decode()) if raw_error else None
                except Exception:
                    parsed = raw_error.decode(errors="replace") if raw_error else None
                last = _error_from_status(response.status_code, parsed, request_id, response.headers, response)
                if not replayable or not self._should_retry(response) or attempt >= retries or not ${asyncMode ? "await " : ""}self._wait_before_retry(attempt, response=response, started=started):
                    raise last
                continue
            if "text/event-stream" not in (response.headers.get("content-type") or "").lower():
                status = response.status_code
                ${asyncMode ? "await response.aclose()" : "response.close()"}
                raise ResponseDecodeError(status, response.headers, request_id, ValueError("expected text/event-stream"))
            return response
        raise last if last else ApiError(0)` : "";
  const request = (asyncMode: boolean) => `    ${asyncMode ? "async def _arequest" : "def _request"}(self, ${requestArgs}, accept: str = "application/json", binary: bool = False, auth_requirements: ${opt("list[dict[str, Any]]")} = None) -> Any:
        url, headers, data = self._prepare(method, path, body, query, extra_headers, extra_cookies, idempotency_key, accept, last_event_id, form, multipart, graphql_query)
        unsafe, retries = self._retry_budget(method, retry, max_retries, headers)
        if self._closed:
            raise RuntimeError("client is closed")
${asyncMode ? "        await self._ensure_http_client()\n" : ""}        timeout_s = self._timeout_for(timeout)
        replayable = retry or not unsafe or _IDEMPOTENCY_HEADER in headers
        last: ${opt("ApiError")} = None
        started = time.monotonic()
        for attempt in range(retries + 1):
            attempt_url, attempt_headers = ${asyncMode ? "await " : ""}self._apply_auth(url, dict(headers), auth_requirements or [])
            self._record_attempt(method, attempt_url, path, attempt_headers)
            try:
                response = ${asyncMode ? "await self._asend" : "self._send"}(method, attempt_url, data, attempt_headers, timeout_s)
${asyncMode ? `            except asyncio.CancelledError as cause:
                raise RequestAbortedError(cause) from cause
` : ""}${transportFailure(asyncMode, "            ")}
            request_id = response.headers.get(_REQUEST_ID_HEADER)
            self._record_response(response, request_id)
            parsed = self._decode(response, accept, request_id, binary)
            if graphql_field is not None and _is_dict(parsed) and parsed.get("errors"):
                _graphql_unwrap(parsed, graphql_field, self.last_response)
            if response.status_code >= 400:
                last = _error_from_status(response.status_code, parsed, request_id, response.headers, response)
                if not replayable or not self._should_retry(response) or attempt >= retries or not ${asyncMode ? "await " : ""}self._wait_before_retry(attempt, response=response, started=started):
                    raise last
                continue
            if graphql_field is not None:
                parsed = _graphql_unwrap(parsed, graphql_field, self.last_response)
            return _response_result(response, parsed).data
        raise last if last else ApiError(0)`;
  const configArgs = `base_url: ${opt("str")}, token: ${opt("str")}, max_retries: ${opt("int")}, timeout: Union[float, httpx.Timeout, None], validate: bool, strict_response_validation: bool, headers: ${opt("Mapping[str, str]")}, max_elapsed_time: ${opt("float")}`;
  const configPass = "base_url=base_url, token=token, max_retries=max_retries, timeout=timeout, validate=validate, strict_response_validation=strict_response_validation, headers=headers, max_elapsed_time=max_elapsed_time";
  return `_SyncClientT = TypeVar("_SyncClientT", bound="SyncAPIClient")
_AsyncClientT = TypeVar("_AsyncClientT", bound="AsyncAPIClient")


class _BaseClient:
    """Configuration and request policy shared by the sync and async clients."""

    def __init__(self, *, ${configArgs}) -> None:
        # Runtime guards for untyped callers; type checkers already enforce these.
        if max_retries is not None and (not isinstance(max_retries, int) or isinstance(max_retries, bool) or max_retries < 0):  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("max_retries must be a non-negative integer")
        if timeout is not None and not isinstance(timeout, httpx.Timeout) and (isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or timeout <= 0):  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("timeout must be a positive number or an httpx.Timeout")
        if max_elapsed_time is not None and (not math.isfinite(max_elapsed_time) or max_elapsed_time <= 0):
            raise TypeError("max_elapsed_time must be a positive number")
        self._validate: bool = validate
        self._strict_response_validation: bool = strict_response_validation
        self._default_headers: dict[str, str] = dict(headers or {})
        self.base_url: str = (base_url if base_url is not None else os.environ.get(_BASE_URL_ENV) or _DEFAULT_BASE_URL).rstrip("/")
        self._token: ${opt("str")} = os.environ.get(_TOKEN_ENV) if token is None else (token or None)
        self._closed: bool = False
        self._max_elapsed_time: float = float("inf") if max_elapsed_time is None else max_elapsed_time
        self.max_retries: ${opt("int")} = max_retries
        self.timeout: Union[float, httpx.Timeout] = _DEFAULT_TIMEOUT if timeout is None else timeout
        self.last_request: ${opt("dict[str, object]")} = None
        self.last_response: ${opt("dict[str, object]")} = None
        self.last_event_id: ${opt("str")} = None

    def _record_attempt(self, method: str, url: str, path: str, headers: Mapping[str, str]) -> None:
        body_record = self.last_request.get("body") if self.last_request is not None else None
        self.last_request = {"method": method, "url": _redact_url(url, path), "headers": _redact_headers(headers), "body": body_record}

    def _record_response(self, response: httpx.Response, request_id: ${opt("str")}) -> None:
        self.last_response = {"status": int(response.status_code), "headers": _redact_headers(response.headers), "request_id": request_id}
        if _logger.isEnabledFor(logging.DEBUG):
            _logger.debug("%s: %s %s -> %d%s", _logger.name, response.request.method, _redact_url(str(response.request.url)), response.status_code, f" (request id {request_id})" if request_id else "")

    def _missing_credential_message(self) -> str:
        return "authentication required; pass token= or auth= to the client, or set the " + _TOKEN_ENV + " environment variable"

    def _set_last_event_id(self, event_id: str) -> None:
        self.last_event_id = event_id

    def _timeout_for(self, timeout: Union[float, httpx.Timeout, None]) -> Union[float, httpx.Timeout]:
        value = self.timeout if timeout is None else timeout
        if isinstance(value, httpx.Timeout):
            return value
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("timeout must be a positive number or an httpx.Timeout")
        return float(value)

    def _prepare(self, method: str, path: str, body: object = None, query: ${opt("Mapping[str, Any]")} = None, extra_headers: ${opt("Mapping[str, object]")} = None, extra_cookies: ${opt("Mapping[str, object]")} = None, idempotency_key: ${opt("str")} = None, accept: str = "application/json", last_event_id: ${opt("str")} = None, form: bool = False, multipart: bool = False, graphql_query: ${opt("str")} = None) -> tuple[str, dict[str, str], ${opt("bytes")}]:
        """Build the url, headers and encoded body for one request. Shared so every path applies the same policy."""
        if isinstance(body, _NotGiven):
            body = None
        url = self.base_url + path
        if query:
            def wire_query(value: object) -> object:
                if isinstance(value, bool):
                    return "true" if value else "false"
                if _is_sequence(value):
                    return [wire_query(item) for item in value]
                return value
            encoded = urlencode({key: wire_query(value) for key, value in query.items() if value is not None}, doseq=True)
            if encoded:
                url = url + ("&" if "?" in url else "?") + encoded
        headers: dict[str, str] = {"accept": accept, "user-agent": _USER_AGENT}
        for key, value in self._default_headers.items():
            headers[key.lower()] = str(value)
        data: ${opt("bytes")} = None
        boundary = ""
        wire_body: object = body
        if graphql_query is not None:
            headers["content-type"] = "application/json"
            variables: object = None if body is JSON_NULL else (body if body is not None else {})
            wire_body = {"query": graphql_query, "variables": variables}
            data = json.dumps(wire_body).encode()
        elif body is JSON_NULL or (method not in ("GET", "HEAD") and body is not None):
            if body is JSON_NULL:
                headers["content-type"] = "application/json"
                wire_body = None
                data = b"null"
            elif multipart:
                pairs = _multipart_pairs(body)
                boundary = _multipart_boundary(pairs)
                segments: list[bytes] = []
                for part_name, part in pairs:
                    safe_key = _safe_multipart_metadata(part_name, "field name")
                    if isinstance(part, Upload):
                        safe_name = _safe_multipart_metadata(part.filename, "filename")
                        safe_type = _safe_multipart_metadata(part.content_type, "content type")
                        head = f'--{boundary}\\r\\nContent-Disposition: form-data; name="{safe_key}"; filename="{safe_name}"\\r\\nContent-Type: {safe_type}\\r\\n\\r\\n'
                        segments.extend((head.encode(), part.data, b"\\r\\n"))
                    elif isinstance(part, (bytes, bytearray, memoryview)):
                        head = f'--{boundary}\\r\\nContent-Disposition: form-data; name="{safe_key}"; filename="blob"\\r\\nContent-Type: application/octet-stream\\r\\n\\r\\n'
                        segments.extend((head.encode(), bytes(part), b"\\r\\n"))
                    else:
                        segments.append(f'--{boundary}\\r\\nContent-Disposition: form-data; name="{safe_key}"\\r\\n\\r\\n{part}\\r\\n'.encode())
                segments.append(f"--{boundary}--\\r\\n".encode())
                headers["content-type"] = f"multipart/form-data; boundary={boundary}"
                data = b"".join(segments)
            elif form:
                headers["content-type"] = "application/x-www-form-urlencoded"
                data = urlencode(_form_pairs(body)).encode()
            else:
                headers["content-type"] = "application/json"
                data = json.dumps(body).encode()
        if extra_headers:
            for header_name, header_value in extra_headers.items():
                if header_value is not None:
                    headers[str(header_name)] = str(header_value)
        if multipart and data is not None:
            for key in list(headers):
                if key.lower() == "content-type":
                    del headers[key]
            headers["content-type"] = f"multipart/form-data; boundary={boundary}"
        if last_event_id is not None and not any(key.lower() == "last-event-id" for key in headers):
            headers["Last-Event-ID"] = str(last_event_id)
        if extra_cookies:
            cookie = "; ".join(f"{_path_seg(key)}={_path_seg(value)}" for key, value in extra_cookies.items() if value is not None)
            if cookie:
                headers["cookie"] = "; ".join(part for part in (headers.get("cookie"), cookie) if part)
        if method not in _SAFE_METHODS:
            existing = next((key for key in headers if key.lower() == _IDEMPOTENCY_HEADER), None)
            supplied = idempotency_key if idempotency_key is not None else (headers[existing] if existing is not None else None)
            if existing is not None:
                del headers[existing]
            if supplied is not None:
                headers[_IDEMPOTENCY_HEADER] = str(supplied)
        self.last_request = {"method": method, "url": _redact_url(url, path), "headers": _redact_headers(headers), "body": _redact_body(wire_body)}
        return url, headers, data

    def _retry_budget(self, method: str, retry: bool, max_retries: ${opt("int")}, headers: Mapping[str, str]) -> tuple[bool, int]:
        """Retries are decided after _prepare: whether a replay is safe depends on the key."""
        unsafe = method not in _SAFE_METHODS
        requested = max_retries if max_retries is not None else (self.max_retries if self.max_retries is not None else (2 if (retry or (unsafe and _IDEMPOTENCY_HEADER in headers)) else 0))
        if not isinstance(requested, int) or isinstance(requested, bool) or requested < 0:  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("max_retries must be a non-negative integer")
        # The key is a ceiling on the budget, not a default the caller can raise past.
        retries = 0 if (unsafe and not retry and _IDEMPOTENCY_HEADER not in headers) else requested
        return unsafe, retries

    def _should_retry(self, response: httpx.Response) -> bool:
        """A server hint (\`x-should-retry\`) wins; otherwise 408, 409, 429 and 5xx retry."""
        hint = (response.headers.get("x-should-retry") or "").strip().lower()
        if hint == "true":
            return True
        if hint == "false":
            return False
        return response.status_code in (408, 409, 429) or response.status_code >= 500

    def _retry_after_seconds(self, response: ${opt("httpx.Response")}) -> ${opt("float")}:
        if response is None:
            return None
        hinted = _retry_after_ms(response.headers)
        return hinted / 1000.0 if hinted is not None else None

    def _decode(self, response: httpx.Response, accept: str, request_id: ${opt("str")}, binary: bool = False) -> object:
        """Decode a buffered body: JSON, event stream, text, or bytes for binary media types.

        \`binary\` is set by an operation that declares a binary success body. Its bytes come
        back as sent, whatever content type the server labels them with, and empty as b"".
        """
        raw = response.content
        if binary and response.status_code < 400:
            return raw
        ctype = (response.headers.get("content-type") or "").lower()
        if response.status_code < 400 and accept == "text/event-stream" and "text/event-stream" not in ctype:
            raise ResponseDecodeError(response.status_code, response.headers, request_id, ValueError("expected text/event-stream"))
        if not raw:
            return {}
        try:
            if "text/event-stream" in ctype:
                return _parse_sse(raw.decode())
            if not ctype or "json" in ctype:
                return json.loads(raw.decode())
            if _is_text_media(ctype) or response.status_code >= 400:
                return raw.decode() if response.status_code < 400 else raw.decode(errors="replace")
            return raw
        except Exception as cause:
            if response.status_code >= 400:
                return raw.decode(errors="replace")
            raise ResponseDecodeError(response.status_code, response.headers, request_id, cause) from cause


class SyncAPIClient(_BaseClient):
    """The synchronous transport: one pooled httpx.Client, retries, redirects and auth."""

    def __init__(self, *, ${configArgs}, auth: ${opt("AuthConfig")}, http_client: ${opt("httpx.Client")}, backoff: ${opt("Backoff")}, sleep: ${opt("Sleep")}) -> None:
        super().__init__(${configPass})
        self._auth: ${opt("AuthConfig")} = auth
        self._http: httpx.Client = http_client if http_client is not None else httpx.Client(follow_redirects=False)
        self._owns_http: bool = http_client is None
        self._backoff: ${opt("Backoff")} = backoff
        self._sleep: Sleep = sleep or time.sleep

    def close(self) -> None:
        """Close the HTTP transport the client created. A caller-supplied http_client stays open."""
        if self._closed:
            return
        self._closed = True
        if self._owns_http:
            self._http.close()

    def __enter__(self: _SyncClientT) -> _SyncClientT:
        if self._closed:
            raise RuntimeError("client is closed")
        return self

    def __exit__(self, exc_type: object, exc: object, traceback: object) -> None:
        self.close()

${authLoop(false)}

${send(false)}

${wait(false)}${openSse(false)}

${request(false)}


class AsyncAPIClient(_BaseClient):
    """The asynchronous transport: one pooled httpx.AsyncClient per event loop."""

    def __init__(self, *, ${configArgs}, auth: ${opt("AsyncAuthConfig")}, http_client: ${opt("httpx.AsyncClient")}, backoff: ${opt("AsyncBackoff")}, sleep: ${opt("AsyncSleep")}) -> None:
        super().__init__(${configPass})
        self._auth: ${opt("AsyncAuthConfig")} = auth
        self._http: httpx.AsyncClient = http_client if http_client is not None else httpx.AsyncClient(follow_redirects=False)
        self._owns_http: bool = http_client is None
        self._http_loop: ${opt("asyncio.AbstractEventLoop")} = None
        self._backoff: ${opt("AsyncBackoff")} = backoff
        self._sleep: AsyncSleep = sleep or asyncio.sleep

    async def aclose(self) -> None:
        """Close the HTTP transport the client created. A caller-supplied http_client stays open."""
        if self._closed:
            return
        self._closed = True
        if self._owns_http:
            if self._http_loop is None or not self._http_loop.is_closed():
                await self._http.aclose()

    async def __aenter__(self: _AsyncClientT) -> _AsyncClientT:
        if self._closed:
            raise RuntimeError("client is closed")
        return self

    async def __aexit__(self, exc_type: object, exc: object, traceback: object) -> None:
        await self.aclose()

    async def _ensure_http_client(self) -> None:
        """Keep one owned pool per event loop; injected clients remain exactly caller-owned."""
        if not self._owns_http:
            return
        loop = asyncio.get_running_loop()
        if self._http_loop is None:
            self._http_loop = loop
            return
        if self._http_loop is loop:
            return
        if not self._http_loop.is_closed():
            raise RuntimeError("async client cannot be shared across active event loops")
        try:
            await self._http.aclose()
        except RuntimeError as cause:
            # httpx marks the pool closed before an asyncio transport tries to
            # schedule its final callback on the already-closed owner loop.
            if "event loop is closed" not in str(cause).lower():
                raise
        self._http = httpx.AsyncClient(follow_redirects=False)
        self._http_loop = loop

${authLoop(true)}

${send(true)}

${wait(true)}${openSse(true)}

${request(true)}


class _SyncRawBase:
    """A handle on the sync transport, shared by the operation-level mixins."""

    def __init__(self, client: SyncAPIClient) -> None:
        self._client = client


class _AsyncRawBase:
    """A handle on the async transport, shared by the operation-level mixins."""

    def __init__(self, client: AsyncAPIClient) -> None:
        self._client = client`;
}
