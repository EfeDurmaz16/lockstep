"""Reading a response (design 5.5, 5.6): decode by content type, the request id, and the error for a failure status."""

from __future__ import annotations

import json
from typing import Iterable, List, Mapping, Optional, cast

import httpx

from ._descriptor import DescriptorErrorPaths, KitConstants, OperationDescriptor
from ._errors import ERROR_CLASSES, ApiError, LogicalError, ResponseDecodeError, error_code_of, error_message_of, status_message
from ._models import construct_type
from ._redact import Redactor, scrub


def request_id_of(headers: Mapping[str, str], names: Iterable[str]) -> Optional[str]:
    """The first request id header of the kit's list that the response carries."""
    lowered = {key.lower(): value for key, value in headers.items()}
    for name in names:
        value = lowered.get(name.lower())
        if value:
            return value
    return None


class BinaryResponse:
    """A response body returned as bytes, never decoded as text: a download, or a body the server did not declare as JSON."""

    def __init__(self, content: bytes, response: httpx.Response, request_id: Optional[str]) -> None:
        self.content: bytes = content
        self.response: httpx.Response = response
        self.request_id: Optional[str] = request_id

    @property
    def content_type(self) -> Optional[str]:
        value: Optional[str] = self.response.headers.get("content-type")
        return value

    def read(self) -> bytes:
        return self.content

    def write_to_file(self, path: str) -> None:
        with open(path, "wb") as handle:
            handle.write(self.content)

    def __repr__(self) -> str:
        return f"<BinaryResponse {len(self.content)} bytes {self.content_type or ''}>"


def _media(response: httpx.Response) -> str:
    return (response.headers.get("content-type") or "").split(";")[0].strip().lower()


def is_json_media(media: str) -> bool:
    return media == "application/json" or media.endswith("+json") or (media.startswith("application/") and media.endswith("/json"))


def decode_success(kind: str, response: httpx.Response, content: bytes, request_id: Optional[str]) -> object:
    """The decoded value of a 2xx response for the operation's response kind."""
    if kind == "empty" or (not content and kind in ("json", "jsonOrSse")):
        return None
    if kind == "bytes":
        return BinaryResponse(content, response, request_id)
    if kind == "text":
        return content.decode(response.encoding or "utf-8", errors="replace")
    media = _media(response)
    # json: by the content type the server sent, not by the spec.
    if is_json_media(media) or not media:
        try:
            return json.loads(content.decode(response.encoding or "utf-8"))
        except (ValueError, UnicodeDecodeError) as cause:
            if not media:
                return BinaryResponse(content, response, request_id)
            raise ResponseDecodeError(f"{response.status_code}: the response body is not valid JSON" + (f" (request id {request_id})" if request_id else ""), status=response.status_code, request_id=request_id, response=response) from cause
    if media.startswith("text/"):
        return content.decode(response.encoding or "utf-8", errors="replace")
    return BinaryResponse(content, response, request_id)


def graphql_data(field: str, value: object, response: httpx.Response, request_id: Optional[str]) -> object:
    """A GraphQL answer: data[field], an ApiError carrying the first message when errors is not empty, or a
    ResponseDecodeError when the answer carries neither (DECISIONS 2026-08-25: a field that never arrived fails)."""
    if isinstance(value, str):
        # A GraphQL envelope sent with a text content type is still the envelope.
        try:
            value = json.loads(value)
        except ValueError:
            pass
    body: object = value
    envelope: Mapping[str, object] = cast(Mapping[str, object], value) if isinstance(value, dict) else {}
    suffix = f" (request id {request_id})" if request_id else ""
    errors = envelope.get("errors")
    if isinstance(errors, list) and errors:
        first = cast(List[object], errors)[0]
        message = cast(Mapping[str, object], first).get("message") if isinstance(first, dict) else None
        text = message if isinstance(message, str) else "the GraphQL answer carries errors"
        raise ApiError(text + suffix, status=response.status_code, request_id=request_id, body=body, response=response)
    data = envelope.get("data")
    if not isinstance(data, dict) or field not in data:
        raise ResponseDecodeError(f'the GraphQL answer carried neither data for "{field}" nor an error' + suffix, status=response.status_code, request_id=request_id, body=body, response=response)
    return cast(Mapping[str, object], data)[field]


def check_logical(field: Optional[str], value: object, response: httpx.Response, request_id: Optional[str]) -> object:
    """The value, or a LogicalError when the JSON body sets the operation's success field (``ok``, ``success``) to false."""
    result: object = value
    body: Optional[Mapping[str, object]] = cast(Mapping[str, object], value) if isinstance(value, dict) else None
    if field is None or body is None or body.get(field) is not False:
        return result
    reason = body.get("error")
    code = reason if isinstance(reason, str) else None
    message = f"the answer has {field}: false" + (f" ({code})" if code else "")
    raise LogicalError(message + (f" (request id {request_id})" if request_id else ""), status=response.status_code, code=code, request_id=request_id, body=body, response=response)


def error_body(response: httpx.Response, content: bytes) -> object:
    """An error body: JSON when it parses, else the text."""
    text = content.decode(response.encoding or "utf-8", errors="replace")
    if not text:
        return None
    try:
        return json.loads(text)
    except ValueError:
        return text


def error_for_status(
    constants: KitConstants,
    op: Optional[OperationDescriptor],
    response: httpx.Response,
    content: bytes,
    retryable: bool,
    redactor: Redactor,
    secrets: Iterable[str],
    by_code: Mapping[str, type[ApiError]],
    body_type: object = object,
) -> ApiError:
    """The error a failure status raises: the class by code, else by kind. Its body is decoded as body_type, the kit's
    declared error model, with the lenient decoder of success bodies; raw_body keeps the body as received."""
    status = response.status_code
    body = error_body(response, content)
    paths: DescriptorErrorPaths = op.get("errorPaths", {}) if op is not None else {}
    code = error_code_of(body, paths.get("code"))
    detail = error_message_of(body, paths.get("message"))
    request_id = request_id_of(response.headers, constants.request_id_headers)
    kind = constants.contract.error_by_status.get(status) or ("server" if status >= constants.contract.retry.min_server_status else "api")
    cls = by_code.get(code, ERROR_CLASSES[kind]) if code is not None else ERROR_CLASSES[kind]
    doc_url = constants.error_doc_url.replace("{code}", code) if constants.error_doc_url and code else None
    message = scrub(status_message(status, code, detail, request_id, doc_url), secrets)
    raw = redactor.body(body)
    return cls(message, status=status, code=code, request_id=request_id, retryable=retryable, body=construct_type(raw, body_type), headers=redactor.headers(dict(response.headers.items())), doc_url=doc_url, response=response, raw_body=raw)
