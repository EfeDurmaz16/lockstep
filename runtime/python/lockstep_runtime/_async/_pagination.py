"""One page type for every pagination kind (design 5.4, cut C2): the stepper differs, the surface does not."""

from __future__ import annotations

from typing import TYPE_CHECKING, AsyncIterator, Generic, List, Optional, Type, TypeVar, cast
# unasync: async-only
from typing import Any, Generator
# unasync: end

import httpx

from .._descriptor import CallInput, NotGiven, OperationDescriptor, RequestOptions, page_of
from .._errors import ApiError, ResponseDecodeError
from .._guards import is_dict
from .._paging import NO_PROGRESS, REPEATED_REQUEST, Edit, PageTrail, decode_token, edit_key, encode_token, first_edit, next_edit, page_items, same_items

if TYPE_CHECKING:
    from ._client import AsyncAPIClient

_T = TypeVar("_T")


def _check_limit(limit: int) -> None:
    if isinstance(limit, bool) or not isinstance(limit, int) or limit < 0:  # pyright: ignore[reportUnnecessaryIsInstance]
        raise ValueError("limit must be a non-negative integer")


class AsyncPage(Generic[_T]):
    """One page of a list: its items, the decoded body, and the way to the next page."""

    def __init__(self, client: AsyncAPIClient, op: OperationDescriptor, input: CallInput, item: Type[_T], options: RequestOptions, edit: Optional[Edit], body: object, response: httpx.Response, request_id: Optional[str], trail: Optional[PageTrail] = None) -> None:
        self._client = client
        self._op = op
        self._input = input
        self._item = item
        self._options = options
        self._edit = edit
        self.body: object = body
        self.response: httpx.Response = response
        self.request_id: Optional[str] = request_id
        raw = page_items(page_of(op), body)
        self._raw: List[object] = raw
        self.items: List[_T] = [self._cast(value) for value in raw]
        # A next page that may not be asked for raises from get_next_page, after this page's items, as in TypeScript and Go.
        self._error: Optional[ApiError] = None
        try:
            following = next_edit(page_of(op), self._sent, body, response.headers, str(response.request.url), raw, client._logger.warning)  # pyright: ignore[reportPrivateUsage]
        except ApiError as error:
            following = None
            self._error = error
        # A next request equal to the one just sent ends the list (repeat guard).
        self._next: Optional[Edit] = None if following is None or following == edit else following
        self._trail = PageTrail(edit_key(edit), trail)
        if self._next is not None and self._trail.holds(edit_key(self._next)):
            # One this walk sent earlier is a cycle (B, A, B): fail closed after this page's items, as the legacy pagers did.
            self._next = None
            self._error = ResponseDecodeError(REPEATED_REQUEST)

    def _cast(self, value: object) -> _T:
        return cast(_T, self._client._cast(value, self._item, self.request_id))  # pyright: ignore[reportPrivateUsage]

    def _sent(self, slot: str, name: str) -> object:
        if self._edit is not None:
            part = self._edit.get(slot)
            if is_dict(part) and name in part:
                return part[name]
        return _input_sent(self._input, slot, name)

    def has_next_page(self) -> bool:
        return self._next is not None or self._error is not None

    def next_page_token(self) -> Optional[str]:
        """Opaque. Pass it as `page_token` to the same list call to resume here. None on the last page."""
        return encode_token(self._next) if self._next is not None else None

    async def get_next_page(self) -> AsyncPage[_T]:
        if self._error is not None:
            raise self._error
        if self._next is None:
            raise RuntimeError("this is the last page: check has_next_page() first")
        page = await _fetch(self._client, self._op, self._input, self._item, self._options, self._next, self._trail)
        # No progress: a full page equal to the one just read means the server ignored the continuation.
        if page._raw and same_items(page._raw, self._raw):
            raise ResponseDecodeError(NO_PROGRESS)
        return page

    async def iter_pages(self) -> AsyncIterator[AsyncPage[_T]]:
        page: AsyncPage[_T] = self
        while True:
            yield page
            if not page.has_next_page():
                return
            page = await page.get_next_page()

    async def __aiter__(self) -> AsyncIterator[_T]:
        async for page in self.iter_pages():
            for value in page.items:
                yield value

    async def to_list(self, *, limit: int) -> List[_T]:
        """At most `limit` items from this page on. The bound is required."""
        _check_limit(limit)
        out: List[_T] = []
        if limit == 0:
            return out
        async for value in self:
            out.append(value)
            if len(out) >= limit:
                break
        return out


def _input_sent(input: CallInput, slot: str, name: str) -> object:
    """The value the caller's own input sends in a slot; None when it sends none (absent or NOT_GIVEN)."""
    holder = {"query": input.query, "header": input.headers}.get(slot)
    if holder is not None:
        value = holder.get(name)
    else:
        value = input.body.get(name) if is_dict(input.body) else None
    return None if isinstance(value, NotGiven) else value


async def _fetch(client: AsyncAPIClient, op: OperationDescriptor, input: CallInput, item: Type[_T], options: RequestOptions, edit: Optional[Edit], trail: Optional[PageTrail] = None) -> AsyncPage[_T]:
    body, response, request_id = await client._fetch_page(op, input, options, edit)  # pyright: ignore[reportPrivateUsage]
    return AsyncPage(client, op, input, item, options, edit, body, response, request_id, trail)


class AsyncPaginator(Generic[_T]):
    """A list call not sent yet: first_page() (or, async, await) for one page, iterate it for every item across pages."""

    def __init__(self, client: AsyncAPIClient, op: OperationDescriptor, input: CallInput, item: Type[_T], options: RequestOptions) -> None:
        self._client = client
        self._op = op
        self._input = input
        self._item = item
        self._options = options
        self.pages_fetched: int = 0

    async def first_page(self) -> AsyncPage[_T]:
        if self._options.page_token:
            edit: Optional[Edit] = decode_token(self._options.page_token)
        else:
            edit = first_edit(page_of(self._op), lambda slot, name: _input_sent(self._input, slot, name))
        page = await _fetch(self._client, self._op, self._input, self._item, self._options, edit)
        self.pages_fetched += 1
        return page

    # unasync: async-only
    def __await__(self) -> Generator[Any, None, AsyncPage[_T]]:
        return self.first_page().__await__()

    # unasync: end
    async def iter_pages(self) -> AsyncIterator[AsyncPage[_T]]:
        page = await self.first_page()
        while True:
            yield page
            if not page.has_next_page():
                return
            page = await page.get_next_page()
            self.pages_fetched += 1

    async def __aiter__(self) -> AsyncIterator[_T]:
        async for page in self.iter_pages():
            for value in page.items:
                yield value

    async def to_list(self, *, limit: int) -> List[_T]:
        """At most `limit` items across pages. The bound is required: a list call never reads an unbounded API into memory."""
        _check_limit(limit)
        out: List[_T] = []
        if limit == 0:
            return out
        async for value in self:
            out.append(value)
            if len(out) >= limit:
                break
        return out
