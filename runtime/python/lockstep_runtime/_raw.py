"""Raw access to any call: one generic wrapper each for `with_raw_response` and `with_streaming_response`.

The wrapper calls the method it wraps with one marker header in `extra_headers`; the client strips the
marker before sending and hands back the response instead of the decoded value. The same wrapper serves
every generated method, sync or async, so no per-operation raw code is generated.
"""

from __future__ import annotations

import inspect
import json
from dataclasses import replace
from typing import Any, Callable, Generic, Mapping, Optional, TypeVar

import httpx

from ._descriptor import RequestOptions
from ._guards import is_mapping

RAW_MARKER = "x-lockstep-raw-response"
_T = TypeVar("_T")


class ApiResponse(Generic[_T]):
    """A finished response with its body read. `parse()` returns what the method would have returned."""

    def __init__(self, http_response: httpx.Response, request_id: Optional[str], parse: Callable[[], _T]) -> None:
        self.http_response: httpx.Response = http_response
        self.request_id: Optional[str] = request_id
        self._parse = parse

    @property
    def status_code(self) -> int:
        return self.http_response.status_code

    @property
    def headers(self) -> httpx.Headers:
        return self.http_response.headers

    @property
    def content(self) -> bytes:
        return self.http_response.content

    @property
    def text(self) -> str:
        return self.http_response.text

    def json(self) -> object:
        return json.loads(self.http_response.content)

    def parse(self) -> _T:
        return self._parse()


def _takes_options(method: Callable[..., Any]) -> bool:
    try:
        return "options" in inspect.signature(method).parameters
    except (TypeError, ValueError):
        return False


def _with_marker(method: Callable[..., Any], kwargs: dict[str, Any], mode: str) -> dict[str, Any]:
    """The marker in the call's options: the RequestOptions of a client entry point, else the `extra_headers` keyword."""
    given = kwargs.get("options")
    if given is None and _takes_options(method):
        given = RequestOptions()
    if isinstance(given, RequestOptions):
        return {**kwargs, "options": replace(given, extra_headers={**(given.extra_headers or {}), RAW_MARKER: mode})}
    headers: dict[str, Any] = {}
    extra = kwargs.get("extra_headers")
    if is_mapping(extra):
        headers.update(extra)
    headers[RAW_MARKER] = mode
    return {**kwargs, "extra_headers": headers}


def raw_mode(extra_headers: Optional[Mapping[str, Optional[str]]]) -> Optional[str]:
    """"raw", "stream" or None: what the wrapper asked for."""
    if not extra_headers:
        return None
    for key, value in extra_headers.items():
        if key.lower() == RAW_MARKER:
            return value
    return None


def to_raw_response_wrapper(method: Callable[..., Any]) -> Callable[..., Any]:
    """The method, returning an ApiResponse (awaitable in the async client) instead of the decoded value."""

    def wrapped(*args: Any, **kwargs: Any) -> Any:
        return method(*args, **_with_marker(method, kwargs, "raw"))

    return wrapped


class _Deferred:
    """`with` (sync) or `async with` (async) around a streamed response: the call starts on enter, the body closes on exit."""

    def __init__(self, method: Callable[..., Any], args: tuple[Any, ...], kwargs: dict[str, Any]) -> None:
        self._method = method
        self._args = args
        self._kwargs = kwargs
        self._response: Any = None

    def __enter__(self) -> Any:
        self._response = self._method(*self._args, **self._kwargs)
        return self._response

    def __exit__(self, *exc: object) -> None:
        if self._response is not None:
            self._response.close()

    async def __aenter__(self) -> Any:
        self._response = await self._method(*self._args, **self._kwargs)
        return self._response

    async def __aexit__(self, *exc: object) -> None:
        if self._response is not None:
            await self._response.close()


def to_streamed_response_wrapper(method: Callable[..., Any]) -> Callable[..., Any]:
    """The method, as a context manager over the unread response (`with` or `async with`)."""

    def wrapped(*args: Any, **kwargs: Any) -> _Deferred:
        return _Deferred(method, args, _with_marker(method, kwargs, "stream"))

    return wrapped


class WithRawResponse:
    """`resource.with_raw_response.method(...)`: every method of the target, wrapped."""

    def __init__(self, target: object) -> None:
        self._target = target

    def __getattr__(self, name: str) -> Callable[..., Any]:
        return to_raw_response_wrapper(getattr(self._target, name))


class WithStreamingResponse:
    """`resource.with_streaming_response.method(...)`: every method of the target, wrapped."""

    def __init__(self, target: object) -> None:
        self._target = target

    def __getattr__(self, name: str) -> Callable[..., Any]:
        return to_streamed_response_wrapper(getattr(self._target, name))
