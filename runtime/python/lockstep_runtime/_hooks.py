"""Caller hooks around a call, in this order: before_request before each attempt is sent (it may return a
replacement request), after_response after each response arrives (it may return a replacement response),
on_retry before each retry wait, on_error once when the call fails for good. Hooks are plain functions in
both clients; an exception a hook raises ends the call.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Optional

import httpx
from typing_extensions import TypedDict

from ._errors import ApiError


@dataclass(frozen=True)
class HookContext:
    operation_id: str
    method: str
    path: str
    attempt: int


class RetryInfo(TypedDict):
    attempt: int
    delay_s: float
    reason: str


class Hooks(TypedDict, total=False):
    before_request: Callable[[HookContext, httpx.Request], Optional[httpx.Request]]
    after_response: Callable[[HookContext, httpx.Response], Optional[httpx.Response]]
    on_retry: Callable[[HookContext, RetryInfo], None]
    on_error: Callable[[HookContext, ApiError], None]
