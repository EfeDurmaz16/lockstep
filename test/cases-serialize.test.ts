import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import type { ContractOperation } from "../src/contract/types.js";
import { caseScript, exampleResponse, expectedRequest, INT64_ABOVE_2P53, NEW_ENUM_VALUE, pageRequests, UNKNOWN_FIELD, UNKNOWN_VARIANT } from "../src/cases/serialize.js";
import type { CaseInput, EvolveChange } from "../src/cases/types.js";
import { generateCall } from "../src/cases/values.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import type { Respond, Script } from "../src/wirekit/script.js";

const contract = openContract("test/fixtures/cases/shop.yaml");
const op = (key: string): ContractOperation => {
  const found = contract.operation(key as never);
  if (!found) throw new Error(`no operation ${key}`);
  return found;
};
const input = (parts: Partial<CaseInput>): CaseInput => ({ path: {}, query: {}, headers: {}, cookies: {}, ...parts });
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Hand-written: what the document says goes on the wire for each input. */
describe("expectedRequest, the raw-spec serializer", () => {
  it("deepObject spreads the object over name[key] rows and forbids the bare name", () => {
    const expected = expectedRequest(op("GET /orders"), input({ query: { filter: { status: "open", min_total: 5 } } }), "/v1");
    expect(expected).toEqual({
      method: "GET",
      path: "/v1/orders",
      query: [["filter[status]", "open"], ["filter[min_total]", "5"]],
      require: ["query:filter[status]", "query:filter[min_total]"],
      forbid: ["query:filter"],
      headers: {},
      maxAttempts: 1,
    });
  });

  it("pipeDelimited joins the items in one row with an encoded pipe", () => {
    const expected = expectedRequest(op("GET /orders"), input({ query: { tags: ["new", "a b"] } }), "/v1");
    expect(expected.query).toEqual([["tags", "new%7Ca%20b"]]);
    expect(expected.require).toEqual(["query:tags"]);
    expect(expected.forbid).toEqual([]);
  });

  it("a form array with explode false is one comma-joined row, not one row per item", () => {
    const expected = expectedRequest(op("GET /orders"), input({ query: { ids: [3, 1, 2], limit: 10 } }), "/v1");
    expect(expected.query).toEqual([["ids", "3,1,2"], ["limit", "10"]]);
    expect(expected.require).toEqual(["query:ids", "query:limit"]);
  });

  it("a path label and a path matrix are written into the path by their style", () => {
    expect(expectedRequest(op("GET /labels/{colors}"), input({ path: { colors: ["blue", "black"] } }), "/v1").path).toBe("/v1/labels/.blue,black");
    expect(expectedRequest(op("GET /points/{point}"), input({ path: { point: { x: 1, y: 2 } } }), "/v1").path).toBe("/v1/points/;x=1;y=2");
  });

  it("a simple path value is percent-encoded and the base path is put in front, whatever its slashes", () => {
    const call = input({ path: { id: "a/b c" } });
    expect(expectedRequest(op("DELETE /orders/{id}"), call, "/v1").path).toBe("/v1/orders/a%2Fb%20c");
    expect(expectedRequest(op("DELETE /orders/{id}"), call, "/api/v2/").path).toBe("/api/v2/orders/a%2Fb%20c");
    expect(expectedRequest(op("DELETE /orders/{id}"), call, "").path).toBe("/orders/a%2Fb%20c");
    expect(expectedRequest(op("DELETE /orders/{id}"), call, "").method).toBe("DELETE");
  });

  it("multipart: one part per property, a file by its bytes, a part with a declared encoding by that content type", () => {
    const expected = expectedRequest(op("POST /uploads"), input({ body: { file: "%PDF-1.7", meta: { title: "Invoice" }, note: "q3" } }), "/v1");
    expect(expected.body).toEqual({
      mediaType: "multipart/form-data",
      parts: [
        { name: "file", filename: "file", contentType: "application/octet-stream", sha256: sha256("%PDF-1.7") },
        { name: "meta", contentType: "application/json", text: "{\"title\":\"Invoice\"}" },
        { name: "note", text: "q3" },
      ],
    });
    expect(new RegExp(expected.headers["content-type"]!).test("multipart/form-data; boundary=----x")).toBe(true);
    expect(new RegExp(expected.headers["content-type"]!).test("application/json")).toBe(false);
  });

  it("urlencoded: the exact pairs, an array as repeated keys, a space as plus, a reserved character encoded", () => {
    const expected = expectedRequest(op("POST /tokens"), input({ body: { grant_type: "client_credentials", scope: ["orders read", "orders write"], audience: "a&b" } }), "/v1");
    expect(expected.body).toEqual({
      mediaType: "application/x-www-form-urlencoded",
      form: [["grant_type", "client_credentials"], ["scope", "orders+read"], ["scope", "orders+write"], ["audience", "a%26b"]],
    });
    expect(new RegExp(expected.headers["content-type"]!).test("application/x-www-form-urlencoded; charset=utf-8")).toBe(true);
  });

  it("a JSON body is the exact value, and a declared header parameter is expected only when the input carries it", () => {
    const body = { customer_id: "cus_1", amount: 5, currency: "eur" };
    const bare = expectedRequest(op("POST /orders"), input({ body }), "/v1");
    expect(bare.body).toEqual({ mediaType: "application/json", json: body });
    expect(Object.keys(bare.headers)).toEqual(["content-type"]);
    expect(bare.require).toEqual(["header:content-type"]);
    const keyed = expectedRequest(op("POST /orders"), input({ body, headers: { "Idempotency-Key": "key-12345" } }), "/v1");
    expect(keyed.headers["idempotency-key"]).toBe("^key-12345$");
    expect(keyed.require).toEqual(["header:idempotency-key", "header:content-type"]);
  });
});

describe("exampleResponse", () => {
  it("answers with the declared success status and a body that passes the response schema, with the path id echoed", () => {
    const made = exampleResponse(op("GET /orders/{id}"), input({ path: { id: "ord_abc123" } }), 1);
    if (!made.ok) throw new Error(made.reason);
    expect(made.value.status).toBe(200);
    const body = (made.value.body as { json: Record<string, unknown> }).json;
    expect(body.id).toBe("ord_abc123");
    const schema = op("GET /orders/{id}").responses[0]!.media[0]!.schema!;
    expect(schema.validate(body, "response")).toEqual([]);
  });

  it("a 204 has no body", () => {
    const made = exampleResponse(op("DELETE /orders/{id}"), input({ path: { id: "x" } }), 1);
    expect(made.ok && made.value).toEqual({ status: 204 });
  });
});

describe("caseScript", () => {
  let server: RecordingServer;
  beforeAll(async () => {
    server = await startRecordingServer();
  });
  afterAll(async () => {
    await server.close();
  });
  const script = (key: string, call: CaseInput, variant: Parameters<typeof caseScript>[3]): Script => {
    const made = caseScript(op(key), call, 1, variant, "/v1");
    if (!made.ok) throw new Error(made.reason);
    return made.value;
  };
  const jsonOf = (respond: Respond): unknown => {
    const body = respond.body;
    if (body && "json" in body) return body.json;
    if (body && "text" in body) return JSON.parse(body.text.replace(INT64_ABOVE_2P53, "\"__int64__\""));
    return undefined;
  };

  it("none: one step that answers the expected request over a real socket, and nothing else", async () => {
    const call = generateCall(op("GET /orders/{id}"), "required", 1);
    if (!call.ok) throw new Error(call.reason);
    server.reset();
    server.load(script("GET /orders/{id}", call.value, { kind: "none" }));
    const expected = expectedRequest(op("GET /orders/{id}"), call.value, "/v1");
    const hit = await fetch(`${server.url}${expected.path}`);
    expect(hit.status).toBe(200);
    expect(((await hit.json()) as { id: string }).id).toBe(call.value.path.id);
    expect((await fetch(`${server.url}/v1/orders`)).status).toBe(501);
    expect((await fetch(`${server.url}${expected.path}`, { method: "DELETE" })).status).toBe(501);
    expect((await fetch(`${server.url}/elsewhere${expected.path}`)).status).toBe(501);
  });

  it("refuses a page walk when every item the schema allows is the same value, since such pages cannot be told apart", () => {
    const blank = openContract("test/fixtures/cases/blank-rows.yaml");
    const operation = blank.operation("GET /rows" as never)!;
    expect(operation.node.pagination?.value.scheme.kind).toBe("cursor");
    const made = caseScript(operation, input({}), 1, { kind: "pages", pages: 3, perPage: 2 });
    expect(made).toMatchObject({ ok: false });
    expect(made.ok ? "" : made.reason).toMatch(/two pages cannot be told apart/);
    // The plain script of the same operation is still made.
    expect(caseScript(operation, input({}), 1, { kind: "none" }).ok).toBe(true);
  });

  it("pages(3, 2) serves three pages of two items at the path the PaginationFact names, each reached by the cursor of the page before", async () => {
    const operation = op("GET /orders");
    const fact = operation.node.pagination!.value;
    expect(fact.itemsPath).toEqual(["data"]);
    expect(fact.scheme).toMatchObject({ kind: "cursor", in: { in: "query", name: "cursor" }, nextPath: ["next_cursor"] });
    const variant = { kind: "pages", pages: 3, perPage: 2 } as const;
    expect(pageRequests(operation, variant)).toBe(3);
    server.reset();
    server.load(script("GET /orders", input({}), variant));
    const schema = operation.responses[0]!.media[0]!.schema!;
    const pages: Array<{ data: Array<{ id: string }>; next_cursor?: string | null; has_more: boolean }> = [];
    let url = `${server.url}/v1/orders`;
    for (let turn = 0; turn < 5; turn += 1) {
      const response = await fetch(url);
      expect(response.status).toBe(200);
      const page = (await response.json()) as (typeof pages)[number];
      expect(schema.validate(page, "response")).toEqual([]);
      pages.push(page);
      if (page.next_cursor === undefined || page.next_cursor === null) break;
      url = `${server.url}/v1/orders?cursor=${encodeURIComponent(page.next_cursor)}`;
    }
    expect(pages.length).toBe(3);
    expect(pages.map((page) => page.data.length)).toEqual([2, 2, 2]);
    expect(pages.map((page) => page.has_more)).toEqual([true, true, false]);
    expect(new Set(pages.slice(0, 2).map((page) => page.next_cursor)).size).toBe(2);
    expect(new Set(pages.flatMap((page) => page.data.map((item) => item.id))).size).toBe(6);
    // The first page asks for no cursor, so a cursor nobody handed out gets the first page again.
    expect((await fetch(`${server.url}/v1/orders?cursor=made-up`)).status).toBe(200);
    expect(server.exchanges().filter((exchange) => exchange.stepId === "page-1").length).toBe(2);
  });

  it("a numbered page names the next page number, and null on the last page, so a pager that reads it stops", () => {
    const numbered = openContract("test/fixtures/cases/numbered-pages.yaml");
    const operation = numbered.operation("GET /actions" as never)!;
    expect(operation.node.pagination?.value.scheme).toMatchObject({ kind: "page", nextPath: ["meta", "pagination", "next_page"] });
    const made = caseScript(operation, input({}), 1, { kind: "pages", pages: 2, perPage: 2 });
    if (!made.ok) throw new Error(made.reason);
    const byId = new Map(made.value.steps.map((step) => [step.id, jsonOf(step.respond[0]!) as { meta: { pagination: { next_page: number | null; last_page: number | null } } }]));
    expect(byId.get("page-1")!.meta.pagination).toMatchObject({ next_page: 2, last_page: 2 });
    expect(byId.get("page-2")!.meta.pagination.next_page).toBeNull();
  });

  // Resend's GET /inboxes/{inbox_id}/threads: an id of format uuid refused every page, so parity fell back to the
  // spec's one answer, whose has_more is true, and each SDK walk met the same page twice.
  it("an after-id page keeps a uuid id a uuid, unique on every row", () => {
    const threads = openContract("test/fixtures/cases/uuid-after-pages.yaml");
    const operation = threads.operation("GET /threads" as never)!;
    expect(operation.node.pagination?.value.scheme).toMatchObject({ kind: "afterId" });
    const made = caseScript(operation, input({}), 1, { kind: "pages", pages: 2, perPage: 2 });
    if (!made.ok) throw new Error(made.reason);
    const ids = made.value.steps.flatMap((step) => (jsonOf(step.respond[0]!) as { data: Array<{ id: string }> }).data.map((row) => row.id));
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("pages on an operation without a pagination fact is refused with the operation's pointer", () => {
    const made = caseScript(op("GET /orders/{id}"), input({ path: { id: "ord_abc123" } }), 1, { kind: "pages", pages: 3, perPage: 2 }, "/v1");
    expect(made).toMatchObject({ ok: false, pointer: "#/paths/~1orders~1{id}/get" });
  });

  describe("evolve changes exactly the named thing", () => {
    const call = input({ path: { id: "ord_abc123" } });
    const base = (): Record<string, unknown> => jsonOf(script("GET /orders/{id}", call, { kind: "none" }).steps[0]!.respond[0]!) as Record<string, unknown>;
    const evolvedOf = (key: string, at: CaseInput, change: EvolveChange): { body: Record<string, unknown>; tags: readonly string[]; respond: Respond } => {
      const made = caseScript(op(key), at, 1, { kind: "evolve", change }, "/v1");
      if (!made.ok) throw new Error(made.reason);
      const respond = made.value.steps[0]!.respond[0]!;
      return { body: jsonOf(respond) as Record<string, unknown>, tags: made.tags ?? [], respond };
    };

    it("the base response has the four fields the fixture declares", () => {
      expect(Object.keys(base()).sort()).toEqual(["amount", "id", "note", "status"]);
    });

    it("unknown-field adds one field and touches nothing else", () => {
      const { body, tags } = evolvedOf("GET /orders/{id}", call, "unknown-field");
      expect(body[UNKNOWN_FIELD]).toBe("lockstep");
      const { [UNKNOWN_FIELD]: _added, ...rest } = body;
      expect(rest).toEqual(base());
      expect(tags).toEqual(["evolve:unknown-field", `evolve-at:/${UNKNOWN_FIELD}`]);
    });

    it("new-enum-value replaces one enum value and touches nothing else", () => {
      const { body, tags } = evolvedOf("GET /orders/{id}", call, "new-enum-value");
      expect(body).toEqual({ ...base(), status: NEW_ENUM_VALUE });
      expect(tags).toEqual(["evolve:new-enum-value", "evolve-at:/status"]);
    });

    it("dropped-optional removes one optional field and no required one", () => {
      const { body, tags } = evolvedOf("GET /orders/{id}", call, "dropped-optional");
      const { note: _dropped, ...rest } = base();
      expect(body).toEqual(rest);
      expect(tags).toEqual(["evolve:dropped-optional", "evolve-at:/note"]);
    });

    it("int64-above-2p53 writes 2^53 + 1 as a JSON number into one int64 field, in the body text", () => {
      const { body, respond, tags } = evolvedOf("GET /orders/{id}", call, "int64-above-2p53");
      expect(body).toEqual({ ...base(), amount: "__int64__" });
      const text = (respond.body as { text: string }).text;
      expect(text).toContain(`"amount":${INT64_ABOVE_2P53}`);
      expect(BigInt(INT64_ABOVE_2P53)).toBe(2n ** 53n + 1n);
      expect(respond.headers?.["content-type"]).toBe("application/json");
      expect(tags).toEqual(["evolve:int64-above-2p53", "evolve-at:/amount"]);
    });

    it("unknown-variant changes the discriminator of one union value and touches nothing else", () => {
      const pay = generateCall(op("POST /payments"), "required", 1);
      if (!pay.ok) throw new Error(pay.reason);
      const plain = jsonOf(script("POST /payments", pay.value, { kind: "none" }).steps[0]!.respond[0]!) as { id: string; method: Record<string, unknown> };
      const { body, tags } = evolvedOf("POST /payments", pay.value, "unknown-variant");
      expect(body).toEqual({ ...plain, method: { ...plain.method, kind: UNKNOWN_VARIANT } });
      expect(tags).toEqual(["evolve:unknown-variant", "evolve-at:/method/kind"]);
    });

    it("a change the response has no place for is refused, not faked", () => {
      const made = caseScript(op("GET /orders/{id}"), call, 1, { kind: "evolve", change: "unknown-variant" }, "/v1");
      expect(made.ok).toBe(false);
      const none = caseScript(op("DELETE /orders/{id}"), input({ path: { id: "x" } }), 1, { kind: "evolve", change: "unknown-field" }, "/v1");
      expect(none.ok).toBe(false);
    });
  });

  it("fault: the planted statuses come first, each for its number of requests, then the success response", async () => {
    const call = input({ path: { id: "ord_abc123" } });
    server.reset();
    server.load(script("GET /orders/{id}", call, { kind: "fault", plan: [{ kind: "status", status: 429, times: 2, retryAfterS: 1 }, { kind: "status", status: 503, times: 1 }] }));
    const seen: Array<[number, string | null]> = [];
    for (let turn = 0; turn < 5; turn += 1) {
      const response = await fetch(`${server.url}/v1/orders/ord_abc123`);
      seen.push([response.status, response.headers.get("retry-after")]);
      await response.arrayBuffer();
    }
    expect(seen).toEqual([[429, "1"], [429, "1"], [503, null], [200, null], [200, null]]);
  });

  it("fault: a reset drops the socket for its requests and the next one is answered", async () => {
    const call = input({ path: { id: "ord_abc123" } });
    server.reset();
    server.load(script("GET /orders/{id}", call, { kind: "fault", plan: [{ kind: "reset", times: 1 }] }));
    await expect(fetch(`${server.url}/v1/orders/ord_abc123`)).rejects.toThrow();
    expect((await fetch(`${server.url}/v1/orders/ord_abc123`)).status).toBe(200);
  });
});
