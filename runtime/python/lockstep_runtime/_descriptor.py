"""What the runtime is configured with: the kit constants, the operation descriptors and the call inputs.

A kit's generated `_constants.py` holds one JSON value, the KitConstants the generator renders from the
kit's model (camelCase keys, the same value the TypeScript and Go runtimes get), and builds it with
`kit_constants`. Each generated method passes one static `OperationDescriptor` (the data the generator
computes once per operation) to the client with the caller's `CallInput` and `RequestOptions`.
"""

from __future__ import annotations

from collections import abc
from dataclasses import dataclass, field
from typing import List, Mapping, Optional, Sequence, Tuple, Union, cast

from typing_extensions import Literal, NotRequired, Required, TypedDict

from ._guards import is_dict, is_int, is_list, is_number


class _NotGiven:
    """Sentinel type for an omitted optional value. Distinct from None, which sends null."""

    __slots__ = ()

    def __repr__(self) -> str:
        return "NOT_GIVEN"

    def __bool__(self) -> bool:
        return False


NOT_GIVEN = _NotGiven()
NotGiven = _NotGiven


class JsonNull:
    """Sentinel type for a request body that is JSON null: the body option JSON_NULL sends the bytes `null`."""

    __slots__ = ()

    def __repr__(self) -> str:
        return "JSON_NULL"


JSON_NULL = JsonNull()


def optional_body(fields: Mapping[str, object]) -> object:
    """The body of an optional body's fields: NOT_GIVEN, no body at all, when the caller gave none of them."""
    return NOT_GIVEN if all(isinstance(value, NotGiven) for value in fields.values()) else fields


class ConstantsError(ValueError):
    """The constants module does not hold a KitConstants value of the shape this runtime reads."""


# ---------------------------------------------------------------- kit constants


@dataclass(frozen=True)
class AuthScheme:
    """One declared security scheme. `kind` is bearer, basic, header, query or cookie; `name` is the wire name."""

    id: str
    kind: str
    name: str
    env: str


@dataclass(frozen=True)
class AuthFallback:
    """The credential sent when the spec declares no usable scheme: bearer, or a named header."""

    kind: str
    name: str
    env: str


@dataclass(frozen=True)
class OAuthSettings:
    token_url: str
    scopes: Tuple[str, ...]
    client_id_env: str
    client_secret_env: str


@dataclass(frozen=True)
class ApiVersion:
    header: str
    value: str


@dataclass(frozen=True)
class StreamDialect:
    """How a Server-Sent Events stream of this API ends, what it drops and how it reports an error."""

    sentinel: Optional[str]
    skip_events: Tuple[str, ...]
    error_event: Optional[str]
    error_code_path: Tuple[str, ...]
    error_message_path: Tuple[str, ...]


@dataclass(frozen=True)
class RetryContract:
    max_retries: int
    initial_delay_ms: float
    max_delay_ms: float
    jitter: float
    statuses: Tuple[int, ...]
    min_server_status: int
    retry_after_cap_ms: float
    retry_after_header: str
    retry_after_ms_header: str
    should_retry_header: str
    attempt_header: str
    max_total_delay_ms: float
    budget_window_ms: float
    budget_max_retries: int


@dataclass(frozen=True)
class RuntimeContract:
    """runtime/contract.json, as the constants module carries it (the key prefix already resolved)."""

    retry: RetryContract
    request_timeout_ms: float
    idempotency_key_prefix: str
    unsafe_methods: Tuple[str, ...]
    request_id_headers: Tuple[str, ...]
    platform_suffixes: Mapping[str, str]
    log_suffix: str
    deprecation_headers: Tuple[str, ...]
    redact_headers: Tuple[str, ...]
    redact_query_pattern: str
    redact_body_pattern: str
    stream_dialects: Mapping[str, StreamDialect]
    error_by_status: Mapping[int, str]
    error_names: Mapping[str, str]
    webhook_tolerance_s: int


@dataclass(frozen=True)
class KitConstants:
    """The values of one kit's constants module. The only generated input of the runtime."""

    product: str
    slug: str
    version: str
    runtime_version: str
    base_url: str
    base_url_env: str
    credential_env: str
    extra_credential_env: Mapping[str, str]
    log_env: str
    user_agent: str
    platform_header_prefix: Optional[str]
    request_id_headers: Tuple[str, ...]
    api_version: Optional[ApiVersion]
    auth_schemes: Tuple[AuthScheme, ...]
    auth_fallback: Optional[AuthFallback]
    default_auth: Tuple[Tuple[str, ...], ...]
    auth_required: bool
    oauth: Optional[OAuthSettings]
    stream_dialect: StreamDialect
    error_doc_url: Optional[str]
    contract: RuntimeContract

    def scheme(self, scheme_id: str) -> Optional[AuthScheme]:
        for scheme in self.auth_schemes:
            if scheme.id == scheme_id:
                return scheme
        return None


def _get(data: Mapping[str, object], key: str, where: str) -> object:
    if key not in data:
        raise ConstantsError(f"{where}.{key} is missing")
    return data[key]


def _obj(data: Mapping[str, object], key: str, where: str) -> dict[str, object]:
    value = _get(data, key, where)
    if not is_dict(value):
        raise ConstantsError(f"{where}.{key} must be an object")
    return value


def _str(data: Mapping[str, object], key: str, where: str) -> str:
    value = _get(data, key, where)
    if not isinstance(value, str):
        raise ConstantsError(f"{where}.{key} must be a string")
    return value


def _opt_str(data: Mapping[str, object], key: str, where: str) -> Optional[str]:
    return _str(data, key, where) if key in data else None


def _num(data: Mapping[str, object], key: str, where: str) -> float:
    value = _get(data, key, where)
    if not is_number(value):
        raise ConstantsError(f"{where}.{key} must be a number")
    return float(value)


def _int(data: Mapping[str, object], key: str, where: str) -> int:
    value = _get(data, key, where)
    if not is_int(value):
        raise ConstantsError(f"{where}.{key} must be an integer")
    return value


def _strs(data: Mapping[str, object], key: str, where: str, default: Optional[Tuple[str, ...]] = None) -> Tuple[str, ...]:
    if key not in data and default is not None:
        return default
    value = _get(data, key, where)
    if not is_list(value) or not all(isinstance(item, str) for item in value):
        raise ConstantsError(f"{where}.{key} must be a list of strings")
    return tuple(cast(List[str], value))


def _str_map(data: Mapping[str, object], key: str, where: str) -> dict[str, str]:
    value = _obj(data, key, where)
    out: dict[str, str] = {}
    for name, item in value.items():
        if not isinstance(item, str):
            raise ConstantsError(f"{where}.{key}.{name} must be a string")
        out[name] = item
    return out


def _dialect(data: Mapping[str, object], where: str) -> StreamDialect:
    return StreamDialect(
        sentinel=_opt_str(data, "sentinel", where),
        skip_events=_strs(data, "skipEvents", where, ()),
        error_event=_opt_str(data, "errorEvent", where),
        error_code_path=_strs(data, "errorCodePath", where, ()),
        error_message_path=_strs(data, "errorMessagePath", where, ()),
    )


def _placement(value: object, where: str) -> Tuple[str, str]:
    if value in ("bearer", "basic"):
        return str(value), ""
    if is_dict(value) and len(value) == 1:
        kind, name = next(iter(value.items()))
        if kind in ("header", "query", "cookie") and isinstance(name, str):
            return kind, name
    raise ConstantsError(f"{where}.placement must be bearer, basic or one of header, query, cookie")


def runtime_contract(data: Mapping[str, object]) -> RuntimeContract:
    """Parse runtime/contract.json (or the copy a constants module carries)."""
    where = "contract"
    retry = _obj(data, "retry", where)
    headers = _obj(retry, "headers", "contract.retry")
    budget = _obj(retry, "budget", "contract.retry")
    statuses = _get(retry, "statuses", "contract.retry")
    if not is_list(statuses) or not all(is_int(item) for item in statuses):
        raise ConstantsError("contract.retry.statuses must be a list of integers")
    errors = _obj(data, "errors", where)
    by_status: dict[int, str] = {}
    for status, kind in _str_map(errors, "byStatus", "contract.errors").items():
        by_status[int(status)] = kind
    names: dict[str, str] = {}
    for kind, spelled in _obj(errors, "names", "contract.errors").items():
        if not is_dict(spelled) or not isinstance(spelled.get("python"), str):
            raise ConstantsError(f"contract.errors.names.{kind}.python must be a string")
        names[kind] = str(spelled["python"])
    redact = _obj(data, "redact", where)
    dialects = {name: _dialect(cast(Mapping[str, object], value), f"contract.streamDialects.{name}") for name, value in _obj(data, "streamDialects", where).items() if is_dict(value)}
    idempotency = _obj(data, "idempotency", where)
    return RuntimeContract(
        retry=RetryContract(
            max_retries=_int(retry, "maxRetries", "contract.retry"),
            initial_delay_ms=_num(retry, "initialDelayMs", "contract.retry"),
            max_delay_ms=_num(retry, "maxDelayMs", "contract.retry"),
            jitter=_num(retry, "jitter", "contract.retry"),
            statuses=tuple(cast(List[int], statuses)),
            min_server_status=_int(retry, "minServerStatus", "contract.retry"),
            retry_after_cap_ms=_num(retry, "retryAfterCapMs", "contract.retry"),
            retry_after_header=_str(headers, "retryAfter", "contract.retry.headers"),
            retry_after_ms_header=_str(headers, "retryAfterMs", "contract.retry.headers"),
            should_retry_header=_str(headers, "shouldRetry", "contract.retry.headers"),
            attempt_header=_str(retry, "attemptHeader", "contract.retry"),
            max_total_delay_ms=_num(retry, "maxTotalDelayMs", "contract.retry"),
            budget_window_ms=_num(budget, "windowMs", "contract.retry.budget"),
            budget_max_retries=_int(budget, "maxRetries", "contract.retry.budget"),
        ),
        request_timeout_ms=_num(_obj(data, "timeouts", where), "requestMs", "contract.timeouts"),
        idempotency_key_prefix=_str(idempotency, "keyPrefix", "contract.idempotency"),
        unsafe_methods=_strs(idempotency, "unsafeMethods", "contract.idempotency"),
        request_id_headers=_strs(data, "requestIdHeaders", where),
        platform_suffixes=_str_map(_obj(data, "platform", where), "suffixes", "contract.platform"),
        log_suffix=_str(_obj(data, "env", where), "logSuffix", "contract.env"),
        deprecation_headers=_strs(_obj(data, "deprecation", where), "headers", "contract.deprecation"),
        redact_headers=_strs(redact, "headers", "contract.redact"),
        redact_query_pattern=_str(redact, "queryNamePattern", "contract.redact"),
        redact_body_pattern=_str(redact, "bodyKeyPattern", "contract.redact"),
        stream_dialects=dialects,
        error_by_status=by_status,
        error_names=names,
        webhook_tolerance_s=_int(_obj(data, "webhooks", where), "toleranceS", "contract.webhooks"),
    )


def kit_constants(data: Mapping[str, object]) -> KitConstants:
    """Build the KitConstants of a kit from the JSON value the generator renders. Raises ConstantsError on a bad shape."""
    where = "constants"
    schemes: list[AuthScheme] = []
    raw_schemes = _get(data, "authSchemes", where)
    if not is_list(raw_schemes):
        raise ConstantsError("constants.authSchemes must be a list")
    for index, raw in enumerate(raw_schemes):
        if not is_dict(raw):
            raise ConstantsError(f"constants.authSchemes.{index} must be an object")
        kind, name = _placement(raw.get("placement"), f"constants.authSchemes.{index}")
        schemes.append(AuthScheme(id=_str(raw, "id", where), kind=kind, name=name, env=_str(raw, "env", where)))
    fallback: Optional[AuthFallback] = None
    if "authFallback" in data:
        raw_fallback = _obj(data, "authFallback", where)
        kind, name = _placement(raw_fallback.get("placement"), "constants.authFallback")
        fallback = AuthFallback(kind=kind, name=name, env=_str(raw_fallback, "env", "constants.authFallback"))
    default_auth = _get(data, "defaultAuth", where)
    if not is_list(default_auth) or not all(is_list(group) and all(isinstance(item, str) for item in group) for group in default_auth):
        raise ConstantsError("constants.defaultAuth must be a list of lists of scheme ids")
    oauth: Optional[OAuthSettings] = None
    if "oauth" in data:
        raw_oauth = _obj(data, "oauth", where)
        oauth = OAuthSettings(
            token_url=_str(raw_oauth, "tokenUrl", "constants.oauth"),
            scopes=_strs(raw_oauth, "scopes", "constants.oauth"),
            client_id_env=_str(raw_oauth, "clientIdEnv", "constants.oauth"),
            client_secret_env=_str(raw_oauth, "clientSecretEnv", "constants.oauth"),
        )
    api_version: Optional[ApiVersion] = None
    if "apiVersion" in data:
        raw_version = _obj(data, "apiVersion", where)
        api_version = ApiVersion(header=_str(raw_version, "header", "constants.apiVersion"), value=_str(raw_version, "value", "constants.apiVersion"))
    auth_required = _get(data, "authRequired", where)
    if not isinstance(auth_required, bool):
        raise ConstantsError("constants.authRequired must be a boolean")
    return KitConstants(
        product=_str(data, "product", where),
        slug=_str(data, "slug", where),
        version=_str(data, "version", where),
        runtime_version=_str(data, "runtimeVersion", where),
        base_url=_str(data, "baseUrl", where),
        base_url_env=_str(data, "baseUrlEnv", where),
        credential_env=_str(data, "credentialEnv", where),
        extra_credential_env=_str_map(data, "extraCredentialEnv", where),
        log_env=_str(data, "logEnv", where),
        user_agent=_str(data, "userAgent", where),
        platform_header_prefix=_opt_str(data, "platformHeaderPrefix", where),
        request_id_headers=_strs(data, "requestIdHeaders", where),
        api_version=api_version,
        auth_schemes=tuple(schemes),
        auth_fallback=fallback,
        default_auth=tuple(tuple(cast(List[str], group)) for group in default_auth),
        auth_required=auth_required,
        oauth=oauth,
        stream_dialect=_dialect(_obj(data, "streamDialect", where), "constants.streamDialect"),
        error_doc_url=_opt_str(data, "errorDocUrl", where),
        contract=runtime_contract(_obj(data, "contract", where)),
    )


# ---------------------------------------------------------------- operation descriptors

# The Python rendering of OperationDescriptorData (src/emit/descriptor.ts): plain data with the same
# camelCase keys, written by the kit writer as a dict literal. `in` is a keyword, hence the functional form.
ValuePath = Sequence[Union[str, int]]
DescriptorField = TypedDict("DescriptorField", {"wire": Required[str], "in": Required[str], "style": NotRequired[str], "explode": NotRequired[bool], "nullable": NotRequired[bool]})
DescriptorSlot = TypedDict("DescriptorSlot", {"in": str, "name": str})


class DescriptorBody(TypedDict, total=False):
    encoding: Required[str]
    contentType: Required[str]
    files: Sequence[str]


class DescriptorResponse(TypedDict, total=False):
    kind: Required[str]
    flag: DescriptorSlot


class CursorStep(TypedDict):
    kind: Literal["cursor"]
    param: DescriptorSlot
    next: ValuePath
    done: NotRequired[ValuePath]


class AfterIdStep(TypedDict):
    kind: Literal["afterId"]
    param: DescriptorSlot
    id: ValuePath
    hasMore: ValuePath


class PageNumberStep(TypedDict):
    kind: Literal["page"]
    param: DescriptorSlot
    start: int
    current: NotRequired[ValuePath]
    totalPages: NotRequired[ValuePath]
    next: NotRequired[ValuePath]


class OffsetStep(TypedDict):
    kind: Literal["offset"]
    param: DescriptorSlot
    total: NotRequired[ValuePath]


class LinkHeaderStep(TypedDict):
    kind: Literal["linkHeader"]


class NextUrlStep(TypedDict):
    kind: Literal["nextUrl"]
    next: ValuePath


DescriptorPageStep = Union[CursorStep, AfterIdStep, PageNumberStep, OffsetStep, LinkHeaderStep, NextUrlStep]


class DescriptorPage(TypedDict, total=False):
    step: Required[DescriptorPageStep]
    items: Required[ValuePath]
    limit: DescriptorSlot


class DescriptorIdempotency(TypedDict):
    header: str
    mint: bool


class DescriptorDispatch(TypedDict, total=False):
    query: Mapping[str, str]
    headers: Mapping[str, str]


class DescriptorErrorPaths(TypedDict, total=False):
    code: ValuePath
    message: ValuePath


class DescriptorGraphql(TypedDict):
    document: str
    field: str


class OperationDescriptor(TypedDict, total=False):
    """One operation, as the runtime sends it. Built once by the generator (descriptorOf); never edited at run time."""

    id: Required[str]
    key: str
    method: Required[str]
    path: Required[str]
    fields: Required[Sequence[DescriptorField]]
    body: DescriptorBody
    response: Required[DescriptorResponse]
    accept: str
    page: DescriptorPage
    retry: Required[str]
    idempotency: DescriptorIdempotency
    auth: Union[Sequence[Sequence[str]], Literal["none"]]
    dispatch: DescriptorDispatch
    errorStatuses: Sequence[Union[int, str]]
    errorPaths: DescriptorErrorPaths
    deprecated: Union[str, bool]
    renamedFrom: Sequence[str]
    graphql: DescriptorGraphql
    logicalError: str


def page_of(op: OperationDescriptor) -> DescriptorPage:
    page = op.get("page")
    if page is None:
        raise ValueError(f"{op['id']} is not a paginated operation")
    return page


def descriptor_of(data: object) -> OperationDescriptor:
    """Check the keys every runtime path reads, for a descriptor that arrives as JSON (the vector host)."""
    if not is_dict(data):
        raise ValueError("an operation descriptor must be an object")
    for key, kind in (("id", str), ("method", str), ("path", str), ("retry", str), ("fields", list), ("response", dict)):
        if not isinstance(data.get(key), kind):
            raise ValueError(f"descriptor.{key} must be a {kind.__name__}")
    return cast(OperationDescriptor, data)


# ---------------------------------------------------------------- call inputs and options


def _empty() -> dict[str, object]:
    return {}


@dataclass(frozen=True)
class CallInput:
    """The caller's values for one call, keyed by wire name. The descriptor says where each one goes."""

    path: Mapping[str, object] = field(default_factory=_empty)
    query: Mapping[str, object] = field(default_factory=_empty)
    headers: Mapping[str, object] = field(default_factory=_empty)
    cookies: Mapping[str, object] = field(default_factory=_empty)
    body: object = NOT_GIVEN


# A per-call header set to None deletes a header the client would send.
HeaderValues = Mapping[str, Optional[str]]


@dataclass(frozen=True)
class RequestOptions:
    """Per-call overrides. Unset fields (NOT_GIVEN) take the client's value."""

    extra_headers: Optional[HeaderValues] = None
    extra_query: Optional[Mapping[str, object]] = None
    extra_body: Optional[Mapping[str, object]] = None
    timeout: Union[float, None, NotGiven] = NOT_GIVEN
    max_retries: Union[int, NotGiven] = NOT_GIVEN
    idempotency_key: Optional[str] = None
    page_token: Optional[str] = None
    body: Union[Mapping[str, object], JsonNull, NotGiven] = NOT_GIVEN


def make_options(
    *,
    extra_headers: Optional[HeaderValues] = None,
    extra_query: Optional[Mapping[str, object]] = None,
    extra_body: Optional[Mapping[str, object]] = None,
    timeout: Union[float, None, NotGiven] = NOT_GIVEN,
    max_retries: Union[int, NotGiven] = NOT_GIVEN,
    idempotency_key: Optional[str] = None,
    page_token: Optional[str] = None,
    body: Union[Mapping[str, object], JsonNull, NotGiven] = NOT_GIVEN,
) -> RequestOptions:
    """The keyword arguments every generated method takes, as one value. `timeout` is in seconds."""
    if not isinstance(max_retries, NotGiven) and (not is_int(max_retries) or max_retries < 0):
        raise ValueError("max_retries must be a non-negative integer")
    if not isinstance(timeout, NotGiven) and timeout is not None and (not is_number(timeout) or timeout <= 0):
        raise ValueError("timeout must be a positive number of seconds or None")
    if not isinstance(body, (NotGiven, JsonNull, abc.Mapping)):  # pyright: ignore[reportUnnecessaryIsInstance]
        raise TypeError("body must be a JSON object or JSON_NULL; JSON_NULL, not None, sends null")
    return RequestOptions(extra_headers=extra_headers, extra_query=extra_query, extra_body=extra_body, timeout=timeout, max_retries=max_retries, idempotency_key=idempotency_key, page_token=page_token, body=body)

