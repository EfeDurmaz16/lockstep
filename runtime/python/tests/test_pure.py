"""The pure parts of the runtime: no socket."""

from __future__ import annotations

import copy
import pickle
import random
from typing import Optional

import httpx
import pytest

from lockstep_runtime import CONSTANTS, ApiError, BadRequestError, BaseModel, RateLimitError, UnprocessableEntityError, Upload, construct_type
from lockstep_runtime._auth import ApiKeyAuth, BasicAuth, BearerAuth, apply_credentials, fallback_credential, has_explicit_auth, required_scheme_names
from lockstep_runtime._descriptor import AuthScheme
from lockstep_runtime._errors import error_from_status, status_message
from lockstep_runtime._multipart import encode_multipart, form_pairs
from lockstep_runtime._paging import continuation_query, has_more_next, loose_cursor, loose_rows, page_key
from lockstep_runtime._redact import redact_body, redact_headers, redact_url, sensitive_names
from lockstep_runtime._request import path_param
from lockstep_runtime._retry import retry_after_ms, retry_budget, retry_delay, should_retry
from lockstep_runtime._sse import parse_sse
from lockstep_runtime._webhooks import WebhookVerificationError, sign_webhook, verify_webhook

POLICY = CONSTANTS.contract.retry


def test_redaction_covers_headers_query_path_and_body() -> None:
    assert redact_headers({"Authorization": "Bearer x", "X-Api-Key": "k", "accept": "a"}) == {"Authorization": "[REDACTED]", "X-Api-Key": "[REDACTED]", "accept": "a"}
    assert redact_url("http://h/v1/tokens/abc?api_key=1&q=2", "/v1/tokens/{token}") == "http://h/v1/tokens/%5BREDACTED%5D?api_key=%5BREDACTED%5D&q=2"
    looped: dict[str, object] = {"password": "p", "nested": [{"client_secret": "s", "name": "n"}], "file": Upload(b"x", "f.bin")}
    looped["self"] = looped
    assert redact_body(looped) == {"password": "[REDACTED]", "nested": [{"client_secret": "[REDACTED]", "name": "n"}], "file": {"data": "[BINARY]", "filename": "f.bin", "content_type": "application/octet-stream"}, "self": "[CIRCULAR]"}


def test_sensitive_names_come_from_the_declared_schemes() -> None:
    headers, query = sensitive_names({"key": AuthScheme(kind="apiKey", location="header", name="X-Harbor-Key"), "q": AuthScheme(kind="apiKey", location="query", name="Token")})
    assert "x-harbor-key" in headers and "authorization" in headers
    assert query == frozenset({"token"})


def test_retry_after_forms_and_backoff_bounds() -> None:
    assert retry_after_ms({"retry-after-ms": "250"}, POLICY) == 250.0
    assert retry_after_ms({"Retry-After": "2"}, POLICY) == 2000.0
    assert retry_after_ms({"retry-after": "Wed, 21 Oct 2015 07:28:00 GMT"}, POLICY) == 0.0
    assert retry_after_ms({"retry-after": "soon"}, POLICY) is None
    assert retry_delay(0, {"retry-after": "500"}, POLICY) == 60.0
    random.seed(7)
    for attempt in range(6):
        delay = retry_delay(attempt, {}, POLICY)
        ceiling = min(1.0 * 2**attempt, 8.0)
        assert ceiling * (1 - POLICY.jitter) <= delay <= ceiling


def test_should_retry_reads_the_hint_first() -> None:
    def response(status: int, hint: Optional[str] = None) -> httpx.Response:
        return httpx.Response(status, headers={"x-should-retry": hint} if hint else {})

    assert should_retry(response(503), POLICY) and should_retry(response(409), POLICY)
    assert not should_retry(response(400), POLICY)
    assert should_retry(response(400, "true"), POLICY)
    assert not should_retry(response(503, "false"), POLICY)


def test_retry_budget_caps_unsafe_requests_without_a_key() -> None:
    contract = CONSTANTS.contract
    args = (contract.safe_methods, contract.idempotency_header, POLICY)
    assert retry_budget("GET", True, None, None, {}, *args) == (False, 2)
    assert retry_budget("POST", False, 5, None, {}, *args) == (True, 0)
    assert retry_budget("POST", False, None, None, {"idempotency-key": "k"}, *args) == (True, 2)
    with pytest.raises(TypeError):
        retry_budget("GET", True, -1, None, {}, *args)


def test_errors_by_status_message_and_copy() -> None:
    assert type(error_from_status(400, {"error": {"param": "name"}})) is BadRequestError
    assert type(error_from_status(422, {})) is UnprocessableEntityError
    assert type(error_from_status(418, {})) is ApiError
    limited = error_from_status(429, {}, headers={"retry-after": "3"})
    assert isinstance(limited, RateLimitError) and limited.retry_after == 3.0
    assert status_message(500, None, "r1") == "Error code: 500 Internal Server Error (request id r1)"
    error = error_from_status(400, {"error": {"message": "bad", "param": "name", "token": "secret"}}, "req")
    restored = pickle.loads(pickle.dumps(error))
    assert isinstance(restored, BadRequestError) and restored.param == "name" and restored.body == error.body
    assert copy.copy(error).message == "Error code: 400 - bad (request id req)"
    assert error.body == {"error": {"message": "bad", "param": "name", "token": "[REDACTED]"}}


def test_path_params_refuse_dot_segments() -> None:
    assert path_param("a b/c", "id") == "a%20b%2Fc"
    for bad in ("", ".", ".."):
        with pytest.raises(ValueError):
            path_param(bad, "id")


def test_paging_rules() -> None:
    assert loose_cursor({"data": [], "meta": {"pagination": {"next": "c2"}}}) == "c2"
    assert loose_cursor({"next_cursor": "c1"}) == "c1"
    assert loose_rows({"boats": [1, 2], "meta": {}}) == [1, 2]
    with pytest.raises(RuntimeError):
        loose_rows({"a": [1], "b": [2]}, strict=True)
    assert has_more_next({"has_more": True}, [{"id": "x"}]) == "x"
    assert has_more_next({"has_more": False}, [{"id": "x"}]) is None
    assert continuation_query("/v1/boats?page=2&tag=a&tag=b", "http://h/v1", "/boats", {}) == {"page": "2", "tag": ["a", "b"]}
    assert continuation_query("http://other/v1/boats?page=2", "http://h/v1", "/boats", {}) is None
    assert page_key([{"b": 1, "a": 2}]) == page_key([{"a": 2, "b": 1}])


def test_sse_parse() -> None:
    assert parse_sse('data: {"a": 1}\n\nevent: x\ndata: line1\ndata: line2\n\ndata: [DONE]\n\ndata: tail') == [{"a": 1}, "line1\nline2", "tail"]


def test_body_encodings() -> None:
    assert form_pairs({"a": [1, 2], "b": {"c": True}, "d": None}) == [("a", "1"), ("a", "2"), ("b[c]", "True")]
    data, boundary = encode_multipart({"name": "x", "blob": b"\x00\x01"})
    assert data.endswith(f"--{boundary}--\r\n".encode())
    with pytest.raises(ValueError):
        encode_multipart({"bad\r\nname": "x"})


def test_credentials_are_placed_by_scheme() -> None:
    bearer = AuthScheme(kind="bearer")
    basic = AuthScheme(kind="basic")
    header = AuthScheme(kind="apiKey", location="header", name="X-Key")
    query = AuthScheme(kind="apiKey", location="query", name="key")
    cookie = AuthScheme(kind="apiKey", location="cookie", name="sid")
    url, headers = apply_credentials("http://h/x?a=1", {}, [(bearer, BearerAuth("t")), (header, ApiKeyAuth("k")), (query, ApiKeyAuth("q")), (cookie, ApiKeyAuth("c"))])
    assert url == "http://h/x?a=1&key=q"
    assert headers == {"authorization": "Bearer t", "x-key": "k", "cookie": "sid=c"}
    assert apply_credentials("http://h", {}, [(basic, BasicAuth("u", "p"))])[1] == {"authorization": "Basic dTpw"}
    assert has_explicit_auth("http://h?key=1", {}, query)
    assert fallback_credential("u:p", basic) == BasicAuth("u", "p")
    assert fallback_credential("", bearer) is None
    assert required_scheme_names({"schemes": [{"name": "a"}, {"other": 1}]}) == ["a", ""]


def test_webhook_verification() -> None:
    secret = "whsec_" + "c2VjcmV0LWtleS1mb3ItdGVzdHM="
    payload = '{"type": "boat.created"}'
    signature = sign_webhook(payload=payload, webhook_id="msg_1", timestamp=1000, secret=secret)
    headers = {"Webhook-Id": "msg_1", "Webhook-Timestamp": "1000", "Webhook-Signature": "v1,bm9wZQ== " + signature}
    assert verify_webhook(payload=payload, headers=headers, secret=secret, now=1100) == {"type": "boat.created"}
    with pytest.raises(WebhookVerificationError):
        verify_webhook(payload=payload, headers=headers, secret=secret, now=2000)
    with pytest.raises(WebhookVerificationError):
        verify_webhook(payload=payload + " ", headers=headers, secret=secret, now=1100)


class Dock(BaseModel):
    name: str


class Boat(BaseModel):
    id: str
    dock: Optional[Dock] = None
    crew: list[Dock] = []  # noqa: RUF012 (pydantic copies field defaults)


def test_models_are_lenient_and_convert_back() -> None:
    boat = construct_type({"id": "b1", "dock": {"name": "east"}, "crew": [{"name": "a"}], "extra": 1}, Boat)
    assert isinstance(boat, Boat) and isinstance(boat.dock, Dock) and isinstance(boat.crew[0], Dock)
    assert boat.to_dict() == {"id": "b1", "dock": {"name": "east"}, "crew": [{"name": "a"}], "extra": 1}
    assert construct_type({"id": 5}, Boat).to_dict() == {"id": 5}  # type: ignore[union-attr]
    assert construct_type("not a dict", Boat) == "not a dict"
    assert Boat.model_validate({"id": "b2", "unknown": True})["unknown"] is True
    assert len(repr(Boat.model_validate({"id": "x" * 5000}))) <= 1024
