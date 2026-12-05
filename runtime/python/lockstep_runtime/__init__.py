"""The Python runtime of generated kits: transport, retries, auth, errors, pages, streams and models for generated kits.

Vendored into a kit as `<import>/_runtime/`. Every file is copied byte for byte except `_constants.py`,
which the generator writes from the kit's model. Imports are relative only. Importing it imports no
OpenTelemetry package and starts no thread.
"""

from __future__ import annotations

from ._async._client import AsyncAPIClient
from ._async._oauth import AsyncTokenSource
from ._async._pagination import AsyncPage, AsyncPaginator
from ._async._streaming import AsyncStream, AsyncStreamedResponse
from ._constants import CONSTANTS
from ._descriptor import (
    JSON_NULL,
    NOT_GIVEN,
    ApiVersion,
    AuthFallback,
    AuthScheme,
    CallInput,
    ConstantsError,
    JsonNull,
    KitConstants,
    NotGiven,
    OAuthSettings,
    OperationDescriptor,
    RequestOptions,
    RetryContract,
    RuntimeContract,
    StreamDialect,
    descriptor_of,
    kit_constants,
    make_options,
    optional_body,
    runtime_contract,
)
from ._errors import (
    ERROR_CLASSES,
    ApiConnectionError,
    ApiError,
    ApiTimeoutError,
    AuthenticationError,
    BadRequestError,
    ConflictError,
    ForbiddenError,
    InternalServerError,
    LogicalError,
    MissingCredentialError,
    NotFoundError,
    RateLimitError,
    RedirectRefusedError,
    RequestAbortedError,
    ResponseDecodeError,
    StreamError,
    UnprocessableEntityError,
    ValidationError,
)
from ._hooks import HookContext, Hooks, RetryInfo
from ._models import BaseModel, construct_type, validate_type
from ._multipart import Upload
from ._otel import SpanLike, TracerLike
from ._raw import ApiResponse, WithRawResponse, WithStreamingResponse, to_raw_response_wrapper, to_streamed_response_wrapper
from ._response import BinaryResponse
from ._sync._client import SyncAPIClient
from ._sync._oauth import TokenSource
from ._sync._pagination import SyncPage, SyncPaginator
from ._sync._streaming import Stream, StreamedResponse
from ._webhooks import WebhookVerificationError, sign_webhook, verify_hmac_webhook, verify_webhook

__version__ = CONSTANTS.runtime_version

__all__ = [
    "CONSTANTS",
    "ERROR_CLASSES",
    "NOT_GIVEN",
    "ApiConnectionError",
    "ApiError",
    "ApiResponse",
    "ApiTimeoutError",
    "ApiVersion",
    "AsyncAPIClient",
    "AsyncPage",
    "AsyncPaginator",
    "AsyncStream",
    "AsyncStreamedResponse",
    "AsyncTokenSource",
    "AuthFallback",
    "AuthScheme",
    "AuthenticationError",
    "BadRequestError",
    "BaseModel",
    "BinaryResponse",
    "CallInput",
    "ConflictError",
    "ConstantsError",
    "ForbiddenError",
    "HookContext",
    "Hooks",
    "InternalServerError",
    "JSON_NULL",
    "JsonNull",
    "KitConstants",
    "LogicalError",
    "MissingCredentialError",
    "NotFoundError",
    "NotGiven",
    "OAuthSettings",
    "OperationDescriptor",
    "RateLimitError",
    "RedirectRefusedError",
    "RequestAbortedError",
    "RequestOptions",
    "ResponseDecodeError",
    "RetryContract",
    "RetryInfo",
    "RuntimeContract",
    "SpanLike",
    "Stream",
    "StreamDialect",
    "StreamError",
    "StreamedResponse",
    "SyncAPIClient",
    "SyncPage",
    "SyncPaginator",
    "TokenSource",
    "TracerLike",
    "UnprocessableEntityError",
    "Upload",
    "ValidationError",
    "WebhookVerificationError",
    "WithRawResponse",
    "WithStreamingResponse",
    "construct_type",
    "descriptor_of",
    "kit_constants",
    "make_options",
    "optional_body",
    "runtime_contract",
    "sign_webhook",
    "to_raw_response_wrapper",
    "to_streamed_response_wrapper",
    "validate_type",
    "verify_hmac_webhook",
    "verify_webhook",
]
