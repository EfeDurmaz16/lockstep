"""Building one request from a descriptor and the caller's input: path, query styles, headers and bodies.

Pure functions: nothing here sends, sleeps or reads the environment, so the sync and async clients share
every rule and the pure vectors (path, query) test them directly.
"""

from __future__ import annotations

import json
import platform
import sys
from typing import Dict, Iterable, List, Mapping, Optional, Sequence, Tuple
from urllib.parse import quote, unquote, urlencode, urlsplit

from ._descriptor import DescriptorField, KitConstants, NotGiven
from ._errors import ValidationError
from ._guards import is_dict, is_mapping, is_sequence
from ._multipart import encode_multipart, file_content, form_pairs

Pairs = List[Tuple[str, str]]

# encodeURIComponent's unreserved set, the one the TypeScript and Go runtimes use.
_PATH_SAFE = "-_.!~*'()"


def stringify(value: object) -> str:
    """A scalar as it goes on the wire: booleans in JSON spelling, None as an empty value."""
    if value is True:
        return "true"
    if value is False:
        return "false"
    if value is None:
        return ""
    return str(value)


def header_value(value: object) -> str:
    """A header parameter's value: an array is joined with commas (OpenAPI simple style)."""
    if is_sequence(value):
        return ",".join(stringify(item) for item in value)
    return stringify(value)


def path_segment(name: str, value: object) -> str:
    """One path parameter as one segment. "", ".", ".." and their percent-encoded forms are refused.

    A refused value would request the collection or the parent path with the caller's credentials,
    because URL normalization removes dot segments.
    """
    if isinstance(value, NotGiven) or value is None:
        raise ValidationError(f"path parameter {name} is required")
    text = stringify(value)
    if text in ("", ".", "..") or unquote(text) in ("", ".", ".."):
        raise ValidationError(f"path parameter {name} cannot be {text!r}")
    # "/" is encoded too: a value is one segment and can never change the route.
    return quote(text, safe=_PATH_SAFE)


def encode_path(template: str, values: Mapping[str, object]) -> str:
    """The template with each {name} replaced by its encoded segment."""
    out: list[str] = []
    index = 0
    while index < len(template):
        start = template.find("{", index)
        if start == -1:
            out.append(template[index:])
            break
        end = template.find("}", start)
        if end == -1:
            out.append(template[index:])
            break
        out.append(template[index:start])
        name = template[start + 1 : end]
        out.append(path_segment(name, values.get(name, NOT_SET)))
        index = end + 1
    return "".join(out)


class _NotSet:
    __slots__ = ()


NOT_SET: object = _NotSet()


def _absent(value: object) -> bool:
    return isinstance(value, (NotGiven, _NotSet))


def serialize_param(name: str, value: object, style: str = "form", explode: bool = True, nullable: bool = False) -> Pairs:
    """The query pairs of one parameter (OpenAPI style and explode). 0 and False are sent; an empty array sends nothing."""
    if _absent(value):
        return []
    if value is None:
        return [(name, "")] if nullable else []
    if is_sequence(value):
        items = [stringify(item) for item in value if item is not None and not _absent(item)]
        if not items:
            return []
        if explode or style == "deepObject":
            return [(name, item) for item in items]
        separator = {"spaceDelimited": " ", "pipeDelimited": "|"}.get(style, ",")
        return [(name, separator.join(items))]
    if is_mapping(value):
        entries = [(str(key), item) for key, item in value.items() if not _absent(item) and item is not None]
        if style == "deepObject":
            out: Pairs = []
            for key, item in entries:
                out.extend(serialize_param(f"{name}[{key}]", item, "deepObject", True))
            return out
        if explode:
            return [(key, stringify(item)) for key, item in entries]
        return [(name, ",".join(part for key, item in entries for part in (key, stringify(item))))] if entries else []
    return [(name, stringify(value))]


def field_pairs(fields: Iterable[DescriptorField], location: str, values: Mapping[str, object]) -> Pairs:
    """The query pairs of every field of one location, in descriptor order."""
    out: Pairs = []
    for spec in fields:
        if spec["in"] != location or spec["wire"] not in values:
            continue
        out.extend(serialize_param(spec["wire"], values[spec["wire"]], spec.get("style", "form"), spec.get("explode", True), spec.get("nullable", False)))
    return out


def comma_items(value: object, style: str = "form", explode: bool = True) -> Optional[List[str]]:
    """The items of a query field sent as one comma-joined value (form with explode false: a list, or a mapping as
    key,value pairs); None for any other. The commas between them are the delimiter and go on the wire literal; a
    comma inside an item is data and is percent-encoded (RFC 6570, as the contract reads it)."""
    if style != "form" or explode or _absent(value) or value is None:
        return None
    if is_sequence(value):
        return [stringify(item) for item in value if item is not None and not _absent(item)]
    if is_mapping(value):
        return [part for key, item in value.items() if not _absent(item) and item is not None for part in (str(key), stringify(item))]
    return None


def field_joined(fields: Iterable[DescriptorField], values: Mapping[str, object]) -> Dict[str, List[str]]:
    """The items of every query field sent comma-joined, by wire name."""
    out: Dict[str, List[str]] = {}
    for spec in fields:
        if spec["in"] != "query" or spec["wire"] not in values:
            continue
        items = comma_items(values[spec["wire"]], spec.get("style", "form"), spec.get("explode", True))
        if items:
            out[spec["wire"]] = items
    return out


def encode_query(pairs: Pairs, joined: Mapping[str, Sequence[str]]) -> str:
    """urlencode(pairs, quote_via=quote), except that a value listed in `joined` under its name (the items of
    comma_items) keeps the commas between its items literal."""
    out: List[str] = []
    for name, value in pairs:
        items = joined.get(name)
        text = ",".join(quote(item, safe="") for item in items) if items is not None and ",".join(items) == value else quote(value, safe="")
        out.append(f"{quote(name, safe='')}={text}")
    return "&".join(out)


def merge_pairs(base: Pairs, layer: Pairs) -> Pairs:
    """`layer` wins: every name it sets replaces that name in `base`."""
    names = {name for name, _ in layer}
    return [pair for pair in base if pair[0] not in names] + layer


def mapping_pairs(values: Optional[Mapping[str, object]]) -> Pairs:
    out: Pairs = []
    for name, value in (values or {}).items():
        out.extend(serialize_param(name, value))
    return out


def origin(url: str) -> Tuple[str, str, int]:
    """Scheme, host and port, with case and the default port normalized."""
    parts = urlsplit(url)
    scheme = parts.scheme.lower()
    try:
        port = parts.port
    except ValueError:
        port = None
    return scheme, (parts.hostname or "").lower(), port or {"http": 80, "https": 443}.get(scheme, 0)


def join_url(base_url: str, path: str) -> str:
    return base_url.rstrip("/") + (path if path.startswith("/") else "/" + path)


def platform_headers(constants: KitConstants) -> dict[str, str]:
    """`x-<slug>-client-*` headers naming the language, package and host. Empty when the kit turned them off."""
    prefix = constants.platform_header_prefix
    if not prefix:
        return {}
    suffixes = constants.contract.platform_suffixes
    values = {
        "lang": "python",
        "packageVersion": constants.version,
        "os": sys.platform,
        "arch": platform.machine().lower() or "unknown",
        "runtime": platform.python_implementation().lower(),
        "runtimeVersion": platform.python_version(),
    }
    return {(prefix + suffixes[key]).lower(): value for key, value in values.items() if key in suffixes}


def without_not_given(value: object) -> object:
    """A request body with every NOT_GIVEN member removed, recursively. None stays: it sends null."""
    if is_dict(value):
        return {key: without_not_given(item) for key, item in value.items() if not isinstance(item, NotGiven)}
    if is_sequence(value):
        return [without_not_given(item) for item in value if not isinstance(item, NotGiven)]
    return value


def encode_body(encoding: str, content_type: str, value: object, files: Sequence[str] = ()) -> Tuple[bytes, str]:
    """The body bytes and the content type to send for one encoding."""
    if encoding == "json":
        return json.dumps(without_not_given(value), ensure_ascii=False, separators=(",", ":")).encode(), "application/json"
    if encoding == "form":
        return urlencode(form_pairs(without_not_given(value))).encode(), "application/x-www-form-urlencoded"
    if encoding == "multipart":
        data, boundary = encode_multipart(without_not_given(value), files)
        return data, f"multipart/form-data; boundary={boundary}"
    if encoding == "text":
        if not isinstance(value, str):
            raise ValidationError("a text body must be a str")
        return value.encode(), content_type or "text/plain; charset=utf-8"
    if encoding == "bytes":
        return file_content(value, "body")[1], content_type or "application/octet-stream"
    raise ValidationError(f"unknown body encoding {encoding!r}")


def accept_for(kind: str, streaming: bool) -> str:
    if kind == "sse" or streaming:
        return "text/event-stream"
    if kind == "bytes":
        return "application/octet-stream"
    if kind == "text":
        return "text/plain"
    return "application/json"
