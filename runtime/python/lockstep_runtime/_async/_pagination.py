"""The page walk every pager shares: fetch, read rows, refuse a repeated page, stop on an empty page."""

from __future__ import annotations

from typing import Any, AsyncIterator, Callable, Optional, TypeVar

from .._errors import PaginationError
from .._paging import AsyncFetch, page_key

_Q = TypeVar("_Q")


async def walk_rows(first: _Q, fetch: AsyncFetch[_Q], rows_of: Callable[[object], list[Any]], advance: Callable[[object, list[Any], _Q], Optional[_Q]]) -> AsyncIterator[Any]:
    """Yield every row across pages.

    `advance` gets the page, its rows and the request that produced it, and returns the next
    request or None on the last page. A page whose rows equal the previous page's raises
    PaginationError, and an empty page ends the walk even when it carries a continuation:
    following a next link past the end is an unbounded GET flood of a live API.
    """
    request = first
    last_key: Optional[str] = None
    while True:
        page = await fetch(request)
        rows = rows_of(page)
        key = page_key(rows)
        if key == last_key:
            raise PaginationError("pagination made no progress: repeated page")
        last_key = key
        for row in rows:
            yield row
        if not rows:
            return
        following = advance(page, rows, request)
        if following is None:
            return
        request = following


async def collect(rows: AsyncIterator[Any], *, limit: int) -> list[Any]:
    """At most `limit` rows from a walk. A bound is required: a list call never reads an unbounded API into memory."""
    if isinstance(limit, bool) or not isinstance(limit, int) or limit < 0:  # pyright: ignore[reportUnnecessaryIsInstance]
        raise ValueError("limit must be a non-negative integer")
    out: list[Any] = []
    if limit == 0:
        return out
    async for row in rows:
        out.append(row)
        if len(out) >= limit:
            break
    return out
