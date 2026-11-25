"""A live Server-Sent Events response (design 5.5), and the unread response of with_streaming_response."""

from __future__ import annotations

# unasync: async-only
import asyncio
# unasync: end
from typing import TYPE_CHECKING, AsyncIterator, Generic, Optional, Type, TypeVar, cast

import httpx

from .._descriptor import CallInput, OperationDescriptor, RequestOptions
from .._errors import ApiConnectionError, ApiTimeoutError
from .._sse import END, SKIP, SseDecoder, interpret

if TYPE_CHECKING:
    from ._client import AsyncAPIClient

_E = TypeVar("_E")


class AsyncStream(Generic[_E]):
    """The events of one stream, decoded as they arrive. Leaving the loop early: call close() or use a with block.

    When the connection drops after an event that carried an id and the operation is safe to repeat, the
    stream reconnects once with Last-Event-ID; otherwise the drop raises ApiConnectionError.
    """

    def __init__(self, client: AsyncAPIClient, op: OperationDescriptor, input: CallInput, options: RequestOptions, response: httpx.Response, request_id: Optional[str], event: Type[_E]) -> None:
        self._client = client
        self._op = op
        self._input = input
        self._options = options
        self.response: httpx.Response = response
        self.request_id: Optional[str] = request_id
        self._event = event
        self._closed = False
        self._reconnected = False
        self.last_event_id: Optional[str] = None

    async def _events(self) -> AsyncIterator[_E]:
        dialect = self._client.constants.stream_dialect
        while True:
            decoder = SseDecoder()
            try:
                async for line in self.response.aiter_lines():
                    event = decoder.feed(line)
                    if event is None:
                        continue
                    if decoder.last_event_id is not None:
                        self.last_event_id = decoder.last_event_id
                    value = interpret(event, dialect)
                    if value is SKIP:
                        continue
                    if value is END:
                        return
                    yield cast(_E, self._client._cast(value, self._event, self.request_id))  # pyright: ignore[reportPrivateUsage]
                # An event the stream ended in without its blank line is not dispatched (the SSE rule).
                return
            except httpx.TimeoutException as cause:
                await self.close()
                raise ApiTimeoutError(f"{self._op['id']}: the stream timed out") from cause
            except httpx.TransportError as cause:
                await self.response.aclose()
                if self._reconnected or self.last_event_id is None or self._op["retry"] != "safe":
                    self._closed = True
                    raise ApiConnectionError(f"{self._op['id']}: the stream was cut ({type(cause).__name__})") from cause
                self._reconnected = True
                self.response, self.request_id = await self._client._reopen(self._op, self._input, self._options, self.last_event_id)  # pyright: ignore[reportPrivateUsage]

    async def __aiter__(self) -> AsyncIterator[_E]:
        if self._closed:
            raise RuntimeError("the stream is closed")
        try:
            async for value in self._events():
                yield value
        # unasync: async-only
        except asyncio.CancelledError:
            await self.close()
            raise
        # unasync: end
        finally:
            await self.close()

    async def close(self) -> None:
        """Abort the response: the server sees the connection close."""
        if not self._closed:
            self._closed = True
            await self.response.aclose()

    async def __aenter__(self) -> AsyncStream[_E]:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.close()


class AsyncStreamedResponse:
    """A response whose body was not read: `with_streaming_response`. Read it, or iterate its bytes, then close it."""

    def __init__(self, response: httpx.Response, request_id: Optional[str]) -> None:
        self.http_response: httpx.Response = response
        self.request_id: Optional[str] = request_id

    @property
    def status_code(self) -> int:
        return self.http_response.status_code

    @property
    def headers(self) -> httpx.Headers:
        return self.http_response.headers

    async def read(self) -> bytes:
        return await self.http_response.aread()

    async def iter_bytes(self, chunk_size: Optional[int] = None) -> AsyncIterator[bytes]:
        async for chunk in self.http_response.aiter_bytes(chunk_size):
            yield chunk

    async def close(self) -> None:
        await self.http_response.aclose()

    async def __aenter__(self) -> AsyncStreamedResponse:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.close()
