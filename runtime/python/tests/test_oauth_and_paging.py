"""Client-credentials tokens and the shared page walk, sync and async, against a loopback server."""

from __future__ import annotations

import asyncio
import base64
from typing import Any, Optional

import httpx
import pytest

from lockstep_runtime import AsyncTokenSource, AuthProviderError, PaginationError, TokenSource
from lockstep_runtime._async._pagination import collect as acollect
from lockstep_runtime._async._pagination import walk_rows as awalk_rows
from lockstep_runtime._sync._pagination import collect, walk_rows
from lockstep_runtime._testing import Reply, ScriptedServer


def test_sync_token_is_cached_until_it_expires() -> None:
    with ScriptedServer([Reply(body={"access_token": "t1", "expires_in": 3600}), Reply(body={"access_token": "t2", "expires_in": 3600})]) as server:
        with httpx.Client() as http:
            source = TokenSource(token_url=server.base_url + "/oauth/token", client_id="id", client_secret="secret", scopes=("read", "write"), http_client=http)
            assert source.token() == "t1"
            assert source.token() == "t1"
            source.invalidate()
            assert source.token() == "t2"
    first = server.requests[0]
    assert first.method == "POST" and first.body == b"grant_type=client_credentials&scope=read+write"
    assert first.headers["authorization"] == "Basic " + base64.b64encode(b"id:secret").decode()
    assert len(server.requests) == 2


def test_async_token_fetch_is_single_flight() -> None:
    async def run() -> list[str]:
        async with httpx.AsyncClient() as http:
            source = AsyncTokenSource(token_url=server.base_url + "/token", client_id="id", client_secret="s", http_client=http)
            return list(await asyncio.gather(*(source.token() for _ in range(5))))

    with ScriptedServer([Reply(body={"access_token": "only", "expires_in": 60}, delay_s=0.05)]) as server:
        assert asyncio.run(run()) == ["only"] * 5
    assert len(server.requests) == 1


def test_token_error_is_an_auth_provider_error() -> None:
    with ScriptedServer([Reply(status=401, body={"error": "invalid_client"})]) as server:
        with httpx.Client() as http:
            source = TokenSource(token_url=server.base_url + "/token", client_id="id", client_secret="bad", http_client=http)
            with pytest.raises(AuthProviderError):
                source.token()


PAGES: dict[int, list[Any]] = {1: [{"id": 1}, {"id": 2}], 2: [{"id": 3}], 3: []}


def _next(_page: object, rows: list[Any], request: int) -> Optional[int]:
    return request + 1 if rows else None


def test_walk_yields_every_row_and_stops_on_an_empty_page() -> None:
    assert list(walk_rows(1, PAGES.__getitem__, lambda page: page if isinstance(page, list) else [], _next)) == [{"id": 1}, {"id": 2}, {"id": 3}]

    async def fetch(request: int) -> object:
        return PAGES[request]

    async def run() -> list[Any]:
        return await acollect(awalk_rows(1, fetch, lambda page: page if isinstance(page, list) else [], _next), limit=2)

    assert asyncio.run(run()) == [{"id": 1}, {"id": 2}]


def test_walk_refuses_a_repeated_page() -> None:
    rows = walk_rows(1, lambda _request: [{"id": 1}], lambda page: page if isinstance(page, list) else [], _next)
    with pytest.raises(PaginationError):
        collect(rows, limit=10)
    with pytest.raises(ValueError):
        collect(iter([]), limit=-1)
