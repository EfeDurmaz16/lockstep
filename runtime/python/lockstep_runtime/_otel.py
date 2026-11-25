"""Opt-in tracing through a tracer the caller passes in.

No OpenTelemetry package is imported: the tracer is matched by shape. Spans per call and per
attempt are wired in a later step.
"""

from __future__ import annotations

from typing import ContextManager

from typing_extensions import Protocol


class SpanLike(Protocol):
    def set_attribute(self, key: str, value: object, /) -> object: ...


class TracerLike(Protocol):
    def start_as_current_span(self, name: str, /) -> ContextManager[SpanLike]: ...


def span_name(method: str, path_template: str) -> str:
    """The span name of one call: `METHOD /path/{param}`. The template keeps ids out of span names."""
    return f"{method.upper()} {path_template}"
