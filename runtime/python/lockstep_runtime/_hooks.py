"""Caller hooks around a call. Declared here so options can carry them; the call order is wired in a later step.

Order, when wired: on_request before each attempt is sent, on_response after each response
arrives, on_retry before a retry wait, on_error once when the call fails for good.
"""

from __future__ import annotations

from typing import Callable

import httpx
from typing_extensions import TypedDict


class Hooks(TypedDict, total=False):
    on_request: Callable[[httpx.Request], None]
    on_response: Callable[[httpx.Response], None]
    on_retry: Callable[[int, float], None]
    on_error: Callable[[BaseException], None]
