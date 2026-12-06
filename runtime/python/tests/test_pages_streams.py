"""Pages (six steppers, token, bounded collect), streams (dialect, error event, reconnect) and OAuth, over real sockets."""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List

import pytest

from lockstep_runtime import AsyncAPIClient, AuthenticationError, CallInput, RedirectRefusedError, ResponseDecodeError, StreamError, make_options
from lockstep_runtime._testing import Reply, ScriptedServer

from .conftest import Both
from .helpers import async_client, constants, op

SSE = {"content-type": "text/event-stream"}


def listing(step: Dict[str, Any], items: List[Any], fields: Any = ()) -> Any:
    return op(path="/v1/items", fields=list(fields) or [{"wire": "cursor", "in": "query"}, {"wire": "page", "in": "query"}, {"wire": "offset", "in": "query"}], page={"step": step, "items": items})


def test_cursor_pages_lazily_keep_filters_resume_by_token_and_collect_with_a_bound(both: Both) -> None:
    pages = listing({"kind": "cursor", "param": {"in": "query", "name": "cursor"}, "next": ["next"], "done": ["has_more"]}, ["data"])

    async def scenario() -> None:
        with ScriptedServer([Reply(body={"data": [1, 2], "next": "c2", "has_more": True}), Reply(body={"data": [3], "next": "c3", "has_more": False})]) as server:
            client = both.client(server.base_url)
            pager = client.list(pages, input=CallInput(query={"status": "open"}))
            assert server.requests == []
            assert await both.items(pager) == [1, 2, 3]
            assert [request.path for request in server.requests] == ["/v1/items?status=open", "/v1/items?status=open&cursor=c2"]
            server.push(Reply(body={"data": [1, 2], "next": "c2", "has_more": True}))
            first = await both.wait(client.list(pages).first_page())
            token = first.next_page_token()
            assert first.items == [1, 2] and first.has_next_page() and token
            server.push(Reply(body={"data": [9], "has_more": False}))
            resumed = await both.wait(client.list(pages, options=make_options(page_token=token)).first_page())
            assert resumed.items == [9] and not resumed.has_next_page()
            assert server.requests[-1].path == "/v1/items?cursor=c2"
            server.push(Reply(body={"data": [1, 2], "next": "c2", "has_more": True}), Reply(body={"data": [3, 4], "next": "c3", "has_more": True}))
            assert await both.wait(client.list(pages).to_list(limit=3)) == [1, 2, 3]
            await both.close(client)

    both.run(scenario)


@pytest.mark.parametrize(
    ("step", "items", "replies", "paths"),
    [
        ({"kind": "afterId", "param": {"in": "query", "name": "after"}, "id": ["data", "id"], "hasMore": ["more"]}, ["data"],
         [{"data": [{"id": "a"}, {"id": "b"}], "more": True}, {"data": [{"id": "c"}], "more": False}], ["/v1/items", "/v1/items?after=b"]),
        ({"kind": "page", "param": {"in": "query", "name": "page"}, "start": 1, "totalPages": ["total"]}, ["items"],
         [{"items": [1], "total": 2}, {"items": [2], "total": 2}], ["/v1/items", "/v1/items?page=2"]),
        ({"kind": "page", "param": {"in": "query", "name": "page"}, "start": 1}, ["items"],
         [{"items": [1]}, {"items": [2]}, {"items": []}], ["/v1/items", "/v1/items?page=2", "/v1/items?page=3"]),
        ({"kind": "offset", "param": {"in": "query", "name": "offset"}, "total": ["total"]}, ["r"],
         [{"r": [1, 2], "total": 3}, {"r": [3], "total": 3}], ["/v1/items", "/v1/items?offset=2"]),
        ({"kind": "nextUrl", "next": ["next"]}, ["data"],
         [{"data": [1], "next": "/v1/items?after=1"}, {"data": [2], "next": None}], ["/v1/items", "/v1/items?after=1"]),
        ({"kind": "cursor", "param": {"in": "query", "name": "cursor"}, "next": ["next"]}, ["data"],
         [{"data": [1], "next": "loop"}, {"data": [2], "next": "loop"}], ["/v1/items", "/v1/items?cursor=loop"]),
        ({"kind": "cursor", "param": {"in": "query", "name": "cursor"}, "next": ["next"]}, ["data"],
         [{"data": {"not": "a list"}, "next": "c2"}], ["/v1/items"]),
    ],
    ids=["after-id", "page-total", "page-empty", "offset-total", "next-url", "repeat-guard", "items-not-an-array"],
)
def test_each_stepper_reaches_the_last_page(both: Both, step: Dict[str, Any], items: List[Any], replies: List[Any], paths: List[str]) -> None:
    async def scenario() -> None:
        with ScriptedServer([Reply(body=body) for body in replies]) as server:
            client = both.client(server.base_url)
            await both.items(client.list(listing(step, items)))
            await both.close(client)
        assert [request.path for request in server.requests] == paths

    both.run(scenario)


@pytest.mark.parametrize(
    "step",
    [
        {"kind": "cursor", "param": {"in": "query", "name": "cursor"}, "next": ["next_cursor"]},
        {"kind": "page", "param": {"in": "query", "name": "page"}, "start": 1},
        {"kind": "offset", "param": {"in": "query", "name": "offset"}},
    ],
    ids=["cursor", "page", "offset"],
)
def test_a_page_that_repeats_the_previous_items_fails_closed(both: Both, step: Dict[str, Any]) -> None:
    # A fresh cursor on every page, so only the repeated items show the server made no progress.
    replies = [Reply(body={"data": [{"id": "same"}], "next_cursor": f"c{n}"}) for n in range(1, 5)]

    async def scenario() -> None:
        with ScriptedServer(replies) as server:
            client = both.client(server.base_url)
            with pytest.raises(ResponseDecodeError) as caught:
                await both.wait(client.list(listing(step, ["data"])).to_list(limit=100))
            assert str(caught.value) == "pagination made no progress: repeated page" and caught.value.kind == "decode"
            await both.close(client)
        assert len(server.requests) == 2

    both.run(scenario)


def test_a_cursor_cycle_fails_closed_on_the_first_repeated_request(both: Both) -> None:
    # B, A, B: no next request equals the one just sent, but the third names a request this walk already sent.
    pages = listing({"kind": "cursor", "param": {"in": "query", "name": "cursor"}, "next": ["next"]}, ["data"])
    replies = [Reply(body={"data": ["a"], "next": "B"}), Reply(body={"data": ["b"], "next": "A"}), Reply(body={"data": ["c"], "next": "B"}), Reply(body={"data": ["d"], "next": "A"})]

    async def scenario() -> None:
        with ScriptedServer(replies) as server:
            client = both.client(server.base_url)
            first = await both.wait(client.list(pages).first_page())
            second = await both.wait(first.get_next_page())
            third = await both.wait(second.get_next_page())
            assert [first.items, second.items, third.items] == [["a"], ["b"], ["c"]]
            assert third.has_next_page() and third.next_page_token() is None
            with pytest.raises(ResponseDecodeError) as caught:
                await both.wait(third.get_next_page())
            assert str(caught.value) == "pagination made no progress: repeated request" and caught.value.kind == "decode"
            await both.close(client)
        assert [request.path for request in server.requests] == ["/v1/items", "/v1/items?cursor=B", "/v1/items?cursor=A"]

    both.run(scenario)


def test_a_cursor_whose_next_is_a_link_follows_the_link_query_and_another_path_ends(both: Both) -> None:
    pages = listing({"kind": "cursor", "param": {"in": "query", "name": "cursor"}, "next": []}, ["data"])

    async def scenario() -> None:
        replies = [
            Reply(body={"data": [{"id": "first"}], "next": "items?cursor=B&snapshot=xyz&limit=1"}),
            Reply(body={"data": [{"id": "second"}], "next": None}),
            Reply(body={"data": [{"id": "away"}], "next": "/v1/elsewhere?cursor=B"}),
        ]
        with ScriptedServer(replies) as server:
            client = both.client(server.base_url)
            assert [row["id"] for row in await both.items(client.list(pages, input=CallInput(query={"limit": 2})))] == ["first", "second"]
            assert [row["id"] for row in await both.items(client.list(pages))] == ["away"]
            await both.close(client)
        assert [request.path for request in server.requests] == ["/v1/items?limit=2", "/v1/items?cursor=B&snapshot=xyz&limit=1", "/v1/items"]

    both.run(scenario)


def test_a_cursor_with_no_named_field_goes_on_in_the_link_header_on_this_origin_only(both: Both) -> None:
    # GitHub's after, cursor and since lists name a cursor input and no response field; their next page is in Link.
    pages = listing({"kind": "cursor", "param": {"in": "query", "name": "since"}, "next": []}, [], [{"wire": "since", "in": "query"}])

    async def scenario() -> None:
        with ScriptedServer() as other, ScriptedServer() as server:
            server.push(
                Reply(body=[{"id": 1}], headers={"link": '</v1/items?since=46>; rel="next"'}),
                Reply(body=[{"id": 46}]),
                Reply(body=[{"id": 2}], headers={"link": f'<{other.base_url}/v1/items?since=2>; rel="next"'}),
            )
            client = both.client(server.base_url)
            assert [row["id"] for row in await both.items(client.list(pages))] == [1, 46]
            assert [row["id"] for row in await both.items(client.list(pages))] == [2]
            await both.close(client)
        assert [request.path for request in server.requests] == ["/v1/items", "/v1/items?since=46", "/v1/items"]
        assert other.requests == []

    both.run(scenario)


def test_link_header_pages_and_another_origin_ends_or_is_refused(both: Both) -> None:
    async def scenario() -> None:
        with ScriptedServer() as other, ScriptedServer() as server:
            server.push(Reply(body=[1], headers={"link": '</v1/items?page=2>; rel="next"'}), Reply(body=[2], headers={"link": f'<{other.base_url}/v1/items?page=3>; rel="next"'}))
            client = both.client(server.base_url)
            assert await both.items(client.list(listing({"kind": "linkHeader"}, []))) == [1, 2]
            server.push(Reply(body={"data": [1], "next": other.base_url + "/v1/items?after=1"}))
            with pytest.raises(RedirectRefusedError):
                await both.items(client.list(listing({"kind": "nextUrl", "next": ["next"]}, ["data"])))
            await both.close(client)
        assert other.requests == []

    both.run(scenario)


def test_stream_dialect_skips_pings_ends_at_the_sentinel_and_raises_error_events(both: Both) -> None:
    events = op(path="/v1/events", response={"kind": "sse"})

    async def scenario() -> None:
        body = 'event: ping\ndata: {}\n\ndata: {"n": 1}\n\ndata: plain\ndata: line\n\ndata: [DONE]\n\ndata: {"n": 2}\n\n'
        failing = 'data: {"n": 1}\n\nevent: error\ndata: {"error": {"type": "overloaded", "message": "Try later"}}\n\n'
        with ScriptedServer([Reply(body=body, headers=SSE), Reply(body=failing, headers=SSE)]) as server:
            client = both.client(server.base_url)
            stream = await both.wait(client.stream(events))
            assert await both.items(stream) == [{"n": 1}, "plain\nline"]
            stream = await both.wait(client.stream(events))
            with pytest.raises(StreamError) as caught:
                await both.items(stream)
            assert caught.value.code == "overloaded" and "Try later" in str(caught.value)
            await both.close(client)
        assert server.requests[0].headers["accept"] == "text/event-stream"

    both.run(scenario)


def test_a_dropped_safe_stream_reconnects_once_with_last_event_id_and_an_unsafe_one_raises(both: Both) -> None:
    sent = 'id: 1\ndata: {"n": 1}\n\nid: 2\ndata: {"n'
    text = sent + '": 2}\n\n'

    async def scenario() -> None:
        with ScriptedServer([Reply(body=text, headers=SSE, truncate_after=len(sent)), Reply(body='id: 2\ndata: {"n": 2}\n\n', headers=SSE), Reply(body=text, headers=SSE, truncate_after=len(sent))]) as server:
            client = both.client(server.base_url)
            assert await both.items(await both.wait(client.stream(op(path="/v1/events", response={"kind": "sse"})))) == [{"n": 1}, {"n": 2}]
            assert server.requests[1].headers["last-event-id"] == "1"
            from lockstep_runtime import ApiConnectionError

            with pytest.raises(ApiConnectionError):
                await both.items(await both.wait(client.stream(op("post", path="/v1/logs", response={"kind": "sse"}))))
            await both.close(client)
        assert len(server.requests) == 3

    both.run(scenario)


def test_dual_mode_picks_the_accept_header_and_the_decode_by_the_flag(both: Both) -> None:
    dual = op("post", path="/v1/completions", body={"encoding": "json", "contentType": "application/json"}, response={"kind": "jsonOrSse", "flag": {"in": "body", "name": "stream"}})

    async def scenario() -> None:
        with ScriptedServer([Reply(body={"text": "hi"}), Reply(body='data: {"delta": "h"}\n\n', headers=SSE)]) as server:
            client = both.client(server.base_url)
            assert await both.wait(client.call(dual, input=CallInput(body={"stream": False}))) == {"text": "hi"}
            stream = await both.wait(client.call(dual, input=CallInput(body={"stream": True})))
            assert await both.items(stream) == [{"delta": "h"}]
            await both.close(client)
        assert server.requests[0].headers["accept"] == "application/json" and server.requests[1].headers["accept"] == "text/event-stream"

    both.run(scenario)


def oauth_constants() -> Any:
    return constants(authRequired=True, authSchemes=[{"id": "oauth", "env": "HARBOR_API_KEY", "placement": "bearer"}], defaultAuth=[["oauth"]],
                     oauth={"tokenUrl": "/oauth/token", "scopes": ["read"], "clientIdEnv": "HARBOR_CLIENT_ID", "clientSecretEnv": "HARBOR_CLIENT_SECRET"})


def test_oauth_fetches_caches_and_drops_the_token_after_a_401(both: Both) -> None:
    async def scenario() -> None:
        replies = [
            Reply(body={"access_token": "t1", "expires_in": 3600}), Reply(body={"ok": 1}), Reply(body={"ok": 2}),
            Reply(status=401), Reply(body={"access_token": "t2", "expires_in": 3600}), Reply(body={"ok": 3}),
            Reply(status=401), Reply(body={"access_token": "t3", "expires_in": 3600}), Reply(status=401),
        ]
        with ScriptedServer(replies) as server:
            client = both.client(server.base_url, kit=oauth_constants(), api_key=None, client_id="cid", client_secret="csec")
            assert await both.wait(client.call(op())) == {"ok": 1}
            assert await both.wait(client.call(op())) == {"ok": 2}
            assert await both.wait(client.call(op(retry="never"))) == {"ok": 3}
            with pytest.raises(AuthenticationError):
                await both.wait(client.call(op()))
            await both.close(client)
        paths = [request.path for request in server.requests]
        assert paths == ["/oauth/token", "/v1/items", "/v1/items", "/v1/items", "/oauth/token", "/v1/items", "/v1/items", "/oauth/token", "/v1/items"]
        assert server.requests[0].headers["authorization"].startswith("Basic ") and b"scope=read" in server.requests[0].body
        assert server.requests[5].headers["authorization"] == "Bearer t2"

    both.run(scenario)


def test_two_concurrent_async_calls_share_one_token_fetch() -> None:
    async def scenario() -> None:
        with ScriptedServer([Reply(body={"access_token": "t1", "expires_in": 3600}, delay_s=0.2), Reply(body={}), Reply(body={})]) as server:
            client: AsyncAPIClient = async_client(server.base_url, oauth_constants(), api_key=None, client_id="cid", client_secret="csec")
            await asyncio.gather(client.call(op()), client.call(op()))
            await client.close()
        assert [request.path for request in server.requests].count("/oauth/token") == 1

    asyncio.run(scenario())
