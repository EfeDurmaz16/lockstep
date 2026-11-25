"""The transport against a real loopback server, in both the sync and the async form."""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from lockstep_runtime import ApiConnectionError, AsyncStream, AuthProviderError, NotFoundError, ResponseDecodeError, Stream
from lockstep_runtime._testing import Reply, ScriptedServer

from .helpers import ANY_AUTH, async_client, sync_client


def test_sync_get_sends_auth_and_user_agent_and_returns_json() -> None:
    with ScriptedServer([Reply(body={"id": "boat_1"}, headers={"x-request-id": "req_1"})]) as server:
        with sync_client(server.base_url) as client:
            data = client._request("GET", "/boats/boat_1", auth_requirements=ANY_AUTH)
            assert data == {"id": "boat_1"}
            assert client.last_response is not None and client.last_response["request_id"] == "req_1"
            assert client.last_request is not None
            recorded = client.last_request["headers"]
            assert isinstance(recorded, dict) and recorded.get("authorization") == "[REDACTED]"
    sent = server.requests[0]
    assert sent.method == "GET" and sent.path == "/boats/boat_1"
    assert sent.headers["authorization"] == "Bearer sk_test"
    assert sent.headers["user-agent"] == "Harbor/Python 0.1.0"


def test_async_get_sends_auth_and_returns_json() -> None:
    async def run() -> Any:
        async with async_client(server.base_url) as client:
            return await client._arequest("GET", "/boats", query={"limit": 2, "open": True}, auth_requirements=ANY_AUTH)

    with ScriptedServer([Reply(body=[{"id": "a"}])]) as server:
        assert asyncio.run(run()) == [{"id": "a"}]
    assert server.requests[0].path == "/boats?limit=2&open=true"
    assert server.requests[0].headers["authorization"] == "Bearer sk_test"


def test_sync_safe_request_retries_then_succeeds() -> None:
    with ScriptedServer([Reply(status=503, body={"error": "busy"}), Reply(status=200, body={"ok": True})]) as server:
        with sync_client(server.base_url) as client:
            assert client._request("GET", "/boats", retry=True) == {"ok": True}
    assert len(server.requests) == 2


def test_async_safe_request_retries_then_succeeds() -> None:
    async def run() -> Any:
        async with async_client(server.base_url) as client:
            return await client._arequest("GET", "/boats", retry=True)

    with ScriptedServer([Reply(status=429, body={}, headers={"retry-after": "0"}), Reply(body={"ok": True})]) as server:
        assert asyncio.run(run()) == {"ok": True}
    assert len(server.requests) == 2


def test_unsafe_request_without_key_is_sent_once() -> None:
    with ScriptedServer([Reply(status=503, body={"error": {"message": "down"}}), Reply(body={})]) as server:
        with sync_client(server.base_url) as client:
            with pytest.raises(Exception) as caught:
                client._request("POST", "/boats", body={"name": "x"})
    assert len(server.requests) == 1
    assert "down" in str(caught.value)
    assert "idempotency-key" not in server.requests[0].headers


def test_unsafe_request_with_caller_key_retries_with_the_same_key() -> None:
    async def run() -> Any:
        async with async_client(server.base_url) as client:
            return await client._arequest("POST", "/boats", body={"name": "x"}, idempotency_key="key_1")

    with ScriptedServer([Reply(status=500, body={}), Reply(status=201, body={"id": "b"})]) as server:
        assert asyncio.run(run()) == {"id": "b"}
    assert [request.headers.get("idempotency-key") for request in server.requests] == ["key_1", "key_1"]
    assert json.loads(server.requests[0].body) == {"name": "x"}


def test_status_maps_to_error_class_with_request_id() -> None:
    with ScriptedServer([Reply(status=404, body={"error": {"message": "No such boat", "code": "missing"}}, headers={"x-request-id": "req_9"})]) as server:
        with sync_client(server.base_url) as client:
            with pytest.raises(NotFoundError) as caught:
                client._request("GET", "/boats/nope")
    error = caught.value
    assert error.status == 404 and error.code == "missing" and error.request_id == "req_9"
    assert str(error) == "Error code: 404 - No such boat (request id req_9)"


def test_missing_credential_fails_before_sending(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("HARBOR_API_KEY", raising=False)
    with ScriptedServer([Reply(body={})]) as server:
        with sync_client(server.base_url, token=None) as client:
            with pytest.raises(AuthProviderError) as caught:
                client._request("GET", "/boats", auth_requirements=ANY_AUTH)
    assert "HARBOR_API_KEY" in str(caught.value)
    assert server.requests == []


def test_token_comes_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HARBOR_API_KEY", "sk_env")
    with ScriptedServer([Reply(body={})]) as server:
        with sync_client(server.base_url, token=None) as client:
            client._request("GET", "/boats", auth_requirements=ANY_AUTH)
    assert server.requests[0].headers["authorization"] == "Bearer sk_env"


def test_cross_origin_redirect_is_refused_in_both_forms() -> None:
    with ScriptedServer([Reply(status=302, headers={"location": "http://localhost:1/steal"}), Reply(status=302, headers={"location": "http://localhost:1/steal"})]) as server:
        with sync_client(server.base_url) as client:
            with pytest.raises(ApiConnectionError):
                client._request("GET", "/boats", auth_requirements=ANY_AUTH)

        async def run() -> None:
            async with async_client(server.base_url) as client:
                await client._arequest("GET", "/boats", auth_requirements=ANY_AUTH)

        with pytest.raises(ApiConnectionError):
            asyncio.run(run())
    assert len(server.requests) == 2


def test_same_origin_redirect_is_followed() -> None:
    with ScriptedServer([Reply(status=307, headers={"location": "/boats/2"}), Reply(body={"id": 2})]) as server:
        with sync_client(server.base_url) as client:
            assert client._request("GET", "/boats/1", auth_requirements=ANY_AUTH) == {"id": 2}
    assert [request.path for request in server.requests] == ["/boats/1", "/boats/2"]
    assert server.requests[1].headers["authorization"] == "Bearer sk_test"


SSE_BODY = 'id: 1\ndata: {"n": 1}\n\nid: 2\ndata: {"n": 2}\n\ndata: [DONE]\n\n'


def test_sync_stream_yields_events_and_records_the_last_id() -> None:
    with ScriptedServer([Reply(body=SSE_BODY, headers={"content-type": "text/event-stream"})]) as server:
        with sync_client(server.base_url) as client:
            with Stream(lambda: client._open_sse("GET", "/events"), client._set_last_event_id) as stream:
                events = list(stream)
            assert events == [{"n": 1}, {"n": 2}]
            assert client.last_event_id == "2"
    assert server.requests[0].headers["accept"] == "text/event-stream"


def test_async_stream_yields_events() -> None:
    async def run() -> list[object]:
        async with async_client(server.base_url) as client:
            async with AsyncStream(lambda: client._open_sse("GET", "/events"), client._set_last_event_id) as stream:
                return [event async for event in stream]

    with ScriptedServer([Reply(body=SSE_BODY, headers={"content-type": "text/event-stream"})]) as server:
        assert asyncio.run(run()) == [{"n": 1}, {"n": 2}]


def test_stream_with_the_wrong_content_type_is_a_decode_error() -> None:
    with ScriptedServer([Reply(body={"not": "a stream"})]) as server:
        with sync_client(server.base_url) as client:
            with pytest.raises(ResponseDecodeError):
                client._open_sse("GET", "/events")


def test_multipart_body_reaches_the_server() -> None:
    from lockstep_runtime import Upload

    with ScriptedServer([Reply(body={})]) as server:
        with sync_client(server.base_url) as client:
            client._request("POST", "/files", body={"purpose": "docs", "file": Upload(b"hello", "a.txt", "text/plain")}, multipart=True)
    sent = server.requests[0]
    assert sent.headers["content-type"].startswith("multipart/form-data; boundary=")
    assert b'name="file"; filename="a.txt"' in sent.body and b"hello" in sent.body
