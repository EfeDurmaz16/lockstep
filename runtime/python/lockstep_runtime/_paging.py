"""Pagination rules (design 5.4), shared by the sync and async pages: one stepper per descriptor page kind.

A stepper answers one question: given the request that produced this page and the response, what edit
makes the next request, or is this the last page. An edit is plain data ({"query": {...}}, {"body": {...}},
{"header": {...}} or {"url": ...}), so it is also the opaque page token a caller can resume from.
"""

from __future__ import annotations

import base64
import json
import re
from typing import Any, Callable, List, Mapping, Optional, Set, Tuple
from urllib.parse import urljoin, urlsplit

from ._descriptor import DescriptorPage, DescriptorSlot
from ._errors import RedirectRefusedError, ResponseDecodeError, ValidationError
from ._guards import is_dict, is_int, is_list, is_number, value_at
from ._request import origin

# Edit = {"query"|"body"|"header": {name: value}} or {"url": absolute url}.
Edit = Mapping[str, object]

# The one shared list of names, the same list the TypeScript and Go runtimes and the check oracle read.
# A cursor descriptor whose `next` path is empty (the spec names no cursor field) looks the cursor up here.
CURSOR_KEYS = ("next_cursor", "nextCursor", "next_page_token", "nextPageToken", "next_page", "nextPage", "end_cursor", "endCursor", "cursor")
NESTED_CURSOR_KEYS = (*CURSOR_KEYS, "next")
CURSOR_ENVELOPES = ("", "meta", "data")
# Rows of a page whose items path is empty and whose body is an object.
LOOSE_ROW_KEYS = ("data", "items", "results")
ENVELOPE_SKIP = ("errors", "error", "warnings", "messages", "pagination", "meta", "metadata", "links", "cursors", "cursor", "next_cursor", "success", "has_more", "result_info")

HAS_MORE_WITHOUT_ID = "the page says has_more, but its last item carries no id to continue from; the rest of the list cannot be requested"
# A server that ignores the continuation answers the page just read again; the walk fails closed instead of looping.
NO_PROGRESS = "pagination made no progress: repeated page"
# A next request this walk already sent (a cursor cycle such as B, A, B): the walk fails closed instead of looping.
REPEATED_REQUEST = "pagination made no progress: repeated request"

_LINK = re.compile(r"<([^>]*)>\s*((?:;\s*[^;,]+)*)")


def _cursor_value(holder: Mapping[str, object], keys: Tuple[str, ...]) -> object:
    for key in keys:
        value = holder.get(key)
        if (isinstance(value, str) and value) or is_number(value):
            return value
    return None


def loose_cursor(body: object) -> object:
    """The next cursor read by key, for a cursor the spec does not name."""
    if not is_dict(body):
        return None
    top = _cursor_value(body, CURSOR_KEYS)
    if top is not None:
        return top
    for envelope in CURSOR_ENVELOPES:
        holder = body if not envelope else body.get(envelope)
        block = holder.get("pagination") if is_dict(holder) else None
        if is_dict(block):
            nested = _cursor_value(block, NESTED_CURSOR_KEYS)
            if nested is not None:
                return nested
    return None


def is_link_reference(value: str, declared_cursor: bool) -> bool:
    """True when a next value is a link and not an opaque token (the check oracle's rule, src/paginate.ts nextLink).

    An absolute http(s) URL, a path, a query or a dot path; a value with a "?" (a token never carries one); a value
    with a "/" only when it is not the declared cursor field (a third of base64 tokens carry one).
    """
    lower = value.lower()
    if lower.startswith(("http://", "https://")) or value.startswith(("/", "?", "./", "../")) or "?" in value:
        return True
    return "/" in value and not declared_cursor


def cursor_link(body: object, next_path: List[Any]) -> Optional[str]:
    """The link a cursor page continues at: a top-level `next` link reference, or a cursor that is an absolute URL."""
    top = body.get("next") if is_dict(body) else None
    if isinstance(top, str) and top and is_link_reference(top, list(next_path) == ["next"]):
        return top
    cursor = value_at(body, next_path) if next_path else loose_cursor(body)
    if isinstance(cursor, str) and cursor.lower().startswith(("http://", "https://")):
        return cursor
    return None


def same_items(left: List[object], right: List[object]) -> bool:
    """True when two pages carry the same items (canonical JSON)."""

    def canonical(items: List[object]) -> str:
        return json.dumps(items, sort_keys=True, separators=(",", ":"), default=str)

    return canonical(left) == canonical(right)


def page_items(page: DescriptorPage, body: object) -> List[object]:
    """The items at the page's items path. An empty path is the body itself; anything but an array is no items."""
    path = page["items"]
    found = value_at(body, path) if path else body
    if is_list(found):
        return found
    if not path and is_dict(found):
        for key in LOOSE_ROW_KEYS:
            rows = found.get(key)
            if is_list(rows):
                return rows
        arrays = [value for key, value in found.items() if key not in ENVELOPE_SKIP and is_list(value)]
        if len(arrays) == 1 and is_list(arrays[0]):
            return arrays[0]
    return []


def link_next(header: Optional[str]) -> Optional[str]:
    """The rel="next" target of an RFC 8288 Link header."""
    if not header:
        return None
    for match in _LINK.finditer(header):
        params = match.group(2)
        for param in params.split(";"):
            name, _, value = param.strip().partition("=")
            if name.strip().lower() == "rel" and "next" in value.strip().strip('"').lower().split():
                return match.group(1).strip()
    return None


def _slot_edit(slot: DescriptorSlot, value: object) -> Edit:
    return {slot["in"]: {slot["name"]: value}}


def _continues(value: object) -> bool:
    return (isinstance(value, str) and value != "") or is_number(value)


def _number(value: object, default: int) -> int:
    if is_int(value):
        return value
    if isinstance(value, str) and value.isdigit():
        return int(value)
    return default


def _link_header_edit(headers: Mapping[str, str], request_url: str, warn: Callable[[str], None]) -> Optional[Edit]:
    """The Link header's next: followed on this origin only, else None with a warning."""
    target = link_next(next((value for key, value in headers.items() if key.lower() == "link"), None))
    if not target:
        return None
    absolute = urljoin(request_url, target)
    if origin(absolute) != origin(request_url):
        warn(f"the next page link points at another origin ({origin(absolute)[1]}); the list stops here")
        return None
    return {"url": absolute}


def next_edit(page: DescriptorPage, sent: Callable[[str, str], object], body: object, headers: Mapping[str, str], request_url: str, items: List[object], warn: Callable[[str], None]) -> Optional[Edit]:
    """The edit for the next request, or None on the last page. `sent(slot, name)` is the value that request sent."""
    step = page["step"]
    found = value_at(body, page["items"]) if page["items"] else body
    if not is_list(found) and not (not page["items"] and is_dict(found)):
        # The items are not an array: the list ends here, whatever the page says about more.
        return None
    if step["kind"] == "cursor":
        if "done" in step and value_at(body, step["done"]) is False:
            return None
        link = cursor_link(body, list(step["next"]))
        if link is not None:
            # A link continues the list at that URL, its query replacing the query. It must stay on this list's route.
            absolute = urljoin(request_url, link)
            if origin(absolute) != origin(request_url) or urlsplit(absolute).path != urlsplit(request_url).path:
                where = f"origin ({origin(absolute)[1]})" if origin(absolute) != origin(request_url) else f"path ({urlsplit(absolute).path})"
                warn(f"the next page link points at another {where}; the list stops here")
                return None
            return {"url": absolute}
        cursor = value_at(body, step["next"]) if step["next"] else loose_cursor(body)
        if _continues(cursor):
            return _slot_edit(step["param"], cursor)
        # A cursor the spec names no field for (GitHub's after, cursor and since lists) may go on in the Link header,
        # read as the linkHeader kind reads it: its next, on this origin only.
        return None if step["next"] else _link_header_edit(headers, request_url, warn)
    if step["kind"] == "afterId":
        if value_at(body, step["hasMore"]) is not True or not items:
            return None
        id_path = list(step["id"])
        items_path = list(page["items"])
        tail = id_path[len(items_path) :] if id_path[: len(items_path)] == items_path else id_path
        last = value_at(items[-1], tail)
        if not _continues(last):
            # has_more with no id to continue from: the rest of the list cannot be asked for, so say so instead of ending.
            raise ResponseDecodeError(HAS_MORE_WITHOUT_ID)
        return _slot_edit(step["param"], last)
    if step["kind"] == "page":
        slot = step["param"]
        if "next" in step:
            # A declared next page: its value is the next request; null, absent, or the page just sent ends the list.
            following = value_at(body, step["next"])
            sent_page = sent(slot["in"], slot["name"])
            if not items or not _continues(following) or str(following) == str(step["start"] if sent_page is None else sent_page):
                return None
            return _slot_edit(slot, following)
        number = _number(sent(slot["in"], slot["name"]), step["start"])
        total = value_at(body, step["totalPages"]) if "totalPages" in step else None
        current = value_at(body, step["current"]) if "current" in step else None
        if not items or (is_number(total) and (number >= total or (is_number(current) and current >= total))):
            return None
        return _slot_edit(slot, number + 1)
    if step["kind"] == "offset":
        slot = step["param"]
        offset = _number(sent(slot["in"], slot["name"]), 0)
        total = value_at(body, step["total"]) if "total" in step else None
        if not items or (is_number(total) and offset + len(items) >= total):
            return None
        return _slot_edit(slot, offset + len(items))
    if step["kind"] == "linkHeader":
        return _link_header_edit(headers, request_url, warn)
    if step["kind"] == "nextUrl":
        next_url = value_at(body, step["next"])
        if not isinstance(next_url, str) or not next_url:
            return None
        absolute = urljoin(request_url, next_url)
        if origin(absolute) != origin(request_url):
            raise RedirectRefusedError(f"the next page URL points at another origin ({origin(absolute)[1]}); it was not requested")
        return {"url": absolute}
    raise ValidationError(f"unknown page kind {step!r}")


def first_edit(page: DescriptorPage, sent: Callable[[str, str], object]) -> Optional[Edit]:
    """The edit of a list's first request: a page list with a declared next page sends its start page when the caller sent none."""
    step = page["step"]
    if step["kind"] != "page" or "next" not in step:
        return None
    slot = step["param"]
    return _slot_edit(slot, step["start"]) if sent(slot["in"], slot["name"]) is None else None


def edit_key(edit: Optional[Edit]) -> str:
    """The identity of a page request within one walk: the caller's input is fixed, so the edit alone tells requests apart."""
    return json.dumps(edit, sort_keys=True, separators=(",", ":"), default=str)


class PageTrail:
    """The requests a walk sent, newest first. `sent` is shared by the walk and may hold requests of a branch that is
    no longer this page's (get_next_page called twice on one page), so a hit there is confirmed on the parent chain."""

    __slots__ = ("key", "parent", "sent")

    def __init__(self, key: str, parent: Optional[PageTrail]) -> None:
        self.key: str = key
        self.parent: Optional[PageTrail] = parent
        self.sent: Set[str] = parent.sent if parent is not None else set()
        self.sent.add(key)

    def holds(self, key: str) -> bool:
        if key not in self.sent:
            return False
        at: Optional[PageTrail] = self
        while at is not None:
            if at.key == key:
                return True
            at = at.parent
        return False


def encode_token(edit: Edit) -> str:
    """The opaque token of an edit: base64url of its JSON."""
    return base64.urlsafe_b64encode(json.dumps(edit, sort_keys=True, separators=(",", ":")).encode()).decode().rstrip("=")


def decode_token(token: str) -> Edit:
    try:
        padded = token + "=" * (-len(token) % 4)
        value: Any = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
    except (ValueError, UnicodeDecodeError) as cause:
        raise ValidationError("the page token is not one this client issued") from cause
    if not is_dict(value) or not all(key in ("query", "body", "header", "url") for key in value):
        raise ValidationError("the page token is not one this client issued")
    return value
