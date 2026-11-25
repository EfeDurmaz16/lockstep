"""The base of every generated response model: lenient, keeps unknown fields, and converts back to plain data."""

from __future__ import annotations

import json
from typing import Any, ClassVar, Union, cast, get_args, get_origin

import pydantic
from pydantic import ConfigDict

from ._guards import is_dict, is_list

# A repr longer than this is cut, so logging a large model never floods a log.
_REPR_LIMIT = 1024


class BaseModel(pydantic.BaseModel):
    """Validated semantic response. Unknown server fields are preserved.

    defer_build: a schema is compiled on first validation, not at import. A
    several-hundred-operation kit otherwise spends minutes importing.
    """

    model_config: ClassVar[ConfigDict] = ConfigDict(extra="allow", validate_by_alias=True, validate_by_name=True, defer_build=True)

    def __getitem__(self, key: str) -> object:
        return self.model_dump(by_alias=True)[key]

    def to_dict(self) -> dict[str, Any]:
        """The model as plain JSON data, by wire names, unknown fields included."""
        return self.model_dump(mode="json", by_alias=True, exclude_unset=True, warnings=False)

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, sort_keys=False)

    def __repr__(self) -> str:
        text = super().__repr__()
        return text if len(text) <= _REPR_LIMIT else text[: _REPR_LIMIT - 3] + "..."


def construct_type(value: object, annotation: object) -> object:
    """Build `value` as `annotation` without validation.

    A model is constructed field by field, recursively by annotation; a value that does not
    fit its annotation is kept as it is; unknown fields are kept. Strict validation is the
    caller's choice (`model_validate`), not this function's.
    """
    if value is None:
        return None
    if isinstance(annotation, type) and issubclass(annotation, pydantic.BaseModel):
        if not is_dict(value):
            return value
        fields = annotation.model_fields
        by_wire = {(info.alias or name): name for name, info in fields.items()}
        built: dict[str, object] = {}
        for key, item in value.items():
            name = by_wire.get(key, key)
            info = fields.get(name)
            built[name] = construct_type(item, info.annotation) if info is not None else item
        return annotation.model_construct(None, **cast(dict[str, Any], built))
    origin = get_origin(annotation)
    args = get_args(annotation)
    if origin is Union:
        for option in args:
            if option is type(None):
                continue
            if isinstance(option, type) and issubclass(option, pydantic.BaseModel) and is_dict(value):
                return construct_type(value, option)
        return value
    if origin is list and args and is_list(value):
        return [construct_type(item, args[0]) for item in value]
    if origin is dict and len(args) == 2 and is_dict(value):
        return {key: construct_type(item, args[1]) for key, item in value.items()}
    return value
