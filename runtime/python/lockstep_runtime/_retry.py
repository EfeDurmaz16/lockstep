"""Retry policy: which outcomes retry, how long to wait, and how many attempts a call gets."""

from __future__ import annotations

import math
import random
import time
from email.utils import parsedate_to_datetime
from typing import Awaitable, Callable, Mapping, Optional, Union

import httpx
from typing_extensions import TypedDict

from ._descriptor import RetryContract


class RetryContext(TypedDict, total=False):
    """Inputs supplied to a caller-provided retry backoff function."""

    attempt: int
    response: Optional[httpx.Response]
    error: object
    retry_after: Optional[float]


Backoff = Callable[[RetryContext], float]
AsyncBackoff = Callable[[RetryContext], Union[float, Awaitable[float]]]
Sleep = Callable[[float], None]
AsyncSleep = Callable[[float], Union[None, Awaitable[None]]]


def _header(headers: Mapping[str, str], name: str) -> Optional[str]:
    """A header by name: as given, then title-cased, then lower case (plain mappings are case sensitive)."""
    for candidate in (name, "-".join(part.capitalize() for part in name.split("-")), name.lower()):
        value = headers.get(candidate)
        if value is not None:
            return value
    return None


def retry_after_ms(headers: Mapping[str, str], policy: RetryContract) -> Optional[float]:
    """The server's wait hint in milliseconds: retry-after-ms, then retry-after as seconds or an HTTP date."""
    raw_ms = _header(headers, policy.retry_after_ms_header)
    if raw_ms is not None:
        try:
            value = float(raw_ms)
            if math.isfinite(value) and value >= 0:
                return value
        except (TypeError, ValueError):
            pass
    raw = _header(headers, policy.retry_after_header)
    if raw is None:
        return None
    try:
        seconds = float(raw)
        return seconds * 1000.0 if math.isfinite(seconds) and seconds >= 0 else None
    except (TypeError, ValueError):
        try:
            return max(0.0, (parsedate_to_datetime(str(raw)).timestamp() - time.time()) * 1000.0)
        except (TypeError, ValueError, OverflowError):
            return None


def retry_delay(attempt: int, headers: Mapping[str, str], policy: RetryContract) -> float:
    """Seconds to wait before the next attempt: the server hint (capped), else jittered exponential backoff."""
    hinted = retry_after_ms(headers, policy)
    if hinted is not None:
        return min(policy.retry_after_cap_ms, hinted) / 1000.0
    base = min(policy.initial_delay_ms * 2.0 ** attempt, policy.max_delay_ms) / 1000.0
    jitter = random.random() * policy.jitter * base
    return max(0.0, base - jitter)


def retry_after_seconds(response: Optional[httpx.Response], policy: RetryContract) -> Optional[float]:
    if response is None:
        return None
    hinted = retry_after_ms(response.headers, policy)
    return hinted / 1000.0 if hinted is not None else None


def should_retry(response: httpx.Response, policy: RetryContract) -> bool:
    """A server hint (`x-should-retry`) wins; otherwise the contract's statuses and 5xx retry."""
    hint = (response.headers.get(policy.should_retry_header) or "").strip().lower()
    if hint == "true":
        return True
    if hint == "false":
        return False
    return response.status_code in policy.statuses or response.status_code >= policy.min_server_status


def retry_budget(method: str, retry: bool, max_retries: Optional[int], client_max_retries: Optional[int], headers: Mapping[str, str], safe_methods: tuple[str, ...], idempotency_header: str, policy: RetryContract) -> tuple[bool, int]:
    """Whether the request is unsafe, and how many retries it gets.

    Decided after the request is prepared: whether a replay is safe depends on the key.
    """
    unsafe = method not in safe_methods
    keyed = idempotency_header in headers
    requested = max_retries if max_retries is not None else (client_max_retries if client_max_retries is not None else (policy.max_retries if (retry or (unsafe and keyed)) else 0))
    if not isinstance(requested, int) or isinstance(requested, bool) or requested < 0:  # pyright: ignore[reportUnnecessaryIsInstance]
        raise TypeError("max_retries must be a non-negative integer")
    # The key is a ceiling on the budget, not a default the caller can raise past.
    retries = 0 if (unsafe and not retry and not keyed) else requested
    return unsafe, retries


def check_delay(delay: object) -> float:
    if not isinstance(delay, (int, float)) or isinstance(delay, bool) or not math.isfinite(delay) or delay < 0:
        raise TypeError("retry delay must be a non-negative finite number")
    return float(delay)
