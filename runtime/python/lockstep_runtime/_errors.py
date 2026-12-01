"""The error tree. Every failure a call raises is an ApiError, with one subclass per error kind.

Kinds and class names follow runtime/contract.json (errors.names, python column); a test checks the
two agree. Generated kits subclass these per error code. `str(error)` is safe to log: the credential the
client sent is removed from it, and the body and headers it keeps are redacted.
"""

from __future__ import annotations

from typing import Any, ClassVar, Mapping, Optional, Sequence, Union

import httpx

from ._guards import is_dict, is_list, text_at, value_at

# The places a code and a message are looked up when the descriptor names none, first hit wins. The TypeScript
# and Go runtimes look in the same places (runtime/ts/src/errors.ts CODE_PATHS and MESSAGE_PATHS).
_CODE_PATHS = (("error", "code"), ("error", "type"), ("code",), ("type",), ("error_code",), ("errorCode",), ("name",))
_MESSAGE_PATHS = (
    ("error", "message"), ("message",), ("detail",), ("error_message",), ("errorMessage",), ("error_description",), ("title",),
)


# The default of ApiError(raw_body=...): the raw body is the body.
_SAME: Any = object()


class ApiError(Exception):
    """Base class of every error a call can raise.

    Attributes:
        kind: the language-neutral error kind ("not-found", "timeout", ...).
        status: the HTTP status, or None when no response arrived.
        code: the machine-readable error code from the body, when there is one.
        message: the text of `str(error)`.
        request_id: the request id header of the response, when the server sent one.
        retryable: whether the client would retry this failure.
        body: the error body, redacted: the API's declared error model when the kit declares one and the body
            decodes as it (leniently, like a success body), else the body as received.
        raw_body: the error body as received (parsed JSON, else text), redacted.
        headers: the response headers, redacted.
        doc_url: a documentation link for the code, when the kit has one.
        response: the httpx response, when one arrived.
    """

    kind: ClassVar[str] = "api"

    def __init__(self, message: str, *, status: Optional[int] = None, code: Optional[str] = None, request_id: Optional[str] = None, retryable: bool = False, body: object = None, headers: Optional[Mapping[str, str]] = None, doc_url: Optional[str] = None, response: Optional[httpx.Response] = None, raw_body: object = _SAME) -> None:
        super().__init__(message)
        self.message: str = message
        self.status: Optional[int] = status
        self.code: Optional[str] = code
        self.request_id: Optional[str] = request_id
        self.retryable: bool = retryable
        self._body: object = body
        self.raw_body: object = body if raw_body is _SAME else raw_body
        self.headers: dict[str, str] = dict(headers or {})
        self.doc_url: Optional[str] = doc_url
        self.response: Optional[httpx.Response] = response

    @property
    def body(self) -> object:
        """The error body; a kit with a declared error schema narrows this type to its model."""
        return self._body

    @property
    def status_code(self) -> Optional[int]:
        """Alias of `status`, the name httpx and most SDKs use."""
        return self.status

    def __reduce__(self) -> tuple[Any, ...]:
        # copy and pickle rebuild the error from its attributes, without running __init__ again.
        return (_restore_error, (type(self), self.args), dict(self.__dict__))


def _restore_error(cls: type[ApiError], args: tuple[object, ...]) -> ApiError:
    error = cls.__new__(cls)
    error.args = args
    return error


class BadRequestError(ApiError):
    """The server rejected the request as invalid (400)."""

    kind = "bad-request"


class AuthenticationError(ApiError):
    """The server rejected the credential (401)."""

    kind = "authentication"


class ForbiddenError(ApiError):
    """The credential lacks permission (403)."""

    kind = "permission-denied"


class NotFoundError(ApiError):
    """The resource was not found (404)."""

    kind = "not-found"


class ConflictError(ApiError):
    """The request conflicted with the current state (409)."""

    kind = "conflict"


class UnprocessableEntityError(BadRequestError):
    """The request was well formed but could not be processed (422)."""

    kind = "unprocessable"


class RateLimitError(ApiError):
    """The server rate limited the request (429)."""

    kind = "rate-limit"


class InternalServerError(ApiError):
    """The server failed (5xx)."""

    kind = "server"


class ApiConnectionError(ApiError):
    """No HTTP response arrived: the connection failed or was cut."""

    kind = "connection"


class ApiTimeoutError(ApiConnectionError):
    """An attempt exceeded its timeout. A subclass of ApiConnectionError."""

    kind = "timeout"


class RequestAbortedError(ApiError):
    """The caller cancelled the call."""

    kind = "aborted"


class RedirectRefusedError(ApiError):
    """The server redirected to another origin, or a page link pointed there, and the client did not follow."""

    kind = "redirect-refused"


class MissingCredentialError(ApiError):
    """No credential could be found for a call that needs one. Raised before anything is sent."""

    kind = "missing-credential"


class ResponseDecodeError(ApiError):
    """A successful response could not be decoded."""

    kind = "decode"


class ValidationError(ApiError):
    """A value was refused before sending (a path segment, an upload), or a strict response did not validate."""

    kind = "validation"


class StreamError(ApiError):
    """The stream reported an error event."""

    kind = "stream"


class LogicalError(ApiError):
    """A 2xx whose body reports failure through the success field the API declares (``{"ok": false}``). Its kind is "api"."""


ERROR_CLASSES: Mapping[str, type[ApiError]] = {
    cls.kind: cls
    for cls in (
        BadRequestError, AuthenticationError, ForbiddenError, NotFoundError, ConflictError, UnprocessableEntityError, RateLimitError,
        InternalServerError, ApiError, ApiConnectionError, ApiTimeoutError, RequestAbortedError, RedirectRefusedError,
        MissingCredentialError, ResponseDecodeError, ValidationError, StreamError,
    )
}


def error_code_of(body: object, path: Optional[Sequence[Union[str, int]]] = None) -> Optional[str]:
    """The error code: at the declared path, else at the common places."""
    if path:
        return text_at(body, path)
    for candidate in _CODE_PATHS:
        found = text_at(body, candidate)
        if found is not None:
            return found
    return None


def error_message_of(body: object, path: Optional[Sequence[Union[str, int]]] = None) -> Optional[str]:
    """The server's own words about a failure: at the declared path, else at the common places."""
    if path:
        found = value_at(body, path)
        return " ".join(found.split())[:500] if isinstance(found, str) and found.strip() else None
    if isinstance(body, str):
        text = " ".join(body.split())
        return text[:500] or None
    if not is_dict(body):
        return None
    if isinstance(body.get("error"), str) and str(body["error"]).strip():
        return str(body["error"]).strip()[:500]
    for candidate in _MESSAGE_PATHS:
        found = value_at(body, candidate)
        if isinstance(found, str) and found.strip():
            return " ".join(found.split())[:500]
    errors = body.get("errors")
    if is_list(errors) and errors:
        first = errors[0]
        if isinstance(first, str) and first.strip():
            return first.strip()[:500]
        if is_dict(first) and isinstance(first.get("message"), str):
            return str(first["message"])[:500]
    return None


def status_message(status: int, code: Optional[str], detail: Optional[str], request_id: Optional[str], doc_url: Optional[str]) -> str:
    """`<status> <code>: <message> (request id <id>)` plus ` See <docUrl>`."""
    head = f"{status} {code}" if code else str(status)
    text = f"{head}: {detail or httpx.codes.get_reason_phrase(status) or 'error'}"
    if request_id:
        text += f" (request id {request_id})"
    if doc_url:
        text += f" See {doc_url}"
    return text
