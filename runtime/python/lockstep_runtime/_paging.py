"""Pure pagination rules shared by the sync and async pagers: where the next cursor and the rows are."""

from __future__ import annotations

import json
from typing import Any, Awaitable, Callable, Mapping, Optional, TypeVar
from urllib.parse import SplitResult, parse_qsl, urlencode, urljoin, urlsplit

from ._guards import is_dict, is_list, is_page

_Q = TypeVar("_Q")

# How a pager fetches one page for a request: sync and async forms.
Fetch = Callable[[_Q], object]
AsyncFetch = Callable[[_Q], Awaitable[object]]

# The one shared list of names, the same list the TypeScript and Go runtimes and the check oracle read.
CURSOR_KEYS = ("next_cursor", "nextCursor", "next_page_token", "nextPageToken", "next_page", "nextPage", "end_cursor", "endCursor", "cursor")
NESTED_CURSOR_KEYS = (*CURSOR_KEYS, "next")
CURSOR_ENVELOPES = ("", "meta", "data")
LOOSE_ROW_KEYS = ("data", "items", "results")
ENVELOPE_SKIP = ("errors", "error", "warnings", "messages", "pagination", "meta", "metadata", "links", "cursors", "cursor", "next_cursor", "success", "has_more", "result_info")


def cursor_value(holder: Mapping[str, object], keys: tuple[str, ...]) -> object:
    for key in keys:
        value = holder.get(key)
        if isinstance(value, str) and value:
            return value
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return value
    return None


def loose_cursor(page: Mapping[str, object]) -> object:
    """Read the next cursor from the one shared list of names and envelopes."""
    top = cursor_value(page, CURSOR_KEYS)
    if top is not None:
        return top
    # A nested next is a cursor. A top-level next is usually a link.
    for envelope in CURSOR_ENVELOPES:
        holder = page if not envelope else page.get(envelope)
        if not is_dict(holder):
            continue
        block = holder.get("pagination")
        if not is_dict(block):
            continue
        nested = cursor_value(block, NESTED_CURSOR_KEYS)
        if nested is not None:
            return nested
    return None


def wire_origin(parts: SplitResult) -> tuple[str, str, Optional[int]]:
    """URL.origin, which the TypeScript pager compares: host casing and a default port carry no meaning."""
    default = {"http": 80, "https": 443}.get(parts.scheme.lower())
    return (parts.scheme.lower(), (parts.hostname or "").lower(), parts.port or default)


def continuation_query(next_value: object, base_url: str, path: str, current_query: Mapping[str, Any]) -> Optional[dict[str, Any]]:
    """The query of a same-origin, same-path next link, or None when the value is not such a link."""
    if not isinstance(next_value, str) or not next_value:
        return None
    lower = next_value.lower()
    if not (lower.startswith("http://") or lower.startswith("https://") or next_value.startswith(("/", "?", "./", "../")) or "?" in next_value or "/" in next_value):
        return None
    root = base_url[:-1] if base_url.endswith("/") else base_url
    expected_url = root + (path if path.startswith("/") else "/" + path)
    current_url = expected_url + (("?" + urlencode(current_query, doseq=True)) if current_query else "")
    expected = urlsplit(expected_url)
    linked = urlsplit(urljoin(current_url, next_value))
    if (wire_origin(linked), linked.path) != (wire_origin(expected), expected.path):
        return None
    out: dict[str, Any] = {}
    for key, value in parse_qsl(linked.query, keep_blank_values=True):
        current: object = out.get(key)
        if key not in out:
            out[key] = value
        elif is_list(current):
            current.append(value)
        else:
            out[key] = [current, value]
    return out


def loose_rows(page: object, strict: bool = False) -> list[Any]:
    """Rows for an undeclared itemsPath: the same keys the harness reads."""
    if is_list(page):
        return page
    if not is_dict(page):
        return []
    for key in LOOSE_ROW_KEYS:
        rows = page.get(key)
        if is_list(rows):
            return rows
    # One array-valued field outside the error/meta envelope keys is unambiguously the rows.
    arrays = [value for key, value in page.items() if key not in ENVELOPE_SKIP and is_list(value)]
    if len(arrays) == 1:
        return arrays[0]
    # A paginated page whose rows cannot be located must not read as an empty API.
    if strict:
        raise RuntimeError("cannot locate rows in page; keys were [" + ", ".join(str(key) for key in page.keys()) + "]")
    return []


def page_key(rows: list[Any]) -> str:
    """Canonical row content used to reject a replayed page before yielding it twice."""
    return json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def last_row_id(rows: list[Any]) -> object:
    """The next cursor of a `has_more` page that names none: its last row's id (Stripe and Resend style)."""
    last: object = rows[-1] if rows else None
    if is_dict(last):
        value = last.get("id")
        if (isinstance(value, str) and value) or (isinstance(value, int) and not isinstance(value, bool)):
            return value
    return None


def has_more_next(page: object, rows: list[Any]) -> object:
    """The continuation of a `has_more` page that names no cursor: its last row's id, or a last_id beside the rows."""
    if not is_page(page) or (page.get("has_more") is not True and page.get("hasMore") is not True):
        return None
    row_id = last_row_id(rows)
    if row_id is not None:
        return row_id
    for key in ("last_id", "lastId"):
        value = page.get(key)
        if isinstance(value, str) and value:
            return value
    return None
