"""One call (design 5.1 to 5.6) against a real loopback server, with the sync and the async client."""

from __future__ import annotations

import base64
import json
import logging
import warnings
from typing import Any, Dict, List

import pytest

from lockstep_runtime import (
    JSON_NULL,
    NOT_GIVEN,
    ApiConnectionError,
    ApiError,
    ApiTimeoutError,
    BaseModel,
    BinaryResponse,
    CallInput,
    ConflictError,
    InternalServerError,
    LogicalError,
    MissingCredentialError,
    NotFoundError,
    RedirectRefusedError,
    ResponseDecodeError,
    Upload,
    ValidationError,
    make_options,
    optional_body,
)
from lockstep_runtime._testing import Reply, ScriptedServer

from .conftest import Both
from .helpers import constants, op

FAST = {"retry-after-ms": "0"}


class Widget(BaseModel):
    id: str
    status: str = "active"


def test_json_call_sends_auth_user_agent_platform_headers_and_returns_a_model_with_its_request_id(both: Both) -> None:
    async def scenario() -> None:
        with ScriptedServer([Reply(body={"id": "w_1", "extra": 1}, headers={"x-request-id": "req_1"})]) as server:
            client = both.client(server.base_url)
            widget = await both.wait(client.call(op(path="/v1/widgets/{id}", fields=[{"wire": "id", "in": "path"}]), input=CallInput(path={"id": "w 1"}), cast_to=Widget))
            await both.close(client)
        assert isinstance(widget, Widget) and widget.id == "w_1" and widget.to_dict()["extra"] == 1
        assert widget._request_id == "req_1"  # pyright: ignore[reportPrivateUsage]
        sent = server.requests[0]
        assert sent.path == "/v1/widgets/w%201"
        assert sent.headers["authorization"] == "Bearer sk_test"
        assert sent.headers["user-agent"].startswith("harbor-python/")
        assert sent.headers["x-harbor-client-lang"] == "python"
        assert "x-retry-count" not in sent.headers

    both.run(scenario)


def test_a_safe_call_retries_with_the_attempt_header_and_an_unkeyed_post_is_sent_once(both: Both) -> None:
    async def scenario() -> None:
        with ScriptedServer([Reply(status=503, headers=FAST), Reply(status=503, headers=FAST), Reply(body={"ok": True})]) as server:
            client = both.client(server.base_url)
            assert await both.wait(client.call(op())) == {"ok": True}
            assert [request.headers.get("x-retry-count") for request in server.requests] == [None, "1", "2"]
            server.push(Reply(status=503, headers=FAST), Reply(body={}))
            with pytest.raises(InternalServerError) as caught:
                await both.wait(client.call(op("post", body={"encoding": "json", "contentType": "application/json"}), input=CallInput(body={"a": 1})))
            assert caught.value.retryable is True and caught.value.status == 503
            assert len(server.requests) == 4
            await both.close(client)

    both.run(scenario)


def test_the_body_option_sends_the_whole_body_as_given_and_keeps_an_omitted_body_distinct(both: Both) -> None:
    post = op("post", body={"encoding": "json", "contentType": "application/json"})

    async def scenario() -> None:
        with ScriptedServer([Reply(body={}) for _ in range(6)]) as server:
            client = both.client(server.base_url)
            await both.wait(client.call(post))
            await both.wait(client.call(post, options=make_options(body={})))
            await both.wait(client.call(post, options=make_options(body=JSON_NULL)))
            await both.wait(client.call(post, input=CallInput(body={"note": "a"})))
            # The option replaces the body fields: it is the whole body.
            await both.wait(client.call(post, input=CallInput(body={"note": "a"}), options=make_options(body=JSON_NULL)))
            # Optional fields that are all NOT_GIVEN are no body at all.
            await both.wait(client.call(post, input=CallInput(body=optional_body({"note": NOT_GIVEN}))))
            await both.close(client)
        sent = [(request.body, request.headers.get("content-type")) for request in server.requests]
        assert sent == [(b"", None), (b"{}", "application/json"), (b"null", "application/json"), (b'{"note":"a"}', "application/json"), (b"null", "application/json"), (b"", None)], sent
        with pytest.raises(TypeError):
            make_options(body=None)  # type: ignore[arg-type]

    both.run(scenario)


def test_the_request_escape_hatch_sends_json_null_as_the_body_or_the_body_option(both: Both) -> None:
    async def scenario() -> None:
        with ScriptedServer([Reply(body={}) for _ in range(4)]) as server:
            client = both.client(server.base_url)
            await both.wait(client.request("POST", "/v1/notes", body=JSON_NULL))
            await both.wait(client.request("POST", "/v1/notes", options=make_options(body=JSON_NULL)))
            await both.wait(client.request("POST", "/v1/notes", body={"note": "a"}))
            await both.wait(client.request("POST", "/v1/notes"))
            await both.close(client)
        sent = [(request.body, request.headers.get("content-type")) for request in server.requests]
        assert sent == [(b"null", "application/json"), (b"null", "application/json"), (b'{"note":"a"}', "application/json"), (b"", None)], sent

    both.run(scenario)


def test_a_caller_key_or_a_minted_key_makes_a_post_retryable_with_the_same_key(both: Both) -> None:
    declared = {"idempotency": {"header": "Idempotency-Key", "mint": True}, "body": {"encoding": "json", "contentType": "application/json"}}

    async def scenario() -> None:
        with ScriptedServer([Reply(status=500, headers=FAST), Reply(body={}), Reply(status=429, headers=FAST), Reply(body={})]) as server:
            client = both.client(server.base_url)
            await both.wait(client.call(op("post"), input=CallInput(body={}), options=make_options(idempotency_key="ik_1")))
            await both.wait(client.call(op("post", **declared), input=CallInput(body={})))
            await both.close(client)
        keys = [request.headers.get("idempotency-key") for request in server.requests]
        assert keys[:2] == ["ik_1", "ik_1"]
        assert keys[2] == keys[3] and keys[2] is not None and keys[2].startswith("harbor-retry-")

    both.run(scenario)


def test_should_retry_header_budget_and_per_request_max_retries(both: Both) -> None:
    async def scenario() -> None:
        with ScriptedServer([Reply(status=503, headers={"x-should-retry": "false"}), Reply(status=400, headers={"x-should-retry": "true", **FAST}), Reply(body={"ok": 1})]) as server:
            client = both.client(server.base_url)
            with pytest.raises(InternalServerError) as caught:
                await both.wait(client.call(op()))
            assert caught.value.retryable is False
            assert await both.wait(client.call(op())) == {"ok": 1}
            server.push(*[Reply(status=503, headers=FAST)] * 40)
            with pytest.raises(InternalServerError):
                await both.wait(client.call(op(), options=make_options(max_retries=30)))
            # 20 retries per 10 s across the client: 3 already spent above (1), so 19 more here, then the budget is gone.
            assert len(server.requests) == 3 + 1 + 19
            await both.close(client)

    both.run(scenario)


def test_timeout_and_connection_errors_by_kind(both: Both) -> None:
    async def scenario() -> None:
        with ScriptedServer([Reply(body={}, delay_s=0.5), Reply(body={"ok": 1})]) as server:
            client = both.client(server.base_url, timeout=0.2, max_retries=0)
            with pytest.raises(ApiTimeoutError):
                await both.wait(client.call(op()))
            await both.close(client)
            gone = server.base_url
        client = both.client(gone, max_retries=0)
        with pytest.raises(ApiConnectionError) as caught:
            await both.wait(client.call(op()))
        assert "sk_test" not in str(caught.value)
        await both.close(client)

    both.run(scenario)


def test_a_declared_success_field_set_to_false_raises_a_logical_error(both: Both) -> None:
    async def scenario() -> None:
        replies = [Reply(body={"ok": True}), Reply(body={"ok": False, "error": "channel_not_found"}, headers={"x-request-id": "req_l"}), Reply(body={"ok": False})]
        with ScriptedServer(replies) as server:
            client = both.client(server.base_url, max_retries=0)
            send = op("post", "/v1/chat.post", logicalError="ok")
            assert await both.wait(client.call(send)) == {"ok": True}
            with pytest.raises(LogicalError) as caught:
                await both.wait(client.call(send))
            assert caught.value.code == "channel_not_found" and caught.value.status == 200 and caught.value.request_id == "req_l"
            assert caught.value.body == {"ok": False, "error": "channel_not_found"}
            # Without the descriptor field the same body is a value.
            assert await both.wait(client.call(op("post", "/v1/plain"))) == {"ok": False}
            await both.close(client)

    both.run(scenario)


class Counted(BaseModel):
    id: str
    count: int
    ratio: float = 0.0


def test_strict_responses_refuse_a_type_mismatch_instead_of_coercing_it(both: Both) -> None:
    """strict_responses=True must not coerce "3" into 3 (pydantic lax mode); a lenient client keeps the value as sent."""

    async def scenario() -> None:
        with ScriptedServer([Reply(body={"id": "w_1", "count": "3"}), Reply(body={"id": 7, "count": 3}), Reply(body={"id": "w_1", "count": 3, "ratio": 2}), Reply(body={"id": "w_1", "count": "3"})]) as server:
            strict = both.client(server.base_url, strict_responses=True)
            with pytest.raises(ValidationError):
                await both.wait(strict.call(op(), cast_to=Counted))
            with pytest.raises(ValidationError):
                await both.wait(strict.call(op(), cast_to=Counted))
            fine = await both.wait(strict.call(op(), cast_to=Counted))
            assert isinstance(fine, Counted) and fine.count == 3 and fine.ratio == 2
            await both.close(strict)
            lenient = both.client(server.base_url)
            kept = await both.wait(lenient.call(op(), cast_to=Counted))
            assert kept.count == "3"
            await both.close(lenient)

    both.run(scenario)


def test_path_values_and_uploads_are_refused_before_anything_is_sent(both: Both) -> None:
    files = op("post", body={"encoding": "multipart", "contentType": "multipart/form-data", "files": ["file"]})

    async def scenario() -> None:
        with ScriptedServer([Reply(body={"id": "f"})]) as server:
            client = both.client(server.base_url)
            for value in ("", ".", "..", "%2e%2E"):
                with pytest.raises(ValidationError):
                    await both.wait(client.call(op(path="/v1/files/{name}"), input=CallInput(path={"name": value})))
            with pytest.raises(ValidationError):
                await both.wait(client.call(files, input=CallInput(body={"file": {"name": "a.txt"}})))
            assert server.requests == []
            await both.wait(client.call(files, input=CallInput(body={"file": Upload(b"hello", "a.txt", "text/plain"), "purpose": "x"})))
            await both.close(client)
        body = server.requests[0].body
        assert b'name="file"; filename="a.txt"' in body and b"Content-Type: text/plain" in body and b"hello" in body
        assert body.index(b'name="file"') < body.index(b'name="purpose"')

    both.run(scenario)


def test_decode_by_content_type_and_errors_by_status_and_declared_paths(both: Both) -> None:
    async def scenario() -> None:
        replies = [
            Reply(body=b"\x89PNG", headers={"content-type": "application/octet-stream"}),
            Reply(body="plain", headers={"content-type": "text/plain"}),
            Reply(body="{broken", headers={"content-type": "application/json"}),
            Reply(status=404, body={"error": {"code": "missing", "message": "No such widget"}}, headers={"x-github-request-id": "GH:1"}),
            Reply(status=409, body={"error_code": "stale", "error_message": "Changed since you read it", "token": "secret"}),
        ]
        with ScriptedServer(replies) as server:
            client = both.client(server.base_url, api_key="sk_live_secret_value")
            binary = await both.wait(client.call(op()))
            assert isinstance(binary, BinaryResponse) and binary.content == b"\x89PNG"
            assert await both.wait(client.call(op())) == "plain"
            with pytest.raises(ResponseDecodeError):
                await both.wait(client.call(op()))
            with pytest.raises(NotFoundError) as missing:
                await both.wait(client.call(op()))
            assert missing.value.code == "missing" and missing.value.request_id == "GH:1" and "No such widget" in str(missing.value)
            declared = op(errorPaths={"code": ["error_code"], "message": ["error_message"]}, retry="never")
            with pytest.raises(ConflictError) as conflict:
                await both.wait(client.call(declared))
            assert conflict.value.code == "stale" and "Changed since you read it" in str(conflict.value)
            assert conflict.value.body == {"error_code": "stale", "error_message": "Changed since you read it", "token": "[REDACTED]"}
            await both.close(client)

    both.run(scenario)


def test_redirects_same_origin_followed_cross_origin_refused_or_followed_without_credentials(both: Both) -> None:
    async def scenario() -> None:
        with ScriptedServer() as other, ScriptedServer() as server:
            server.push(Reply(status=302, headers={"location": "/v1/latest"}), Reply(body={"id": "latest"}))
            client = both.client(server.base_url)
            assert await both.wait(client.call(op())) == {"id": "latest"}
            assert server.requests[1].path == "/v1/latest" and server.requests[1].headers["authorization"] == "Bearer sk_test"
            server.push(Reply(status=307, headers={"location": other.base_url + "/steal"}))
            with pytest.raises(RedirectRefusedError):
                await both.wait(client.call(op()))
            assert other.requests == []
            server.push(Reply(status=302, headers={"location": other.base_url + "/blob"}))
            other.push(Reply(body=b"bytes", headers={"content-type": "application/octet-stream"}))
            download = await both.wait(client.call(op(response={"kind": "bytes"})))
            assert isinstance(download, BinaryResponse) and download.content == b"bytes"
            assert "authorization" not in other.requests[0].headers
            await both.close(client)

    both.run(scenario)


def test_a_missing_credential_fails_at_construction_or_before_sending() -> None:
    required = constants(authRequired=True)
    with pytest.raises(MissingCredentialError, match="HARBOR_API_KEY"):
        from .helpers import sync_client

        sync_client("http://127.0.0.1:9", required, api_key=None)
    from .helpers import sync_client as make

    with ScriptedServer() as server:
        client = make(server.base_url, constants(), api_key=None)
        with pytest.raises(MissingCredentialError):
            client.call(op(auth=[["bearer"]]))
        client.call(op(auth="none")) if server.push(Reply(body={})) is None else None
        client.close()
    assert len(server.requests) == 1 and "authorization" not in server.requests[0].headers


def test_options_default_headers_query_api_version_and_with_options(both: Both) -> None:
    versioned = constants(apiVersion={"header": "X-Api-Version", "value": "2024-01-01"})

    async def scenario() -> None:
        with ScriptedServer([Reply(body={})] * 3) as server:
            client = both.client(server.base_url, kit=versioned, default_headers={"x-team": "core"}, default_query={"region": "eu"})
            derived = client.with_options(api_version="2025-01-01", default_headers={"x-extra": "1"})
            await both.wait(derived.call(op(), options=make_options(extra_headers={"x-team": None}, extra_query={"trace": "on"})))
            await both.wait(client.call(op()))
            await both.close(client)
        first, second = server.requests[0], server.requests[1]
        assert first.headers["x-api-version"] == "2025-01-01" and "x-team" not in first.headers and first.headers["x-extra"] == "1"
        assert "region=eu" in first.path and "trace=on" in first.path
        assert second.headers["x-api-version"] == "2024-01-01" and second.headers["x-team"] == "core" and "x-extra" not in second.headers

    both.run(scenario)


def test_hooks_logger_tracer_and_deprecation_warnings(both: Both, caplog: pytest.LogCaptureFixture) -> None:
    seen: List[str] = []
    spans: List[Dict[str, Any]] = []

    class Span:
        def __init__(self, name: str) -> None:
            self.record: Dict[str, Any] = {"name": name}
            spans.append(self.record)

        def set_attribute(self, key: str, value: object) -> None:
            self.record[key] = value

        def __enter__(self) -> Span:
            return self

        def __exit__(self, *exc: object) -> None:
            return None

    class Tracer:
        def start_as_current_span(self, name: str) -> Span:
            return Span(name)

    hooks = {
        "before_request": lambda ctx, request: seen.append(f"before {ctx.attempt}"),
        "after_response": lambda ctx, response: seen.append(f"after {response.status_code}"),
        "on_retry": lambda ctx, info: seen.append(f"retry {info['attempt']}"),
        "on_error": lambda ctx, error: seen.append("error"),
    }

    async def scenario() -> None:
        with ScriptedServer([Reply(status=503, headers=FAST), Reply(body={}, headers={"sunset": "Sat, 01 Jan 2033 00:00:00 GMT"}), Reply(body={}, headers={"sunset": "x"}), Reply(body={})]) as server:
            client = both.client(server.base_url, hooks=hooks, tracer=Tracer(), log_level="debug")
            with caplog.at_level(logging.DEBUG, logger="harbor"):
                await both.wait(client.call(op()))
                await both.wait(client.call(op()))
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                await both.wait(client.call(op(deprecated="use widgets.v2")))
                await both.wait(client.call(op(deprecated="use widgets.v2"))) if server.push(Reply(body={})) is None else None
            await both.close(client)
        assert seen[:4] == ["before 0", "after 503", "retry 1", "before 1"]
        assert [str(item.message) for item in caught] == ["items.call is deprecated: use widgets.v2"]
        warned = [record.getMessage() for record in caplog.records if record.levelno == logging.WARNING]
        assert len(warned) == 1 and "2033" in warned[0]
        assert any(record.levelno == logging.DEBUG and "sk_test" not in record.getMessage() for record in caplog.records)
        assert spans[0]["name"] == "items.call" and spans[0]["http.response.status_code"] == 200

    both.run(scenario)


def test_raw_and_streamed_responses_and_the_request_escape_hatch(both: Both) -> None:
    async def scenario() -> None:
        with ScriptedServer([Reply(status=503, headers=FAST), Reply(body={"id": "a"}, headers={"x-request-id": "r1"}), Reply(body=b"chunked bytes", headers={"content-type": "application/octet-stream"}), Reply(body={"echo": True})]) as server:
            client = both.client(server.base_url)
            raw = await both.wait(client.with_raw_response.call(op()))
            assert raw.status_code == 200 and raw.request_id == "r1" and raw.parse() == {"id": "a"}
            if both.mode == "async":
                async with client.with_streaming_response.call(op(response={"kind": "bytes"})) as streamed:
                    assert await streamed.read() == b"chunked bytes"
            else:
                with client.with_streaming_response.call(op(response={"kind": "bytes"})) as streamed:
                    assert streamed.read() == b"chunked bytes"
            assert await both.wait(client.request("POST", "/v1/echo", body={"x": 1}, query={"q": "1"})) == {"echo": True}
            await both.close(client)
        assert len(server.requests) == 4
        assert server.requests[3].method == "POST" and server.requests[3].path == "/v1/echo?q=1" and json.loads(server.requests[3].body) == {"x": 1}

    both.run(scenario)


def test_a_graphql_operation_sends_its_document_and_answers_data_field_or_raises_on_errors(both: Both) -> None:
    query = op(method="post", path="/graphql", body={"encoding": "json", "contentType": "application/json"}, graphql={"document": "query issue($id: String!) { issue(id: $id) { id } }", "field": "issue"})

    async def scenario() -> None:
        with ScriptedServer([Reply(body={"data": {"issue": {"id": "i_1"}}}), Reply(body={"data": None, "errors": [{"message": "Entity not found"}]})]) as server:
            client = both.client(server.base_url)
            answer = await both.wait(client.call(query, input=CallInput(body={"id": "i_1"})))
            with pytest.raises(ApiError, match="Entity not found"):
                await both.wait(client.call(query, input=CallInput(body={"id": "nope"})))
            await both.close(client)
        assert answer == {"id": "i_1"}
        assert json.loads(server.requests[0].body) == {"query": "query issue($id: String!) { issue(id: $id) { id } }", "variables": {"id": "i_1"}}

    both.run(scenario)


def test_a_basic_scheme_on_the_main_variable_takes_api_key_and_an_empty_password(both: Both) -> None:
    basic = constants(authSchemes=[{"env": "HARBOR_API_KEY", "id": "basic", "placement": "basic"}], defaultAuth=[["basic"]], authRequired=True)

    async def scenario() -> None:
        with ScriptedServer([Reply(body={}), Reply(body={}), Reply(body={})]) as server:
            for options in ({"api_key": "user:pass"}, {"api_key": "tok"}, {"api_key": None, "username": "tok", "password": ""}):
                client = both.client(server.base_url, kit=basic, **options)
                await both.wait(client.call(op()))
                await both.close(client)
        headers = [request.headers["authorization"] for request in server.requests]
        assert headers == ["Basic " + base64.b64encode(raw).decode() for raw in (b"user:pass", b"tok:", b"tok:")]

    both.run(scenario)


def test_a_credential_replaces_the_runtime_user_agent_but_not_a_header_the_caller_set(both: Both) -> None:
    agent = constants(authSchemes=[{"env": "HARBOR_API_KEY", "id": "agent", "placement": {"header": "User-Agent"}}], defaultAuth=[["agent"]], authRequired=True)

    async def scenario() -> None:
        with ScriptedServer([Reply(body={})] * 3) as server:
            plain = both.client(server.base_url, kit=agent, api_key="agent-key")
            await both.wait(plain.call(op()))
            await both.wait(plain.call(op(), options=make_options(extra_headers={"User-Agent": "call-set"})))
            await both.close(plain)
            preset = both.client(server.base_url, kit=agent, api_key="agent-key", default_headers={"User-Agent": "client-set"})
            await both.wait(preset.call(op()))
            await both.close(preset)
        assert [request.headers["user-agent"] for request in server.requests] == ["agent-key", "call-set", "client-set"]

    both.run(scenario)
