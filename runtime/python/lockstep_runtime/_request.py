"""Request building and the policy shared by the sync and async clients: URL, query, headers, bodies, decode."""

from __future__ import annotations

import json
import logging
import math
import os
from typing import Any, Mapping, Optional, Union
from urllib.parse import quote, urlencode, urlsplit

import httpx

from ._constants import CONSTANTS
from ._descriptor import JSON_NULL, KitConstants, NotGiven
from ._errors import ResponseDecodeError
from ._guards import is_sequence
from ._log import logger
from ._multipart import encode_multipart, form_pairs
from ._redact import redact_body, redact_headers, redact_url
from ._retry import retry_after_seconds, retry_budget, should_retry
from ._sse import parse_sse


def path_seg(value: object) -> str:
    return quote(str(value), safe="-_.!~*'()")


def path_param(value: object, name: str) -> str:
    """A path parameter as one URL segment.

    An empty value or a dot segment is refused: `get("")` would request the collection and
    `get("..")` the parent path, which httpx normalizes away, so the call would reach another
    resource with the caller's credentials.
    """
    text = str(value)
    if text in ("", ".", ".."):
        raise ValueError(f"path parameter {name} cannot be {text!r}")
    return path_seg(text)


def origin(url: str) -> tuple[str, str, Optional[int]]:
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


def is_text_media(content_type: str) -> bool:
    """Media types decoded to str. JSON and event streams are handled before this; the rest are bytes."""
    return content_type.startswith("text/") or any(marker in content_type for marker in ("xml", "x-www-form-urlencoded", "javascript", "yaml", "csv", "html"))


def request_id_of(headers: Mapping[str, str], names: tuple[str, ...]) -> Optional[str]:
    """The first request id header of the kit's list that the response carries."""
    for name in names:
        value = headers.get(name)
        if value is not None:
            return value
    return None


def _wire_query(value: object) -> object:
    if isinstance(value, bool):
        return "true" if value else "false"
    if is_sequence(value):
        return [_wire_query(item) for item in value]
    return value


class BaseClient:
    """Configuration and request policy shared by the sync and async clients."""

    def __init__(self, *, base_url: Optional[str], token: Optional[str], max_retries: Optional[int], timeout: Union[float, httpx.Timeout, None], validate: bool, strict_response_validation: bool, headers: Optional[Mapping[str, str]], max_elapsed_time: Optional[float], constants: KitConstants = CONSTANTS) -> None:
        # Runtime guards for untyped callers; type checkers already enforce these.
        if max_retries is not None and (not isinstance(max_retries, int) or isinstance(max_retries, bool) or max_retries < 0):  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("max_retries must be a non-negative integer")
        if timeout is not None and not isinstance(timeout, httpx.Timeout) and (isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or timeout <= 0):  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("timeout must be a positive number or an httpx.Timeout")
        if max_elapsed_time is not None and (not math.isfinite(max_elapsed_time) or max_elapsed_time <= 0):
            raise TypeError("max_elapsed_time must be a positive number")
        self._constants: KitConstants = constants
        self._validate: bool = validate
        self._strict_response_validation: bool = strict_response_validation
        self._default_headers: dict[str, str] = dict(headers or {})
        self.base_url: str = (base_url if base_url is not None else os.environ.get(constants.base_url_env) or constants.base_url).rstrip("/")
        self._token: Optional[str] = os.environ.get(constants.credential_env) if token is None else (token or None)
        self._closed: bool = False
        self._max_elapsed_time: float = float("inf") if max_elapsed_time is None else max_elapsed_time
        self.max_retries: Optional[int] = max_retries
        self.timeout: Union[float, httpx.Timeout] = constants.contract.request_timeout_ms / 1000.0 if timeout is None else timeout
        self.last_request: Optional[dict[str, object]] = None
        self.last_response: Optional[dict[str, object]] = None
        self.last_event_id: Optional[str] = None

    def _request_id(self, response: httpx.Response) -> Optional[str]:
        return request_id_of(response.headers, self._constants.request_id_headers)

    def _record_attempt(self, method: str, url: str, path: str, headers: Mapping[str, str]) -> None:
        body_record = self.last_request.get("body") if self.last_request is not None else None
        self.last_request = {"method": method, "url": redact_url(url, path), "headers": redact_headers(headers), "body": body_record}

    def _record_response(self, response: httpx.Response, request_id: Optional[str]) -> None:
        self.last_response = {"status": int(response.status_code), "headers": redact_headers(response.headers), "request_id": request_id}
        if logger.isEnabledFor(logging.DEBUG):
            logger.debug("%s: %s %s -> %d%s", logger.name, response.request.method, redact_url(str(response.request.url)), response.status_code, f" (request id {request_id})" if request_id else "")

    def _set_last_event_id(self, event_id: str) -> None:
        self.last_event_id = event_id

    def _timeout_for(self, timeout: Union[float, httpx.Timeout, None]) -> Union[float, httpx.Timeout]:
        value = self.timeout if timeout is None else timeout
        if isinstance(value, httpx.Timeout):
            return value
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:  # pyright: ignore[reportUnnecessaryIsInstance]
            raise TypeError("timeout must be a positive number or an httpx.Timeout")
        return float(value)

    def _prepare(self, method: str, path: str, body: object = None, query: Optional[Mapping[str, Any]] = None, extra_headers: Optional[Mapping[str, object]] = None, extra_cookies: Optional[Mapping[str, object]] = None, idempotency_key: Optional[str] = None, accept: str = "application/json", last_event_id: Optional[str] = None, form: bool = False, multipart: bool = False, graphql_query: Optional[str] = None) -> tuple[str, dict[str, str], Optional[bytes]]:
        """Build the url, headers and encoded body for one request. Shared so every path applies the same policy."""
        if isinstance(body, NotGiven):
            body = None
        url = self.base_url + path
        if query:
            encoded = urlencode({key: _wire_query(value) for key, value in query.items() if value is not None}, doseq=True)
            if encoded:
                url = url + ("&" if "?" in url else "?") + encoded
        headers: dict[str, str] = {"accept": accept, "user-agent": self._constants.user_agent}
        for key, value in self._default_headers.items():
            headers[key.lower()] = str(value)
        data: Optional[bytes] = None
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
                data, boundary = encode_multipart(body)
                headers["content-type"] = f"multipart/form-data; boundary={boundary}"
            elif form:
                headers["content-type"] = "application/x-www-form-urlencoded"
                data = urlencode(form_pairs(body)).encode()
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
            cookie = "; ".join(f"{path_seg(key)}={path_seg(value)}" for key, value in extra_cookies.items() if value is not None)
            if cookie:
                headers["cookie"] = "; ".join(part for part in (headers.get("cookie"), cookie) if part)
        contract = self._constants.contract
        if method not in contract.safe_methods:
            existing = next((key for key in headers if key.lower() == contract.idempotency_header), None)
            supplied = idempotency_key if idempotency_key is not None else (headers[existing] if existing is not None else None)
            if existing is not None:
                del headers[existing]
            if supplied is not None:
                headers[contract.idempotency_header] = str(supplied)
        self.last_request = {"method": method, "url": redact_url(url, path), "headers": redact_headers(headers), "body": redact_body(wire_body)}
        return url, headers, data

    def _retry_budget(self, method: str, retry: bool, max_retries: Optional[int], headers: Mapping[str, str]) -> tuple[bool, int]:
        contract = self._constants.contract
        return retry_budget(method, retry, max_retries, self.max_retries, headers, contract.safe_methods, contract.idempotency_header, contract.retry)

    def _replayable(self, retry: bool, unsafe: bool, headers: Mapping[str, str]) -> bool:
        return retry or not unsafe or self._constants.contract.idempotency_header in headers

    def _should_retry(self, response: httpx.Response) -> bool:
        return should_retry(response, self._constants.contract.retry)

    def _retry_after_seconds(self, response: Optional[httpx.Response]) -> Optional[float]:
        return retry_after_seconds(response, self._constants.contract.retry)

    def _retry_after_cap_s(self) -> float:
        return self._constants.contract.retry.retry_after_cap_ms / 1000.0

    def _decode(self, response: httpx.Response, accept: str, request_id: Optional[str], binary: bool = False) -> object:
        """Decode a buffered body: JSON, event stream, text, or bytes for binary media types.

        `binary` is set by an operation that declares a binary success body. Its bytes come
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
                return parse_sse(raw.decode())
            if not ctype or "json" in ctype:
                return json.loads(raw.decode())
            if is_text_media(ctype) or response.status_code >= 400:
                return raw.decode() if response.status_code < 400 else raw.decode(errors="replace")
            return raw
        except Exception as cause:
            if response.status_code >= 400:
                return raw.decode(errors="replace")
            raise ResponseDecodeError(response.status_code, response.headers, request_id, cause) from cause


def parse_error_body(raw: bytes) -> object:
    """An error body read from a stream: JSON when it parses, else text, else None."""
    try:
        return json.loads(raw.decode()) if raw else None
    except Exception:
        return raw.decode(errors="replace") if raw else None
