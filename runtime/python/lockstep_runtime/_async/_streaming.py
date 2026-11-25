"""A live Server-Sent Events response, decoded as events arrive."""

from __future__ import annotations

# unasync: async-only
import asyncio
import inspect
# unasync: end
from typing import AsyncIterator, Callable, Optional

import httpx

from .._errors import ApiConnectionError, ApiTimeoutError
from .._sse import AsyncOpenResponse, SseDecoder


async def _aiter_events(response: httpx.Response, on_id: Callable[[str], None]) -> AsyncIterator[object]:
    decoder = SseDecoder(on_id)
    async for line in response.aiter_lines():
        done, value = decoder.feed(line)
        if done:
            yield value
    done, value = decoder.flush()
    if done:
        yield value


class AsyncStream:
    """A live Server-Sent Events response. Use it as a context manager; events decode as they arrive."""

    def __init__(self, open_response: AsyncOpenResponse, on_id: Callable[[str], None]) -> None:
        self._open_response = open_response
        self._on_id = on_id
        self._response: Optional[httpx.Response] = None
        self._events: Optional[AsyncIterator[object]] = None
        self.last_event_id: Optional[str] = None

    def _record_id(self, event_id: str) -> None:
        self.last_event_id = event_id
        self._on_id(event_id)

    @property
    def response(self) -> Optional[httpx.Response]:
        return self._response

    async def __aenter__(self) -> AsyncStream:
        response = await self._open_response()
        self._response = response
        self._events = _aiter_events(response, self._record_id)
        return self

    def __aiter__(self) -> AsyncStream:
        if self._events is None:
            raise RuntimeError("use the stream inside a with block")
        return self

    async def __anext__(self) -> object:
        if self._events is None:
            raise RuntimeError("use the stream inside a with block")
        try:
            return await self._events.__anext__()
        # unasync: async-only
        except asyncio.CancelledError:
            await self.aclose()
            raise
        # unasync: end
        except httpx.TimeoutException as cause:
            await self.aclose()
            raise ApiTimeoutError(cause) from cause
        except httpx.TransportError as cause:
            await self.aclose()
            raise ApiConnectionError(cause) from cause

    async def aclose(self) -> None:
        events, self._events = self._events, None
        response, self._response = self._response, None
        # unasync: async-only
        if inspect.isasyncgen(events):
            await events.aclose()
        # unasync: end
        # unasync: sync-only
        # del events
        # unasync: end
        if response is not None:
            await response.aclose()

    async def __aexit__(self, exc_type: object, exc: object, traceback: object) -> None:
        await self.aclose()
