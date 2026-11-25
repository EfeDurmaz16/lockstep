"""Raw access to a call: the decoded data with its httpx response and request id."""

from __future__ import annotations

from contextvars import ContextVar
from typing import Any, Generic, Optional, TypeVar

import httpx

from ._constants import CONSTANTS
from ._request import request_id_of

_ResponseT = TypeVar("_ResponseT")


class ApiResponse(tuple[_ResponseT, httpx.Response, Optional[str]], Generic[_ResponseT]):
    """Call-scoped result: the decoded data, the httpx response, and the request id.

    Returned by `client.with_raw_response`. The default methods return data directly.
    """

    __slots__ = ()

    def __new__(cls, data: _ResponseT, response: httpx.Response, request_id: Optional[str] = None) -> ApiResponse[_ResponseT]:
        return super().__new__(cls, (data, response, request_id))

    @property
    def data(self) -> _ResponseT:
        return self[0]

    @property
    def response(self) -> httpx.Response:
        return self[1]

    @property
    def request_id(self) -> Optional[str]:
        return self[2]


CAPTURED_RESPONSE: ContextVar[Optional[ApiResponse[Any]]] = ContextVar(CONSTANTS.slug + "_captured_response", default=None)


def response_result(response: httpx.Response, data: _ResponseT) -> ApiResponse[_ResponseT]:
    result = ApiResponse(data, response, request_id_of(response.headers, CONSTANTS.request_id_headers))
    CAPTURED_RESPONSE.set(result)
    return result


def captured_with_data(data: _ResponseT) -> ApiResponse[_ResponseT]:
    captured = CAPTURED_RESPONSE.get()
    if captured is None:
        raise RuntimeError("no response was captured for this call")
    return ApiResponse(data, captured.response, captured.request_id)
