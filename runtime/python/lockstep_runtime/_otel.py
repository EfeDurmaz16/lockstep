"""Opt-in tracing through a tracer the caller passes in (an OpenTelemetry Tracer fits).

No OpenTelemetry package is imported: the tracer is matched by shape. One span per call and one per
attempt, named by the operation id; attributes follow the OpenTelemetry HTTP names. The URL is redacted.
"""

from __future__ import annotations

from contextlib import contextmanager
from typing import ContextManager, Generator, Mapping, Optional, Union

from typing_extensions import Protocol, runtime_checkable


@runtime_checkable
class SpanLike(Protocol):
    def set_attribute(self, key: str, value: Union[str, int, float, bool], /) -> object: ...


class TracerLike(Protocol):
    def start_as_current_span(self, name: str, /) -> ContextManager[object]: ...


@contextmanager
def span(tracer: Optional[TracerLike], name: str, attributes: Mapping[str, Union[str, int, float, bool]]) -> Generator[Optional[SpanLike], None, None]:
    """A span when a tracer was passed, else nothing. Yields the span so the caller can add the status."""
    if tracer is None:
        yield None
        return
    with tracer.start_as_current_span(name) as current:
        live = current if isinstance(current, SpanLike) else None
        if live is not None:
            for key, value in attributes.items():
                live.set_attribute(key, value)
        yield live


def mark(current: Optional[SpanLike], key: str, value: Union[str, int, float, bool]) -> None:
    if current is not None:
        current.set_attribute(key, value)
