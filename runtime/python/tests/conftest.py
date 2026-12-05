"""Run each client scenario twice: with SyncAPIClient and with AsyncAPIClient, against a real loopback server."""

from __future__ import annotations

import asyncio
import inspect
from typing import Any, Awaitable, Callable, Coroutine, List, Union

import pytest

from .helpers import async_client, sync_client


class Both:
    """The client builder and the await/iterate glue of one mode, so one scenario covers both clients."""

    def __init__(self, mode: str) -> None:
        self.mode = mode

    def client(self, base_url: str, **options: Any) -> Any:
        return async_client(base_url, **options) if self.mode == "async" else sync_client(base_url, **options)

    async def wait(self, value: Union[Any, Awaitable[Any]]) -> Any:
        return await value if inspect.isawaitable(value) else value

    async def items(self, iterable: Any, limit: int = 1000) -> List[Any]:
        out: List[Any] = []
        if hasattr(iterable, "__aiter__"):
            async for item in iterable:
                out.append(item)
                if len(out) >= limit:
                    break
        else:
            for item in iterable:
                out.append(item)
                if len(out) >= limit:
                    break
        return out

    async def close(self, client: Any) -> None:
        await self.wait(client.close())

    def run(self, scenario: Callable[[], Coroutine[Any, Any, None]]) -> None:
        asyncio.run(scenario())


@pytest.fixture(params=["sync", "async"])
def both(request: pytest.FixtureRequest) -> Both:
    return Both(str(request.param))
