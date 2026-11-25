"""Response models (design 5.7): lenient by default, strict on request.

Generated response types subclass BaseModel. `construct_type` builds a value by its annotation without
validation: unknown fields are kept, an unknown enum value is kept as its string, and a value that does not
fit its annotation is kept as it is, so a server that adds a field or an enum value never breaks a caller.
`validate_type` is the strict path (client option strict_responses): it raises ValidationError instead.
"""

from __future__ import annotations

import json
from typing import Any, ClassVar, Dict, List, Optional, Union, cast, get_args, get_origin

import pydantic
from pydantic import ConfigDict, PrivateAttr
from typing_extensions import Literal

from ._errors import ValidationError
from ._guards import as_any, is_dict, is_list

# A repr longer than this is cut, so logging a large model never floods a log.
_REPR_LIMIT = 1024


class BaseModel(pydantic.BaseModel):
    """A response model. Unknown server fields are kept; `_request_id` is the id of the response it came from.

    defer_build: a schema is compiled on first validation, not at import, so a large kit imports fast.
    """

    model_config: ClassVar[ConfigDict] = ConfigDict(extra="allow", validate_by_alias=True, validate_by_name=True, defer_build=True)
    _request_id: Optional[str] = PrivateAttr(default=None)

    def __getitem__(self, key: str) -> object:
        return self.to_dict()[key]

    def to_dict(self) -> Dict[str, Any]:
        """The model as plain JSON data, by wire names, unknown fields included."""
        return self.model_dump(mode="json", by_alias=True, exclude_unset=True, warnings=False)

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False)

    def __repr__(self) -> str:
        text = super().__repr__()
        return text if len(text) <= _REPR_LIMIT else text[: _REPR_LIMIT - 3] + "..."


def _is_model(annotation: object) -> bool:
    return isinstance(annotation, type) and issubclass(annotation, pydantic.BaseModel)


def construct_type(value: object, annotation: object) -> object:
    """Build `value` as `annotation` without validation (lenient)."""
    if value is None or annotation is object or annotation is Any:
        return value
    if isinstance(annotation, type) and issubclass(annotation, pydantic.BaseModel):
        if not is_dict(value):
            return value
        fields = annotation.model_fields
        by_wire = {(info.alias or name): name for name, info in fields.items()}
        built: Dict[str, object] = {}
        for key, item in value.items():
            name = by_wire.get(key, key)
            info = fields.get(name)
            built[name] = construct_type(item, info.annotation) if info is not None else item
        return annotation.model_construct(None, **cast(Dict[str, Any], built))
    origin = get_origin(annotation)
    args = get_args(annotation)
    if origin is Union:
        # A tagged union: the model whose literal tag matches; else the first model that the dict fits.
        options = [option for option in args if option is not type(None)]
        if is_dict(value):
            for option in options:
                if _is_model(option) and _tag_matches(value, option):
                    return construct_type(value, option)
            for option in options:
                if _is_model(option):
                    return construct_type(value, option)
        for option in options:
            if not _is_model(option):
                return construct_type(value, option)
        return value
    if origin is list and args and is_list(value):
        return [construct_type(item, args[0]) for item in value]
    if origin is dict and len(args) == 2 and is_dict(value):
        return {key: construct_type(item, args[1]) for key, item in value.items()}
    # Literal (an enum): an unknown value is kept as it came.
    return value


def _tag_matches(value: Dict[str, object], model: object) -> bool:
    fields = cast(type[pydantic.BaseModel], model).model_fields
    for name, info in fields.items():
        if get_origin(info.annotation) is Literal:
            wire = info.alias or name
            if wire in value:
                return value[wire] in get_args(info.annotation)
    return False


def validate_type(value: object, annotation: object) -> object:
    """Validate `value` against `annotation` (strict mode). Raises ValidationError."""
    if annotation is object or annotation is Any:
        return value
    try:
        return pydantic.TypeAdapter(as_any(annotation)).validate_python(value)
    except pydantic.ValidationError as cause:
        raise ValidationError(f"the response does not match {getattr(annotation, '__name__', annotation)!s}: {cause.error_count()} problem(s)") from cause


def with_request_id(value: object, request_id: Optional[str]) -> object:
    """Attach the response's request id to a model result (`result._request_id`)."""
    if isinstance(value, BaseModel):
        value._request_id = request_id  # pyright: ignore[reportPrivateUsage]
    elif is_list(value):
        items: List[object] = value
        for item in items:
            if isinstance(item, BaseModel):
                item._request_id = request_id  # pyright: ignore[reportPrivateUsage]
    return value
