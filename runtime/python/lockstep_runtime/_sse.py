"""Server-Sent Events parsing and the stream dialect rules, shared by the sync and async streams."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import List, Optional, Union

from ._descriptor import StreamDialect
from ._errors import StreamError
from ._guards import text_at


@dataclass(frozen=True)
class ServerSentEvent:
    event: Optional[str]
    data: str
    id: Optional[str]
    retry: Optional[int]


class SseDecoder:
    """Incremental decoder: feed one line at a time; an event comes back when a blank line completes it.

    Multi-line data is joined with "\\n". The last event id is committed at dispatch, as EventSource does,
    so a reconnect asks for what comes after the last event the caller got.
    """

    def __init__(self) -> None:
        self._event: Optional[str] = None
        self._data: List[str] = []
        self._id: Optional[str] = None
        self._retry: Optional[int] = None
        self.last_event_id: Optional[str] = None

    def feed(self, raw: Union[str, bytes]) -> Optional[ServerSentEvent]:
        line = (raw.decode() if isinstance(raw, bytes) else raw).rstrip("\r\n")
        if line == "":
            return self._dispatch()
        if line.startswith(":"):
            return None
        name, _, value = line.partition(":")
        value = value[1:] if value.startswith(" ") else value
        if name == "data":
            self._data.append(value)
        elif name == "event":
            self._event = value
        elif name == "id" and "\0" not in value:
            self._id = value
        elif name == "retry" and value.isdigit():
            self._retry = int(value)
        return None

    def _dispatch(self) -> Optional[ServerSentEvent]:
        if not self._data and self._event is None:
            self._id = None
            return None
        event = ServerSentEvent(self._event, "\n".join(self._data), self._id, self._retry)
        if self._id is not None:
            self.last_event_id = self._id
        self._event, self._data, self._id, self._retry = None, [], None, None
        return event


def parse_data(data: str) -> object:
    """The event data as JSON, or the text when it is not JSON."""
    try:
        return json.loads(data)
    except ValueError:
        return data


# What one event means under a dialect: skip it, end the stream, or yield this value.
SKIP = object()
END = object()


def interpret(event: ServerSentEvent, dialect: StreamDialect) -> object:
    """SKIP, END, or the decoded value. An error event (or an error at the dialect's code path) raises StreamError."""
    if event.event is not None and event.event in dialect.skip_events:
        return SKIP
    if dialect.sentinel is not None and event.data.strip() == dialect.sentinel:
        return END
    value = parse_data(event.data)
    code = text_at(value, dialect.error_code_path) if dialect.error_code_path else None
    if (dialect.error_event is not None and event.event == dialect.error_event) or code is not None:
        message = text_at(value, dialect.error_message_path) if dialect.error_message_path else None
        raise StreamError(f"stream error{' ' + code if code else ''}: {message or event.data[:300]}", code=code, body=value)
    return value
