import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, decodeReply, decodeRequest, encodeMessage, type HostReply, type HostRequest } from "../src/wirekit/index.js";

describe("wirekit protocol", () => {
  it("encodes one line and decodes it back", () => {
    const call: HostRequest = {
      v: 1,
      id: 3,
      type: "call",
      callId: "c-0001",
      opKey: "GET /v1/customers",
      args: { path: {}, query: { limit: 2 }, headers: {}, cookies: {} },
      mode: "iterate",
      limit: 5,
    };
    const line = encodeMessage(call);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(decodeRequest(line)).toEqual(call);
    const result: HostReply = { v: 1, id: 3, type: "result", callId: "c-0001", outcome: { kind: "value", value: null, items: [{ id: "a" }], pages: 2 }, ms: 41 };
    expect(decodeReply(encodeMessage(result))).toEqual(result);
    expect(PROTOCOL_VERSION).toBe(1);
  });

  it("carries a params slot binding through a load message unchanged", () => {
    const load: HostRequest = {
      v: 1,
      id: 4,
      type: "load",
      language: "ts",
      entry: "sdk.mjs",
      baseUrl: "http://127.0.0.1:1",
      credentials: {},
      bindings: {
        "POST /v1/notes": {
          kind: "ts",
          path: ["notes", "create"],
          args: [{ slot: "path", name: "id" }, { slot: "params", fields: [{ wire: "page_size", name: "pageSize" }], body: { mode: "value", name: "note" } }],
        },
      },
    };
    expect(decodeRequest(encodeMessage(load))).toEqual(load);
  });

  it("names what is wrong with a malformed message", () => {
    expect(decodeRequest("not json")).toEqual({ error: "not JSON" });
    expect(decodeRequest('{"v":2,"id":1,"type":"hello"}')).toEqual({ error: "v must be 1" });
    expect(decodeRequest('{"v":1,"id":1.5,"type":"hello"}')).toEqual({ error: "id must be an integer" });
    expect(decodeRequest('{"v":1,"id":1,"type":"call","callId":"c","opKey":"GET /x","args":{"path":{}},"mode":"call"}')).toMatchObject({ error: expect.stringContaining("args") });
    expect(decodeRequest('{"v":1,"id":1,"type":"call","callId":"c","opKey":"GET /x","args":{"path":{},"query":{},"headers":{},"cookies":{}},"mode":"walk"}')).toMatchObject({ error: expect.stringContaining("mode") });
    expect(decodeRequest('{"v":1,"id":1,"type":"load","language":"rust","entry":"x","baseUrl":"u","credentials":{},"bindings":{}}')).toMatchObject({ error: expect.stringContaining("language") });
    expect(decodeReply('{"v":1,"id":1,"type":"result","callId":"c","ms":1,"outcome":{"kind":"error","error":{"className":"E"}}}')).toMatchObject({ error: expect.stringContaining("outcome") });
    expect(decodeReply('{"v":1,"id":1,"type":"error","code":"oops","message":"m"}')).toMatchObject({ error: expect.stringContaining("code") });
    expect(decodeReply('{"v":1,"id":1,"type":"surprise"}')).toMatchObject({ error: expect.stringContaining("surprise") });
  });
});
