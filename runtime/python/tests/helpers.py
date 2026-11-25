"""Builders shared by the tests: clients pointed at a loopback server, with no real sleeping."""

from __future__ import annotations

from typing import Optional

from lockstep_runtime import AsyncAPIClient, SyncAPIClient

ANY_AUTH = [{"schemes": [{"name": "bearer"}]}]


def sync_client(base_url: str, token: Optional[str] = "sk_test", max_retries: Optional[int] = None) -> SyncAPIClient:
    return SyncAPIClient(base_url=base_url, token=token, max_retries=max_retries, timeout=5.0, validate=False, strict_response_validation=False, headers=None, max_elapsed_time=None, auth=None, http_client=None, backoff=lambda _context: 0.0, sleep=lambda _seconds: None)


def async_client(base_url: str, token: Optional[str] = "sk_test", max_retries: Optional[int] = None) -> AsyncAPIClient:
    async def no_sleep(_seconds: float) -> None:
        return None

    return AsyncAPIClient(base_url=base_url, token=token, max_retries=max_retries, timeout=5.0, validate=False, strict_response_validation=False, headers=None, max_elapsed_time=None, auth=None, http_client=None, backoff=lambda _context: 0.0, sleep=no_sleep)
