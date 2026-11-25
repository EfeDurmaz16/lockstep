"""Shapes the runtime is configured with: the kit constants and the request sentinels.

The kit's generated `_constants.py` builds one `KitConstants` value. Nothing else in a kit
is generated for the runtime. The operation descriptor types join this module in a later step.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Mapping, Optional


class _NotGiven:
    """Sentinel type for an omitted optional request value. Distinct from None, which sends null."""

    __slots__ = ()

    def __repr__(self) -> str:
        return "NOT_GIVEN"


NOT_GIVEN = _NotGiven()
NotGiven = _NotGiven


class JsonNull:
    """Explicit JSON null request body. Distinct from an omitted body."""

    __slots__ = ()

    def __repr__(self) -> str:
        return "JSON_NULL"


JSON_NULL = JsonNull()


@dataclass(frozen=True)
class AuthScheme:
    """One declared security scheme: how a credential is placed on the wire.

    `kind` is "bearer", "basic", "apiKey" or "none". For "apiKey", `location` is
    "header", "query" or "cookie" and `name` is the wire name.
    """

    kind: str
    location: str = "header"
    name: str = ""
    scheme: str = ""


@dataclass(frozen=True)
class RetryContract:
    """Retry policy values. Rendered from runtime/contract.json into the constants module; never written in runtime code."""

    max_retries: int
    initial_delay_ms: float
    max_delay_ms: float
    jitter: float
    statuses: tuple[int, ...]
    min_server_status: int
    retry_after_cap_ms: float
    retry_after_header: str
    retry_after_ms_header: str
    should_retry_header: str


@dataclass(frozen=True)
class RuntimeContract:
    """The part of runtime/contract.json the Python runtime reads."""

    retry: RetryContract
    request_timeout_ms: float
    idempotency_header: str
    safe_methods: tuple[str, ...]


@dataclass(frozen=True)
class KitConstants:
    """The values of one kit's constants module: identity, environment names, auth table."""

    product: str
    slug: str
    distribution: str
    version: str
    runtime_version: str
    base_url: str
    base_url_env: str
    credential_env: str
    log_env: str
    user_agent: str
    request_id_headers: tuple[str, ...]
    auth_schemes: Mapping[str, AuthScheme]
    contract: RuntimeContract
    auth_fallback: Optional[str] = None
    graphql_documents: Mapping[str, str] = field(default_factory=lambda: {})
