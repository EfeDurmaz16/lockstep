"""Retry policy (design 5.2): which outcomes retry, how long to wait, the client-wide budget and idempotency keys.

Every number comes from the kit's RuntimeContract; nothing here is a literal policy.
"""

from __future__ import annotations

import math
import random
import threading
import time
import uuid
from collections import deque
from email.utils import parsedate_to_datetime
from typing import Callable, Deque, Mapping, Optional

from ._descriptor import RetryContract

# The header a caller's key goes in when the operation declares none: the name every major API uses.
DEFAULT_IDEMPOTENCY_HEADER = "Idempotency-Key"


def _header(headers: Mapping[str, str], name: str) -> Optional[str]:
    lowered = name.lower()
    for key, value in headers.items():
        if key.lower() == lowered:
            return value
    return None


def server_delay_ms(headers: Mapping[str, str], policy: RetryContract, now: Optional[float] = None) -> Optional[float]:
    """The server's wait hint in ms: the milliseconds header, then the seconds-or-HTTP-date header. Not capped."""
    raw_ms = _header(headers, policy.retry_after_ms_header)
    if raw_ms is not None:
        try:
            value = float(raw_ms)
            if math.isfinite(value) and value >= 0:
                return value
        except ValueError:
            pass
    raw = _header(headers, policy.retry_after_header)
    if raw is None:
        return None
    try:
        seconds = float(raw)
        return seconds * 1000.0 if math.isfinite(seconds) and seconds >= 0 else None
    except ValueError:
        pass
    try:
        when = parsedate_to_datetime(raw).timestamp()
    except (TypeError, ValueError, IndexError, OverflowError):
        return None
    current = time.time() if now is None else now
    return max(0.0, (when - current) * 1000.0)


def retry_delay_ms(attempt: int, headers: Mapping[str, str], policy: RetryContract, now: Optional[float] = None, rand: Callable[[], float] = random.random) -> float:
    """Milliseconds before retry number `attempt + 1`: the server hint capped, else jittered exponential backoff."""
    hinted = server_delay_ms(headers, policy, now)
    if hinted is not None:
        return min(hinted, policy.retry_after_cap_ms)
    base = min(policy.initial_delay_ms * 2.0**attempt, policy.max_delay_ms)
    return base * (1.0 - rand() * policy.jitter)


def status_retryable(status: int, headers: Mapping[str, str], policy: RetryContract) -> bool:
    """The should-retry header wins when present; else the contract's statuses and every server status."""
    hint = (_header(headers, policy.should_retry_header) or "").strip().lower()
    if hint == "true":
        return True
    if hint == "false":
        return False
    return status in policy.statuses or status >= policy.min_server_status


def replayable(retry_class: str, keyed: bool) -> bool:
    """A candidate failure retries for a safe or idempotent operation, or when a key is on the request."""
    return retry_class in ("safe", "idempotent") or keyed


class RetryBudget:
    """Retries allowed per rolling window across one client and its copies. Thread safe; starts no thread."""

    def __init__(self, policy: RetryContract) -> None:
        self._window_s = policy.budget_window_ms / 1000.0
        self._limit = policy.budget_max_retries
        self._spent: Deque[float] = deque()
        self._lock = threading.Lock()

    def take(self) -> bool:
        """Spend one retry; False when the window is full (the failure is then returned at once)."""
        now = time.monotonic()
        with self._lock:
            while self._spent and now - self._spent[0] >= self._window_s:
                self._spent.popleft()
            if len(self._spent) >= self._limit:
                return False
            self._spent.append(now)
            return True


def mint_key(prefix: str) -> str:
    """One idempotency key per logical call: the contract prefix plus a UUID4, reused on every attempt."""
    return prefix + str(uuid.uuid4())
