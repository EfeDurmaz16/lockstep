"""Type guards and readers for decoded JSON.

Decoded JSON is `object` until checked. These narrow it for type checkers exactly as
isinstance does at run time, so the code after a check is typed, not Unknown.
"""

from __future__ import annotations

from typing import Any, Mapping, Optional, Sequence, Union

from typing_extensions import TypeIs


def is_dict(value: object) -> TypeIs[dict[str, object]]:
    return isinstance(value, dict)


def is_list(value: object) -> TypeIs[list[object]]:
    return isinstance(value, list)


def is_sequence(value: object) -> TypeIs[Union[list[object], tuple[object, ...]]]:
    return isinstance(value, (list, tuple))


def is_mapping(value: object) -> TypeIs[Mapping[str, object]]:
    return isinstance(value, Mapping)


def is_int(value: object) -> TypeIs[int]:
    return isinstance(value, int) and not isinstance(value, bool)


def is_number(value: object) -> TypeIs[Union[int, float]]:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def value_at(value: object, path: Sequence[object]) -> object:
    """The value at a JSON path of keys and indexes, or None when any step is missing."""
    current: object = value
    for step in path:
        if is_dict(current) and isinstance(step, str):
            current = current.get(step)
        elif is_list(current) and is_int(step) and -len(current) <= step < len(current):
            current = current[step]
        else:
            return None
    return current


def text_at(value: object, path: Sequence[object]) -> Optional[str]:
    """A non-empty string (or a number, as text) at a JSON path."""
    found = value_at(value, path)
    if isinstance(found, str) and found:
        return found
    if is_number(found):
        return str(found)
    return None


def as_any(value: object) -> Any:
    """Hand a checked value to an API typed `Any` (pydantic, httpx) without an Unknown leak."""
    return value
