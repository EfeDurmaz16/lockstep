"""Server-Sent Events parsing, shared by the sync and async streams."""

from __future__ import annotations

import json
from typing import Awaitable, Callable, Iterable, Iterator, Optional, Union

import httpx

_DONE = "[DONE]"

# How a stream opens its response: sync and async forms.
OpenResponse = Callable[[], httpx.Response]
AsyncOpenResponse = Callable[[], Awaitable[httpx.Response]]


def sse_value(payload: str) -> object:
    try:
        return json.loads(payload)
    except Exception:
        return payload


def sse_line(raw: Union[str, bytes, bytearray]) -> str:
    line = raw.decode() if isinstance(raw, (bytes, bytearray)) else raw
    return line.rstrip("\r\n")


class SseDecoder:
    """Incremental decoder: feed one line at a time, get a payload back when an event completes.

    The event id is committed at dispatch, as EventSource does, so a resume asks for what
    comes after the last event the caller saw.
    """

    def __init__(self, on_id: Callable[[str], None]) -> None:
        self._on_id = on_id
        self._data: list[str] = []
        self._event_id: Optional[str] = None

    def _dispatch(self) -> tuple[bool, object]:
        payload = "\n".join(self._data)
        self._data = []
        event_id, self._event_id = self._event_id, None
        if payload and payload != _DONE:
            if event_id is not None:
                self._on_id(event_id)
            return True, sse_value(payload)
        return False, None

    def feed(self, raw: Union[str, bytes, bytearray]) -> tuple[bool, object]:
        """`(True, value)` when this line completed an event, else `(False, None)`."""
        line = sse_line(raw)
        if line == "":
            return self._dispatch()
        if line.startswith("data:"):
            value = line[5:]
            self._data.append(value[1:] if value.startswith(" ") else value)
        elif line.startswith("id:"):
            self._event_id = line[3:].strip()
        return False, None

    def flush(self) -> tuple[bool, object]:
        """The event a stream ended in without a trailing blank line, if any."""
        return self._dispatch()


def sse_frames(lines: Iterable[Union[str, bytes, bytearray]], on_id: Callable[[str], None]) -> Iterator[object]:
    decoder = SseDecoder(on_id)
    for raw in lines:
        done, value = decoder.feed(raw)
        if done:
            yield value
    done, value = decoder.flush()
    if done:
        yield value


def parse_sse(text: str) -> list[object]:
    """Decode a fully buffered event-stream body into its event payloads."""
    return list(sse_frames(text.splitlines(), lambda _event_id: None))
