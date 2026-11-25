"""Request body encodings other than JSON: multipart parts and form-urlencoded pairs."""

from __future__ import annotations

import secrets
from typing import Union

from ._guards import is_dict, is_sequence


class Upload:
    """A binary multipart part with explicit wire metadata."""

    def __init__(self, data: bytes, filename: str, content_type: str = "application/octet-stream") -> None:
        self.data: bytes = bytes(data)
        self.filename: str = filename
        self.content_type: str = content_type


MultipartValue = Union[Upload, bytes, bytearray, memoryview, str]


def form_pairs(body: object) -> list[tuple[str, str]]:
    """Flatten a form body to wire pairs (style=form, explode=true), mirroring the TypeScript client."""
    out: list[tuple[str, str]] = []

    def walk(prefix: str, value: object) -> None:
        if value is None:
            return
        if is_sequence(value):
            for item in value:
                walk(prefix, item)
        elif is_dict(value):
            for key, inner in value.items():
                walk(f"{prefix}[{key}]" if prefix else str(key), inner)
        else:
            out.append((prefix, str(value)))

    if is_dict(body):
        for key, value in body.items():
            walk(str(key), value)
    return out


def multipart_pairs(body: object) -> list[tuple[str, MultipartValue]]:
    """Flatten multipart values while preserving Upload and raw byte values."""
    out: list[tuple[str, MultipartValue]] = []

    def walk(prefix: str, value: object) -> None:
        if value is None:
            return
        if isinstance(value, (Upload, bytes, bytearray)):
            out.append((prefix, value))
        elif isinstance(value, memoryview):
            out.append((prefix, value.tobytes()))
        elif is_sequence(value):
            for item in value:
                walk(prefix, item)
        elif is_dict(value):
            for key, inner in value.items():
                walk(f"{prefix}[{key}]" if prefix else str(key), inner)
        else:
            out.append((prefix, str(value)))

    if is_dict(body):
        for key, value in body.items():
            walk(str(key), value)
    return out


def multipart_boundary(pairs: list[tuple[str, MultipartValue]]) -> str:
    """Choose a runtime boundary that cannot occur in any part payload."""
    payloads: list[bytes] = []
    for _, value in pairs:
        if isinstance(value, Upload):
            payloads.append(value.data)
        elif isinstance(value, (bytes, bytearray, memoryview)):
            payloads.append(bytes(value))
        else:
            payloads.append(str(value).encode())
    while True:
        boundary = "----boundary-" + secrets.token_hex(16)
        marker = boundary.encode()
        if all(marker not in payload for payload in payloads):
            return boundary


def safe_multipart_metadata(value: object, label: str) -> str:
    text = str(value)
    if "\r" in text or "\n" in text:
        raise ValueError(f"multipart {label} must not contain CR or LF")
    return text.replace('"', "%22")


def encode_multipart(body: object) -> tuple[bytes, str]:
    """The multipart body and its boundary."""
    pairs = multipart_pairs(body)
    boundary = multipart_boundary(pairs)
    segments: list[bytes] = []
    for part_name, part in pairs:
        safe_key = safe_multipart_metadata(part_name, "field name")
        if isinstance(part, Upload):
            safe_name = safe_multipart_metadata(part.filename, "filename")
            safe_type = safe_multipart_metadata(part.content_type, "content type")
            head = f'--{boundary}\r\nContent-Disposition: form-data; name="{safe_key}"; filename="{safe_name}"\r\nContent-Type: {safe_type}\r\n\r\n'
            segments.extend((head.encode(), part.data, b"\r\n"))
        elif isinstance(part, (bytes, bytearray, memoryview)):
            head = f'--{boundary}\r\nContent-Disposition: form-data; name="{safe_key}"; filename="blob"\r\nContent-Type: application/octet-stream\r\n\r\n'
            segments.extend((head.encode(), bytes(part), b"\r\n"))
        else:
            segments.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{safe_key}"\r\n\r\n{part}\r\n'.encode())
    segments.append(f"--{boundary}--\r\n".encode())
    return b"".join(segments), boundary
