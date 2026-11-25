"""The error tree. Every failure a call can raise is an ApiError; subclasses by status and by transport failure."""

from __future__ import annotations

from typing import Any, Mapping, Optional

import httpx

from ._constants import CONSTANTS
from ._guards import is_dict, is_list
from ._redact import redact_body, redact_headers
from ._retry import retry_after_ms


def error_code(body: object) -> Optional[str]:
    if not is_dict(body):
        return None
    error = body.get("error")
    nested = error if is_dict(error) else body
    value = nested.get("code")
    return value if isinstance(value, str) else None


def error_param(body: object) -> Optional[str]:
    if not is_dict(body):
        return None
    error = body.get("error")
    nested = error if is_dict(error) else body
    value = nested.get("param")
    return value if isinstance(value, str) else None


def error_detail(body: object) -> Optional[str]:
    """The server's own words about a failure, read from the common error envelopes."""
    if isinstance(body, str):
        text = " ".join(body.split())
        return text[:300] if text else None
    if not is_dict(body):
        return None
    for holder in (body.get("error"), body):
        if isinstance(holder, str) and holder.strip():
            return holder.strip()[:300]
        if is_dict(holder):
            for key in ("message", "detail", "title", "error_description", "description"):
                value = holder.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()[:300]
    errors = body.get("errors")
    if is_list(errors) and errors:
        first = errors[0]
        if isinstance(first, str) and first.strip():
            return first.strip()[:300]
        if is_dict(first):
            message = first.get("message")
            if isinstance(message, str) and message.strip():
                return message.strip()[:300]
    return None


def status_message(status: int, body: object, request_id: Optional[str]) -> str:
    """`Error code: 404 - No such customer (request id req_123)`."""
    detail = error_detail(body)
    reason = httpx.codes.get_reason_phrase(status) if status else ""
    head = f"Error code: {status}" + (f" {reason}" if reason and not detail else "")
    text = f"{head} - {detail}" if detail else head
    return text + (f" (request id {request_id})" if request_id else "")


class ApiError(RuntimeError):
    """Base class for every error a request can raise.

    `str(error)` reads `Error code: 404 - <server message> (request id <id>)` for an
    HTTP error and names the failure for a transport error.

    Attributes:
        status: HTTP status code, or 0 when no response arrived.
        message: The text of `str(error)`.
        body: Parsed response body, with credential-like fields redacted.
        request_id: The response's request id header, when the server sent one.
        headers: Response headers, with credentials redacted.
        code: Machine-readable error code from the body, when present.
        type: Error category, such as `not_found` or `timeout`.
        response: The httpx response, when one arrived.
    """

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, code: Optional[str] = None, type: Optional[str] = None, cause: object = None, message: Optional[str] = None, response: Optional[httpx.Response] = None) -> None:
        self.status: int = status
        self.body: object = redact_body(body)
        self.request_id: Optional[str] = request_id
        self.headers: dict[str, str] = redact_headers(headers or {})
        self.code: Optional[str] = code if code is not None else error_code(body)
        self.type: Optional[str] = type
        self.response: Optional[httpx.Response] = response
        self.__cause__: Optional[BaseException]
        if cause is not None:
            self.__cause__ = cause if isinstance(cause, BaseException) else RuntimeError(str(cause))
        self.message: str = message if message is not None else status_message(status, self.body, request_id)
        super().__init__(self.message)

    @property
    def status_code(self) -> int:
        """Alias of `status`, the name httpx and most SDKs use."""
        return self.status

    def __reduce__(self) -> tuple[Any, ...]:
        # copy and pickle rebuild the error from its attributes. The default would call
        # __init__ again with the message as `status` (and subclasses take other arguments).
        return (_restore_error, (type(self), self.args), dict(self.__dict__))


def _restore_error(cls: type[ApiError], args: tuple[object, ...]) -> ApiError:
    """Recreate an error for copy and pickle without running __init__; its attributes follow."""
    error = cls.__new__(cls)
    error.args = args
    return error


class AuthenticationError(ApiError):
    """The server rejected the supplied authentication (401)."""

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None) -> None:
        super().__init__(status, body, request_id, headers, error_code(body), "authentication_error", response=response)


class ForbiddenError(ApiError):
    """The authenticated caller lacks permission (403)."""

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None) -> None:
        super().__init__(status, body, request_id, headers, error_code(body), "permission_error", response=response)


class RateLimitError(ApiError):
    """The server rate limited the request (429).

    `retry_after` is the server's hint in seconds, like every other duration in this SDK, and
    `retry_after_ms` the same hint in milliseconds. Both are None when the server sent none.
    """

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None, retry_after: Optional[float] = None) -> None:
        super().__init__(status, body, request_id, headers, error_code(body), "rate_limit_error", response=response)
        hinted_ms = retry_after * 1000.0 if retry_after is not None else retry_after_ms(headers or {}, CONSTANTS.contract.retry)
        self.retry_after_ms: Optional[float] = hinted_ms
        self.retry_after: Optional[float] = hinted_ms / 1000.0 if hinted_ms is not None else None


class BadRequestError(ApiError):
    """The server rejected the request as invalid (400). `param` names the field when the body says."""

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None) -> None:
        super().__init__(status, body, request_id, headers, error_code(body), "invalid_request", response=response)
        self.param: Optional[str] = error_param(body)


class UnprocessableEntityError(BadRequestError):
    """The request was well formed but could not be processed (422)."""

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None) -> None:
        super().__init__(status, body, request_id, headers, response)
        self.type: Optional[str] = "unprocessable_entity"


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

    def __init__(self, status: int, headers: Mapping[str, str], request_id: Optional[str] = None, cause: object = None) -> None:
        reason = type(cause).__name__ if isinstance(cause, BaseException) else "invalid body"
        message = f"Error code: {status} - response body could not be decoded ({reason})" + (f" (request id {request_id})" if request_id else "")
        super().__init__(status, {"error": "invalid response body"}, request_id, dict(headers.items()), None, "response_decode_error", cause, message)


class PaginationError(ApiError):
    """A pager could not continue safely: the server repeated a page, or said there is more without a way to reach it."""

    def __init__(self, message: str) -> None:
        super().__init__(0, {"error": message}, None, None, None, "pagination_error", None, message)


class InternalServerError(ApiError):
    """The server returned an internal failure (5xx)."""

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None) -> None:
        super().__init__(status, body, request_id, headers, error_code(body), "server_error", response=response)


class NotFoundError(ApiError):
    """The requested resource was not found (404)."""

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None) -> None:
        super().__init__(status, body, request_id, headers, error_code(body), "not_found", response=response)


class ConflictError(ApiError):
    """The request conflicted with current server state (409)."""

    def __init__(self, status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None) -> None:
        super().__init__(status, body, request_id, headers, error_code(body), "conflict", response=response)


class GraphqlError(ApiError):
    """A GraphQL response carried errors or omitted the selected field."""

    def __init__(self, status: int, errors: object = None, partial_data: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None) -> None:
        super().__init__(status, {"errors": errors}, request_id, headers, None, "graphql_error")
        self.errors: object = redact_body(errors)
        self.partial_data: object = redact_body(partial_data)


def graphql_unwrap(payload: object, field: str, last_response: object) -> object:
    """A GraphQL error or missing selected field fails and preserves partial data."""
    data = payload.get("data") if is_dict(payload) else None
    errors = payload.get("errors") if is_dict(payload) else None
    record: dict[str, object] = last_response if is_dict(last_response) else {}
    raw_status = record.get("status", 200)
    status = int(raw_status) if isinstance(raw_status, (int, float, str)) else 200
    raw_request_id = record.get("request_id")
    request_id = raw_request_id if isinstance(raw_request_id, str) else None
    raw_headers = record.get("headers")
    headers = {str(key): str(value) for key, value in raw_headers.items()} if is_dict(raw_headers) else {}
    if errors:
        if is_dict(last_response):
            last_response["graphql_errors"] = redact_body(errors)
        raise GraphqlError(status, errors, data, request_id, headers)
    if not is_dict(data) or field not in data:
        raise GraphqlError(status, [{"message": f'GraphQL response carried neither data for "{field}" nor an error'}], data, request_id, headers)
    return data[field]


def error_from_status(status: int, body: object = None, request_id: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, response: Optional[httpx.Response] = None) -> ApiError:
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
    return ApiError(status, body, request_id, hdrs, response=response)
