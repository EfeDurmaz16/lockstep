"""The Lockstep Python runtime: transport, retries, auth, errors, streaming and models for generated kits.

Vendored into a kit as `<import>/_runtime/`. Every file is copied byte for byte except
`_constants.py`, which Lockstep writes from the kit's model. Imports are relative only.
"""

from __future__ import annotations

from ._async._client import AsyncAPIClient, AsyncRawBase
from ._async._oauth import AsyncTokenSource
from ._async._streaming import AsyncStream
from ._auth import ApiKeyAuth, AsyncAuthConfig, AsyncAuthProvider, AuthConfig, AuthCredential, AuthProvider, BasicAuth, BearerAuth
from ._constants import CONSTANTS
from ._descriptor import JSON_NULL, NOT_GIVEN, AuthScheme, JsonNull, KitConstants, NotGiven, RetryContract, RuntimeContract
from ._errors import (
    ApiConnectionError,
    ApiError,
    ApiTimeoutError,
    AuthenticationError,
    AuthProviderError,
    BadRequestError,
    ConflictError,
    ForbiddenError,
    GraphqlError,
    InternalServerError,
    NotFoundError,
    PaginationError,
    RateLimitError,
    RequestAbortedError,
    ResponseDecodeError,
    UnprocessableEntityError,
)
from ._hooks import Hooks
from ._models import BaseModel, construct_type
from ._multipart import Upload
from ._otel import SpanLike, TracerLike
from ._raw import ApiResponse
from ._retry import AsyncBackoff, AsyncSleep, Backoff, RetryContext, Sleep
from ._sync._client import SyncAPIClient, SyncRawBase
from ._sync._oauth import TokenSource
from ._sync._streaming import Stream
from ._webhooks import WebhookVerificationError, verify_webhook

__version__ = CONSTANTS.runtime_version

__all__ = [
    "CONSTANTS",
    "JSON_NULL",
    "NOT_GIVEN",
    "ApiConnectionError",
    "ApiError",
    "ApiKeyAuth",
    "ApiResponse",
    "ApiTimeoutError",
    "AsyncAPIClient",
    "AsyncAuthConfig",
    "AsyncAuthProvider",
    "AsyncBackoff",
    "AsyncRawBase",
    "AsyncSleep",
    "AsyncStream",
    "AsyncTokenSource",
    "AuthConfig",
    "AuthCredential",
    "AuthProvider",
    "AuthProviderError",
    "AuthScheme",
    "AuthenticationError",
    "Backoff",
    "BadRequestError",
    "BaseModel",
    "BasicAuth",
    "BearerAuth",
    "ConflictError",
    "ForbiddenError",
    "GraphqlError",
    "Hooks",
    "InternalServerError",
    "JsonNull",
    "KitConstants",
    "NotFoundError",
    "NotGiven",
    "PaginationError",
    "RateLimitError",
    "RequestAbortedError",
    "ResponseDecodeError",
    "RetryContext",
    "RetryContract",
    "RuntimeContract",
    "Sleep",
    "SpanLike",
    "Stream",
    "SyncAPIClient",
    "SyncRawBase",
    "TokenSource",
    "TracerLike",
    "UnprocessableEntityError",
    "Upload",
    "WebhookVerificationError",
    "construct_type",
    "verify_webhook",
]
