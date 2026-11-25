"""Request bodies other than JSON: multipart parts with file inputs, and form-urlencoded pairs."""

from __future__ import annotations

import os
import secrets
from typing import List, Sequence, Tuple, Union, cast

from ._errors import ValidationError
from ._guards import is_dict, is_list


class Upload:
    """A file part with explicit wire metadata."""

    def __init__(self, data: bytes, filename: str = "upload", content_type: str = "application/octet-stream") -> None:
        self.data: bytes = bytes(data)
        self.filename: str = filename
        self.content_type: str = content_type


def file_content(value: object, label: str) -> Tuple[str, bytes, str]:
    """(filename, bytes, content type) of a file input: bytes, a binary file object, a path (os.PathLike), an
    Upload, or a (name, content[, content type]) tuple. Anything else is refused before the request is built."""
    if isinstance(value, Upload):
        return value.filename, value.data, value.content_type
    if isinstance(value, bytes):
        return "upload", value, "application/octet-stream"
    if isinstance(value, bytearray):
        return "upload", bytes(value), "application/octet-stream"
    if isinstance(value, os.PathLike):
        path = os.fspath(cast("os.PathLike[str]", value))
        with open(path, "rb") as handle:
            return os.path.basename(path), handle.read(), "application/octet-stream"
    if isinstance(value, tuple):
        parts = cast(Tuple[object, ...], value)
        if len(parts) in (2, 3) and isinstance(parts[0], str):
            kind = parts[2] if len(parts) == 3 else "application/octet-stream"
            if isinstance(kind, str):
                _, data, _ = file_content(parts[1], label)
                return parts[0], data, kind
        raise ValidationError(f"{label}: a file tuple is (name, content) or (name, content, content type)")
    read: object = getattr(value, "read", None)
    if callable(read):
        read_back: object = read()
        if isinstance(read_back, str):
            read_back = read_back.encode()
        if not isinstance(read_back, bytes):
            raise ValidationError(f"{label}: the file object did not return bytes")
        name: object = getattr(value, "name", None)
        return (os.path.basename(name) if isinstance(name, str) and name else "upload"), read_back, "application/octet-stream"
    raise ValidationError(f"{label} must be bytes, a file object, a path, an Upload or a (name, content, type) tuple, not {type(value).__name__}")


def _scalar(value: object) -> str:
    if value is True:
        return "true"
    if value is False:
        return "false"
    return str(value)


def form_pairs(body: object) -> List[Tuple[str, str]]:
    """A form body as wire pairs: arrays repeat the key, nested objects use bracketed keys."""
    out: List[Tuple[str, str]] = []

    def walk(prefix: str, value: object) -> None:
        if value is None:
            return
        if is_list(value):
            for item in value:
                walk(prefix, item)
        elif is_dict(value):
            for key, inner in value.items():
                walk(f"{prefix}[{key}]" if prefix else str(key), inner)
        else:
            out.append((prefix, _scalar(value)))

    if not is_dict(body):
        raise ValidationError("a form body must be an object")
    walk("", body)
    return out


Part = Tuple[str, Union[str, Tuple[str, bytes, str]]]


def multipart_parts(body: object, files: Sequence[str]) -> List[Part]:
    """The parts of a multipart body in the caller's order. A declared file part must hold a file input."""
    if not is_dict(body):
        raise ValidationError("a multipart body must be an object")
    out: List[Part] = []

    def walk(prefix: str, value: object, is_file: bool) -> None:
        if value is None:
            return
        if is_list(value):
            for item in value:
                walk(prefix, item, is_file)
        elif is_file or isinstance(value, (Upload, bytes, bytearray)):
            out.append((prefix, file_content(value, f"file part {prefix}")))
        elif is_dict(value):
            for key, inner in value.items():
                walk(f"{prefix}[{key}]", inner, False)
        else:
            out.append((prefix, _scalar(value)))

    for key, value in body.items():
        walk(str(key), value, key in files)
    return out


def _safe(value: str, label: str) -> str:
    if "\r" in value or "\n" in value:
        raise ValidationError(f"multipart {label} must not contain CR or LF")
    return value.replace('"', "%22")


def encode_multipart(body: object, files: Sequence[str] = ()) -> Tuple[bytes, str]:
    """The multipart body and its boundary. The boundary is chosen so it occurs in no part."""
    parts = multipart_parts(body, files)
    payloads: List[bytes] = [part[1] if isinstance(part, tuple) else part.encode() for _, part in parts]
    while True:
        boundary = "lockstep-" + secrets.token_hex(16)
        if all(boundary.encode() not in payload for payload in payloads):
            break
    segments: List[bytes] = []
    for name, part in parts:
        key = _safe(name, "field name")
        if isinstance(part, tuple):
            filename, data, content_type = part
            head = f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"; filename="{_safe(filename, "filename")}"\r\nContent-Type: {_safe(content_type, "content type")}\r\n\r\n'
            segments.extend((head.encode(), data, b"\r\n"))
        else:
            segments.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n'.encode() + part.encode() + b"\r\n")
    segments.append(f"--{boundary}--\r\n".encode())
    return b"".join(segments), boundary
