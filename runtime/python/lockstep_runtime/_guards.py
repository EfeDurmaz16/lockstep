"""Type guards for decoded JSON.

Decoded JSON is `object` until checked. These narrow it for type checkers exactly as
isinstance does at run time, so the code after a check is typed, not Unknown.
"""

from __future__ import annotations

from typing import Any, Mapping, Union

from typing_extensions import TypeIs


def is_dict(value: object) -> TypeIs[dict[str, object]]:
    return isinstance(value, dict)


def is_list(value: object) -> TypeIs[list[object]]:
    return isinstance(value, list)


def is_sequence(value: object) -> TypeIs[Union[list[object], tuple[object, ...]]]:
    return isinstance(value, (list, tuple))


def is_mapping(value: object) -> TypeIs[Mapping[str, object]]:
    return isinstance(value, Mapping)


def is_page(value: object) -> TypeIs[dict[str, Any]]:
    """A decoded list page. Pagers read its fields loosely, so they are Any, not object."""
    return isinstance(value, dict)
