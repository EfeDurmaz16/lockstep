"""The asynchronous transport: one pooled httpx.AsyncClient per event loop, retries, redirects and auth."""

from __future__ import annotations

# unasync: async-only
import asyncio
# unasync: end
import inspect
import time
from typing import Any, Mapping, Optional, Union
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

import httpx
from typing_extensions import Self

from .._auth import AsyncAuthConfig, AuthRequirements, apply_credentials, credential_kind, fallback_credential, has_explicit_auth, missing_credential_message, provider_for, query_credential_names, required_scheme_names
from .._constants import CONSTANTS
from .._descriptor import AuthScheme, KitConstants
from .._errors import ApiConnectionError, ApiError, ApiTimeoutError, AuthProviderError, ResponseDecodeError, error_from_status, graphql_unwrap
# unasync: async-only
from .._errors import RequestAbortedError
# unasync: end
from .._guards import is_dict
from .._log import logger
from .._raw import response_result
from .._request import BaseClient, origin, parse_error_body
from .._retry import AsyncBackoff, AsyncSleep, check_delay, retry_delay

_REDIRECT_STATUSES = (301, 302, 303, 307, 308)
_MAX_REDIRECTS = 5


class AsyncAPIClient(BaseClient):
    """The transport: one pooled httpx client the client owns (per event loop in the async form), retries, redirects and auth."""

    def __init__(self, *, base_url: Optional[str], token: Optional[str], max_retries: Optional[int], timeout: Union[float, httpx.Timeout, None], validate: bool, strict_response_validation: bool, headers: Optional[Mapping[str, str]], max_elapsed_time: Optional[float], auth: Optional[AsyncAuthConfig], http_client: Optional[httpx.AsyncClient], backoff: Optional[AsyncBackoff], sleep: Optional[AsyncSleep], constants: KitConstants = CONSTANTS) -> None:
        super().__init__(base_url=base_url, token=token, max_retries=max_retries, timeout=timeout, validate=validate, strict_response_validation=strict_response_validation, headers=headers, max_elapsed_time=max_elapsed_time, constants=constants)
        self._auth: Optional[AsyncAuthConfig] = auth
        self._http: httpx.AsyncClient = http_client if http_client is not None else httpx.AsyncClient(follow_redirects=False)
        self._owns_http: bool = http_client is None
        # unasync: async-only
        self._http_loop: Optional[asyncio.AbstractEventLoop] = None
        # unasync: end
        self._backoff: Optional[AsyncBackoff] = backoff
        self._sleep: AsyncSleep = sleep or asyncio.sleep

    async def aclose(self) -> None:
        """Close the HTTP transport the client created. A caller-supplied http_client stays open."""
        if self._closed:
            return
        self._closed = True
        if self._owns_http:
            # unasync: async-only
            if self._http_loop is not None and self._http_loop.is_closed():
                return
            # unasync: end
            await self._http.aclose()

    async def __aenter__(self) -> Self:
        if self._closed:
            raise RuntimeError("client is closed")
        return self

    async def __aexit__(self, exc_type: object, exc: object, traceback: object) -> None:
        await self.aclose()

    # unasync: async-only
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

    # unasync: end
    async def _apply_auth(self, url: str, headers: dict[str, str], requirements: AuthRequirements) -> tuple[str, dict[str, str]]:
        if not requirements:
            return url, headers
        schemes = self._constants.auth_schemes
        # An anonymous alternative permits the call without credentials, but must not
        # discard auth the caller explicitly configured: authenticated alternatives run first.
        anonymous_allowed = False
        for alternative in requirements:
            required_schemes = required_scheme_names(alternative)
            if not required_schemes:
                anonymous_allowed = True
                continue
            resolved: list[tuple[AuthScheme, object]] = []
            complete = True
            for scheme_name in required_schemes:
                scheme = schemes.get(scheme_name)
                if scheme is None or scheme.kind == "none":
                    complete = False
                    break
                if has_explicit_auth(url, headers, scheme):
                    continue
                provider = provider_for(self._auth, scheme_name, len(required_schemes))
                credential: object = None
                if provider is not None:
                    try:
                        credential = provider() if callable(provider) else provider
                        # unasync: async-only
                        if inspect.isawaitable(credential):
                            credential = await credential
                        # unasync: end
                    # unasync: async-only
                    except asyncio.CancelledError:
                        raise
                    # unasync: end
                    except BaseException as cause:
                        raise AuthProviderError("authentication provider failed", cause) from cause
                    # unasync: sync-only
                    # if inspect.isawaitable(credential):
                    #     close = getattr(credential, "close", None)
                    #     if callable(close):
                    #         close()
                    #     raise AuthProviderError("async authentication provider requires the async client")
                    # unasync: end
                elif scheme_name == self._constants.auth_fallback or len(required_schemes) == 1:
                    credential = fallback_credential(self._token, scheme)
                if credential is None or credential_kind(credential) != scheme.kind:
                    complete = False
                    break
                resolved.append((scheme, credential))
            if complete:
                return apply_credentials(url, headers, resolved)
        if anonymous_allowed:
            return url, headers
        raise AuthProviderError(missing_credential_message(self._constants.credential_env))

    async def _asend(self, method: str, url: str, data: Optional[bytes], headers: dict[str, str], timeout: Union[float, httpx.Timeout], stream: bool = False) -> httpx.Response:
        current_url = url
        current_method = method
        current_data = data
        current_headers = headers
        auth_query_names = query_credential_names(self._constants.auth_schemes)
        for redirects in range(_MAX_REDIRECTS + 1):
            request = self._http.build_request(current_method, current_url, content=current_data, headers=current_headers, timeout=timeout)
            response = await self._http.send(request, stream=stream, follow_redirects=False)
            if response.status_code not in _REDIRECT_STATUSES or not response.headers.get("location"):
                return response
            if redirects == _MAX_REDIRECTS:
                await response.aclose()
                raise ApiConnectionError(ValueError("too many redirects"))
            next_url = urljoin(current_url, response.headers["location"])
            if origin(next_url) != origin(current_url):
                await response.aclose()
                raise ApiConnectionError(ValueError("refused cross-origin redirect from authenticated SDK request"))
            previous_query = dict(parse_qsl(urlsplit(current_url).query, keep_blank_values=True))
            next_parts = urlsplit(next_url)
            next_query = list(parse_qsl(next_parts.query, keep_blank_values=True))
            next_names = {key for key, _value in next_query}
            for name in auth_query_names:
                if name in previous_query and name not in next_names:
                    next_query.append((name, previous_query[name]))
            next_url = urlunsplit((next_parts.scheme, next_parts.netloc, next_parts.path, urlencode(next_query, doseq=True), next_parts.fragment))
            await response.aclose()
            if response.status_code == 303 or (response.status_code in (301, 302) and current_method == "POST"):
                current_method = "GET"
                current_data = None
                # The body is dropped, so the headers that described it go too.
                current_headers = {key: value for key, value in current_headers.items() if key.lower() not in ("content-type", "content-length")}
            current_url = next_url
        raise ApiConnectionError(ValueError("too many redirects"))

    async def _wait_before_retry(self, attempt: int, response: Optional[httpx.Response] = None, error: object = None, started: float = 0.0) -> bool:
        retry_after = self._retry_after_seconds(response)
        # A hint longer than the cap is not slept through: the caller gets the error now.
        if retry_after is not None and retry_after > self._retry_after_cap_s():
            return False
        delay: object
        if self._backoff is not None:
            delay = self._backoff({"attempt": attempt, "response": response, "error": error, "retry_after": retry_after})
            # unasync: async-only
            if inspect.isawaitable(delay):
                delay = await delay
            # unasync: end
        else:
            delay = retry_after if retry_after is not None else retry_delay(attempt, {}, self._constants.contract.retry)
        seconds = check_delay(delay)
        if time.monotonic() - started + seconds > self._max_elapsed_time:
            return False
        logger.info("%s: retrying in %.2f s (attempt %d, %s)", logger.name, seconds, attempt + 1, f"status {response.status_code}" if response is not None else type(error).__name__)
        # unasync: async-only
        try:
            waited = self._sleep(seconds)
            if inspect.isawaitable(waited):
                await waited
        except asyncio.CancelledError as cause:
            raise RequestAbortedError(cause) from cause
        # unasync: end
        # unasync: sync-only
        # self._sleep(seconds)
        # unasync: end
        return True

    async def _open_sse(self, method: str, path: str, body: object = None, query: Optional[Mapping[str, Any]] = None, retry: bool = False, extra_headers: Optional[Mapping[str, object]] = None, extra_cookies: Optional[Mapping[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None, last_event_id: Optional[str] = None, form: bool = False, multipart: bool = False, graphql_query: Optional[str] = None, graphql_field: Optional[str] = None, auth_requirements: Optional[AuthRequirements] = None) -> httpx.Response:
        """Open a Server-Sent Events response and hand back the live stream, unread."""
        url, headers, data = self._prepare(method, path, body, query, extra_headers, extra_cookies, idempotency_key, "text/event-stream", last_event_id, form, multipart, graphql_query)
        unsafe, retries = self._retry_budget(method, retry, max_retries, headers)
        if self._closed:
            raise RuntimeError("client is closed")
        # unasync: async-only
        await self._ensure_http_client()
        # unasync: end
        timeout_s = self._timeout_for(timeout)
        replayable = self._replayable(retry, unsafe, headers)
        last: Optional[ApiError] = None
        started = time.monotonic()
        for attempt in range(retries + 1):
            attempt_url, attempt_headers = await self._apply_auth(url, dict(headers), auth_requirements or [])
            try:
                response = await self._asend(method, attempt_url, data, attempt_headers, timeout_s, stream=True)
            # unasync: async-only
            except asyncio.CancelledError as cause:
                raise RequestAbortedError(cause) from cause
            # unasync: end
            except httpx.TimeoutException as cause:
                last = ApiTimeoutError(cause)
                if not replayable or attempt >= retries or not await self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            except httpx.TransportError as cause:
                last = ApiConnectionError(cause)
                if not replayable or attempt >= retries or not await self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            request_id = self._request_id(response)
            self._record_response(response, request_id)
            if response.status_code >= 400:
                raw_error = await response.aread()
                await response.aclose()
                parsed = parse_error_body(raw_error)
                last = error_from_status(response.status_code, parsed, request_id, response.headers, response)
                if not replayable or not self._should_retry(response) or attempt >= retries or not await self._wait_before_retry(attempt, response=response, started=started):
                    raise last
                continue
            if "text/event-stream" not in (response.headers.get("content-type") or "").lower():
                status = response.status_code
                await response.aclose()
                raise ResponseDecodeError(status, response.headers, request_id, ValueError("expected text/event-stream"))
            return response
        raise last if last else ApiError(0)

    async def _arequest(self, method: str, path: str, body: object = None, query: Optional[Mapping[str, Any]] = None, retry: bool = False, extra_headers: Optional[Mapping[str, object]] = None, extra_cookies: Optional[Mapping[str, object]] = None, max_retries: Optional[int] = None, timeout: Optional[float] = None, idempotency_key: Optional[str] = None, last_event_id: Optional[str] = None, form: bool = False, multipart: bool = False, graphql_query: Optional[str] = None, graphql_field: Optional[str] = None, accept: str = "application/json", binary: bool = False, auth_requirements: Optional[AuthRequirements] = None) -> Any:
        url, headers, data = self._prepare(method, path, body, query, extra_headers, extra_cookies, idempotency_key, accept, last_event_id, form, multipart, graphql_query)
        unsafe, retries = self._retry_budget(method, retry, max_retries, headers)
        if self._closed:
            raise RuntimeError("client is closed")
        # unasync: async-only
        await self._ensure_http_client()
        # unasync: end
        timeout_s = self._timeout_for(timeout)
        replayable = self._replayable(retry, unsafe, headers)
        last: Optional[ApiError] = None
        started = time.monotonic()
        for attempt in range(retries + 1):
            attempt_url, attempt_headers = await self._apply_auth(url, dict(headers), auth_requirements or [])
            self._record_attempt(method, attempt_url, path, attempt_headers)
            try:
                response = await self._asend(method, attempt_url, data, attempt_headers, timeout_s)
            # unasync: async-only
            except asyncio.CancelledError as cause:
                raise RequestAbortedError(cause) from cause
            # unasync: end
            except httpx.TimeoutException as cause:
                last = ApiTimeoutError(cause)
                if not replayable or attempt >= retries or not await self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            except httpx.TransportError as cause:
                last = ApiConnectionError(cause)
                if not replayable or attempt >= retries or not await self._wait_before_retry(attempt, error=last, started=started):
                    raise last from cause
                continue
            request_id = self._request_id(response)
            self._record_response(response, request_id)
            parsed = self._decode(response, accept, request_id, binary)
            if graphql_field is not None and is_dict(parsed) and parsed.get("errors"):
                graphql_unwrap(parsed, graphql_field, self.last_response)
            if response.status_code >= 400:
                last = error_from_status(response.status_code, parsed, request_id, response.headers, response)
                if not replayable or not self._should_retry(response) or attempt >= retries or not await self._wait_before_retry(attempt, response=response, started=started):
                    raise last
                continue
            if graphql_field is not None:
                parsed = graphql_unwrap(parsed, graphql_field, self.last_response)
            return response_result(response, parsed).data
        raise last if last else ApiError(0)


class AsyncRawBase:
    """A handle on the transport, shared by the operation-level mixins."""

    def __init__(self, client: AsyncAPIClient) -> None:
        self._client = client
