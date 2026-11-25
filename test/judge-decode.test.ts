// The decode judge is a pure function, so its tables use hand-built kernel Exchange objects; the
// 3-page iterate case and the payment classes are recorded on a real recording server.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { judgeDecode, parseWireJson } from "../src/judge/decode.js";
import type { RawIssue } from "../src/judge/types.js";
import type { Outcome } from "../src/wirekit/protocol.js";
import type { Script } from "../src/wirekit/script.js";
import { context, exchange, recorder, subject, type ContextParts, type Recorder } from "./fixtures/judge/call/support.js";

const GET = "GET /v1/payments/{id}";
const LIST = "GET /v1/payments";
const CREATE = "POST /v1/payments";
const LEDGER = "GET /v1/ledger/{id}";

const WIRE = {
  id: "pay_1", amount: 1200, currency: "usd", status: "captured", captured: true, note: null,
  created_at: "2026-01-02T03:04:05Z",
  billing_details: { postal_code: "06800", country_code: "TR" },
  refunds: [{ id: "re_1", amount: 200 }, { id: "re_2", amount: 300 }],
  metadata: { order: "o_1" },
  undeclared_extra: "x",
};
const copy = <T>(value: T): T => structuredClone(value);
const value = (returned: unknown): Outcome => ({ kind: "value", value: returned });

/** [code, result pointer] of every issue, plus a purity check: judged twice, deep-equal. */
function judge(outcome: Outcome, wire: unknown, parts: Partial<ContextParts> & { status?: number; text?: string } = {}): RawIssue[] {
  const { status, text, ...rest } = parts;
  const ctx = context({ operationKey: GET, ...rest });
  const last = exchange({ status: status ?? 200, ...(text === undefined ? { json: wire } : { text }) });
  const issues = judgeDecode(outcome, last, ctx);
  expect(judgeDecode(copy(outcome), copy(last), ctx)).toEqual(issues);
  for (const issue of issues) {
    expect(issue.stage).toBe("decode");
    expect(issue.side).toBe("result");
    expect(issue.expected).not.toBe(issue.observed);
  }
  return issues;
}
const pairs = (issues: readonly RawIssue[]): Array<[string, string | undefined]> => issues.map((issue) => [issue.code, issue.at.pointer]);

describe("judgeDecode: identity", () => {
  const identity: Array<[name: string, change: (v: typeof WIRE & Record<string, unknown>) => unknown, expected: Array<[string, string]>]> = [
    ["the wire body itself", (v) => v, []],
    ["an undeclared wire field left out", (v) => { delete (v as Record<string, unknown>).undeclared_extra; return v; }, []],
    ["an extra field the subject added", (v) => ({ ...v, raw_response: {} }), []],
    ["the same instant written another way", (v) => ({ ...v, created_at: "2026-01-02T03:04:05.000+00:00" }), []],
    ["a declared field left out", (v) => { delete (v as Record<string, unknown>).currency; return v; }, [["LS-DEC-FIELD-DROPPED", "/currency"]]],
    ["a wire null left out", (v) => { delete (v as Record<string, unknown>).note; return v; }, [["LS-DEC-FIELD-DROPPED", "/note"]]],
    ["a false turned into a missing key", (v) => ({ ...v, captured: undefined }), [["LS-DEC-FIELD-DROPPED", "/captured"]]],
    ["a changed scalar", (v) => ({ ...v, status: "pending" }), [["LS-DEC-VALUE-CHANGED", "/status"]]],
    ["a number turned into text", (v) => ({ ...v, amount: "1200" }), [["LS-DEC-VALUE-CHANGED", "/amount"]]],
    ["another instant", (v) => ({ ...v, created_at: "2026-01-02T03:04:06Z" }), [["LS-DEC-VALUE-CHANGED", "/created_at"]]],
    ["a nested declared field left out (second level)", (v) => ({ ...v, billing_details: { country_code: "TR" } }), [["LS-DEC-FIELD-DROPPED", "/billing_details/postal_code"]]],
    ["a nested key renamed to camel case", (v) => ({ ...v, billing_details: { postalCode: "06800", countryCode: "TR" } }), [["LS-DEC-FIELD-DROPPED", "/billing_details/postal_code"], ["LS-DEC-FIELD-DROPPED", "/billing_details/country_code"]]],
    ["a key of a free-form map left out", (v) => ({ ...v, metadata: {} }), [["LS-DEC-FIELD-DROPPED", "/metadata/order"]]],
    ["a row of a nested list left out", (v) => ({ ...v, refunds: [v.refunds[0]] }), [["LS-DEC-ITEMS-DROPPED", "/refunds"]]],
    ["a field changed in the second row of a nested list", (v) => ({ ...v, refunds: [v.refunds[0], { id: "re_2", amount: 301 }] }), [["LS-DEC-VALUE-CHANGED", "/refunds/1/amount"]]],
    ["an object flattened to text", (v) => ({ ...v, billing_details: "06800" }), [["LS-DEC-VALUE-CHANGED", "/billing_details"]]],
    ["null returned for a body", () => null, [["LS-DEC-EMPTY-RESULT", ""]]],
  ];
  it.each(identity)("%s", (_name, change, expected) => {
    expect(pairs(judge(value(change(copy(WIRE))), WIRE))).toEqual(expected);
  });

  it("the id is compared: another id is LS-DEC-VALUE-CHANGED at /id with kind wrong-id (payment class wrong-id)", () => {
    const issues = judge(value({ ...copy(WIRE), id: "pay_2" }), WIRE);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "LS-DEC-VALUE-CHANGED", kind: "wrong-id", at: { in: "result", pointer: "/id" }, expected: "\"pay_1\"", observed: "\"pay_2\"", operationKey: GET, exchange: 0 });
    expect(issues[0]!.schemaPointer).toBe("#/components/schemas/Payment/properties/id");
    expect(issues[0]!.responseMap).toBeUndefined();
  });

  it("the amount is compared: a result without it is LS-DEC-FIELD-DROPPED at /amount (payment class dropped-amount)", () => {
    const returned = copy(WIRE) as Record<string, unknown>;
    delete returned.amount;
    const issues = judge(value(returned), WIRE, { operationKey: CREATE, status: 201 });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "LS-DEC-FIELD-DROPPED", kind: "field-dropped", at: { in: "result", pointer: "/amount" }, expected: "1200", observed: "absent", operationKey: CREATE });
    expect(issues[0]!.schemaPointer).toBe("#/components/schemas/Payment/properties/amount");
    // A changed amount is a changed value.
    expect(pairs(judge(value({ ...copy(WIRE), amount: 12 }), WIRE, { operationKey: CREATE, status: 201 }))).toEqual([["LS-DEC-VALUE-CHANGED", "/amount"]]);
  });

  it("one issue per cause: the same field dropped in every row is reported for the first row", () => {
    const wire = { ...copy(WIRE), refunds: [{ id: "re_1", amount: 1 }, { id: "re_2", amount: 2 }, { id: "re_3", amount: 3 }] };
    const returned = { ...copy(wire), refunds: [{ id: "re_1" }, { id: "re_2" }, { id: "re_3" }] };
    expect(pairs(judge(value(returned), wire))).toEqual([["LS-DEC-FIELD-DROPPED", "/refunds/0/amount"]]);
  });

  it("secrets are removed from the excerpts", () => {
    const issues = judge(value({ ...copy(WIRE), currency: "sk_secret" }), WIRE);
    expect(issues[0]!.observed).toBe("\"[redacted]\"");
  });

  it("a 204 and a body that is not JSON give nothing to compare", () => {
    expect(judge(value(null), undefined, { status: 204 })).toEqual([]);
    expect(judge(value("x"), undefined, { text: "not json" })).toEqual([]);
  });
});

describe("judgeDecode: key-normalized", () => {
  const camel = (): Record<string, unknown> => ({
    id: "pay_1", amount: 1200, currency: "usd", status: "captured", captured: true, note: null,
    createdAt: "2026-01-02T03:04:05Z",
    "billing-details": { PostalCode: "06800", countryCode: "TR" },
    refunds: [{ id: "re_1", amount: 200 }, { id: "re_2", amount: 300 }],
    metadata: { order: "o_1" },
  });
  const normalized = { subject: subject({ responseMap: "key-normalized" }) };

  it("keys that differ only by case, _ and - are the same key", () => {
    expect(judge(value(camel()), WIRE, normalized)).toEqual([]);
  });

  it("a dropped field and a changed value are found and marked key-normalized", () => {
    const returned = camel();
    delete returned.createdAt;
    (returned["billing-details"] as Record<string, unknown>).PostalCode = "06801";
    const issues = judge(value(returned), WIRE, normalized);
    expect(pairs(issues)).toEqual([["LS-DEC-FIELD-DROPPED", "/created_at"], ["LS-DEC-VALUE-CHANGED", "/billing_details/postal_code"]]);
    expect(issues.map((issue) => issue.responseMap)).toEqual(["key-normalized", "key-normalized"]);
  });

  it("a key renamed to another word is still a dropped field", () => {
    const returned = camel();
    returned.createdOn = returned.createdAt;
    delete returned.createdAt;
    expect(pairs(judge(value(returned), WIRE, normalized))).toEqual([["LS-DEC-FIELD-DROPPED", "/created_at"]]);
  });
});

describe("judgeDecode: unknown response map", () => {
  const unknown = { subject: subject({ responseMap: "unknown" }) };
  it.each([
    ["a reshaped value", { payment: { identifier: "pay_1" } }, []],
    ["an empty object", {}, [["LS-DEC-EMPTY-RESULT", ""]]],
    ["null", null, [["LS-DEC-EMPTY-RESULT", ""]]],
    ["empty text", "", [["LS-DEC-EMPTY-RESULT", ""]]],
  ] as Array<[string, unknown, Array<[string, string]>]>)("%s", (_name, returned, expected) => {
    expect(pairs(judge(value(returned), WIRE, unknown))).toEqual(expected);
  });
  it("an empty object for an empty wire body is fine", () => {
    expect(judge(value({}), {}, unknown)).toEqual([]);
  });
});

describe("judgeDecode: per-target rules", () => {
  const go = { subject: subject({ id: "go", target: "go", findingSubject: "sdk:go" }) };
  const zeroWire = { id: "pay_1", amount: 0, currency: "", status: "pending", captured: false, note: null, refunds: [], metadata: {} };

  it("Go: an absent key equals a wire null or zero value", () => {
    expect(judge(value({ id: "pay_1", status: "pending" }), zeroWire, go)).toEqual([]);
    // The same value from a TypeScript subject dropped six fields.
    expect(pairs(judge(value({ id: "pay_1", status: "pending" }), zeroWire))).toEqual([
      ["LS-DEC-FIELD-DROPPED", "/amount"], ["LS-DEC-FIELD-DROPPED", "/currency"], ["LS-DEC-FIELD-DROPPED", "/captured"],
      ["LS-DEC-FIELD-DROPPED", "/note"], ["LS-DEC-FIELD-DROPPED", "/refunds"], ["LS-DEC-FIELD-DROPPED", "/metadata"],
    ]);
  });
  it("Go: a wire null decoded into a plain field is its zero value, and a nil slice is an empty list", () => {
    expect(judge(value({ ...zeroWire, note: "", refunds: null, metadata: null }), zeroWire, go)).toEqual([]);
  });
  it("Go: an absent key for a wire value that is not zero is still a dropped field", () => {
    expect(pairs(judge(value({ id: "pay_1", status: "pending" }), { ...zeroWire, amount: 1200 }, go))).toEqual([["LS-DEC-FIELD-DROPPED", "/amount"]]);
    expect(pairs(judge(value({ ...zeroWire, amount: 0 }), { ...zeroWire, amount: 1200 }, go))).toEqual([["LS-DEC-VALUE-CHANGED", "/amount"]]);
  });

  const python = { subject: subject({ id: "python", target: "python", findingSubject: "sdk:python" }) };
  // metadata is a free-form map in the schema, so every key the wire carries there is compared.
  const aliasWire = { ...WIRE, metadata: { postalCode: "06800", "x-trace": "t", class: "a" } };
  const dumped = { ...WIRE, metadata: { postal_code: "06800", x_trace: "t", class_: "a" } };
  it("Python: a model field is found under the attribute name of its alias", () => {
    expect(judge(value(copy(dumped)), aliasWire, python)).toEqual([]);
    // The same value is three dropped fields for a TypeScript subject.
    expect(pairs(judge(value(copy(dumped)), aliasWire))).toEqual([
      ["LS-DEC-FIELD-DROPPED", "/metadata/postalCode"], ["LS-DEC-FIELD-DROPPED", "/metadata/x-trace"], ["LS-DEC-FIELD-DROPPED", "/metadata/class"],
    ]);
  });
  it("Python: a Decimal handed over as text equals the wire number; another number does not", () => {
    expect(judge(value({ ...copy(WIRE), amount: "1200" }), WIRE, python)).toEqual([]);
    expect(pairs(judge(value({ ...copy(WIRE), amount: "1201" }), WIRE, python))).toEqual([["LS-DEC-VALUE-CHANGED", "/amount"]]);
  });

  const cli = { subject: subject({ id: "cli", target: "cli", findingSubject: "kit:cli", blame: "cli" }) };
  it("CLI: the --json output is the value, parsed or as text", () => {
    expect(judge(value(copy(WIRE)), WIRE, cli)).toEqual([]);
    expect(judge(value(JSON.stringify(WIRE)), WIRE, cli)).toEqual([]);
    expect(pairs(judge(value(JSON.stringify({ ...WIRE, id: "pay_9" })), WIRE, cli))).toEqual([["LS-DEC-VALUE-CHANGED", "/id"]]);
    expect(pairs(judge(value("Payment pay_1 captured"), WIRE, cli))).toEqual([["LS-DEC-VALUE-CHANGED", ""]]);
  });

  const mcp = { subject: subject({ id: "mcp", target: "mcp", findingSubject: "kit:mcp-server", blame: "mcp" }) };
  it("MCP: structuredContent, else the first text block parsed as JSON", () => {
    const text = (payload: unknown) => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });
    expect(judge(value(copy(WIRE)), WIRE, mcp)).toEqual([]);
    expect(judge(value({ content: [{ type: "text", text: "ok" }], structuredContent: copy(WIRE) }), WIRE, mcp)).toEqual([]);
    expect(judge(value({ content: [], structuredContent: { result: copy(WIRE) } }), WIRE, mcp)).toEqual([]);
    expect(judge(value(text(WIRE)), WIRE, mcp)).toEqual([]);
    // structuredContent wins over the text block.
    expect(pairs(judge(value({ ...text(WIRE), structuredContent: { ...copy(WIRE), status: "failed" } }), WIRE, mcp))).toEqual([["LS-DEC-VALUE-CHANGED", "/status"]]);
    expect(pairs(judge(value(text({ ...WIRE, amount: undefined })), WIRE, mcp))).toEqual([["LS-DEC-FIELD-DROPPED", "/amount"]]);
  });
});

describe("judgeDecode: int64 above 2^53", () => {
  // 2^53 + 1: no double holds it. JSON.parse gives 9007199254740992.
  const text = '{"id":"le_1","sequence":9007199254740993}';
  const ledger = { operationKey: LEDGER, text };

  it("the wire parser keeps the digits", () => {
    expect(parseWireJson(text)).toEqual({ ok: true, value: { id: "le_1", sequence: 9007199254740993n } });
    expect(parseWireJson('{"a":1,"b":1.5,"c":9007199254740992}')).toEqual({ ok: true, value: { a: 1, b: 1.5, c: 9007199254740992n } });
    expect(parseWireJson("")).toEqual({ ok: false });
    expect(parseWireJson("{")).toEqual({ ok: false });
  });

  it("a TypeScript subject that returns the rounded number changed the value", () => {
    const issues = judge(value(JSON.parse(text)), undefined, ledger);
    expect(pairs(issues)).toEqual([["LS-DEC-VALUE-CHANGED", "/sequence"]]);
    expect(issues[0]).toMatchObject({ expected: "9007199254740993", observed: "9007199254740992" });
  });
  it("the digits kept as text are the same value", () => {
    expect(judge(value({ id: "le_1", sequence: "9007199254740993" }), undefined, ledger)).toEqual([]);
  });
  it("a large integer a double holds exactly is unchanged", () => {
    expect(judge(value({ id: "le_1", sequence: 9007199254740994 }), undefined, { operationKey: LEDGER, text: '{"id":"le_1","sequence":9007199254740994}' })).toEqual([]);
  });
  it("another integer is a changed value for every target; the rounding alone is not pinned on a subject whose value crossed the worker protocol", () => {
    const python = subject({ id: "python", target: "python" });
    expect(pairs(judge(value({ id: "le_1", sequence: 9007199254740000 }), undefined, { ...ledger, subject: python }))).toEqual([["LS-DEC-VALUE-CHANGED", "/sequence"]]);
    expect(judge(value(JSON.parse(text)), undefined, { ...ledger, subject: python })).toEqual([]);
  });
});

describe("judgeDecode: errors", () => {
  const sdkError = (extra: Record<string, unknown> = {}): Outcome => ({ kind: "error", error: { className: "PayError", isSdkError: true, message: "boom sk_secret", ...extra } });

  it("a thrown error on 200: LS-DEC-THREW-ON-SUCCESS", () => {
    const issues = judge(sdkError(), WIRE);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "LS-DEC-THREW-ON-SUCCESS", kind: "threw-on-success", at: { in: "result" }, observed: "\"PayError: boom [redacted]\"" });
  });
  it("the same on a case that must not throw: LS-DEC-FORWARD-COMPAT", () => {
    expect(judge(sdkError(), { ...WIRE, brand_new: 1 }, { mustNotThrow: true }).map((issue) => [issue.code, issue.kind])).toEqual([["LS-DEC-FORWARD-COMPAT", "forward-compat"]]);
  });
  it("a swallowed 500: LS-DEC-ERROR-SWALLOWED", () => {
    const issues = judge(value({ message: "down" }), { message: "down" }, { status: 500 });
    expect(issues.map((issue) => [issue.code, issue.at.in])).toEqual([["LS-DEC-ERROR-SWALLOWED", "status"]]);
    expect(judge(value(null), { message: "gone" }, { status: 404 }).map((issue) => issue.code)).toEqual(["LS-DEC-ERROR-SWALLOWED"]);
  });
  it("an error whose status is absent or differs: LS-DEC-ERROR-STATUS-LOST", () => {
    expect(judge(sdkError(), { message: "no" }, { status: 404 }).map((issue) => [issue.code, issue.observed])).toEqual([["LS-DEC-ERROR-STATUS-LOST", "PayError with no status"]]);
    expect(judge(sdkError({ status: 500 }), { message: "no" }, { status: 404 }).map((issue) => issue.code)).toEqual(["LS-DEC-ERROR-STATUS-LOST"]);
  });
  it("an error that carries the status passes; a host failure is not a finding; a 3xx is not judged", () => {
    expect(judge(sdkError({ status: 404 }), { message: "no" }, { status: 404 })).toEqual([]);
    expect(judge({ kind: "error", error: { className: "HostTimeout", isSdkError: false, message: "host timed out" } }, WIRE)).toEqual([]);
    expect(judge({ kind: "error", error: { className: "HostTimeout", isSdkError: false, message: "host timed out" } }, { message: "no" }, { status: 500 })).toEqual([]);
    expect(judge(sdkError(), undefined, { status: 302 })).toEqual([]);
  });
  it("no response at all (a reset): nothing was decoded", () => {
    const ctx = context({ operationKey: GET });
    const last = exchange({ status: 200, json: WIRE });
    delete last.response;
    expect(judgeDecode(sdkError(), last, ctx)).toEqual([]);
    expect(judgeDecode(value(null), last, ctx)).toEqual([]);
  });
  it("raw and stream modes hand over no decoded value", () => {
    expect(judge(value({ status: 200, headers: [], body: "{}" }), WIRE, { mode: "raw" })).toEqual([]);
    expect(judge({ kind: "value", value: null, chunks: [] }, WIRE, { mode: "stream" })).toEqual([]);
  });
});

describe("judgeDecode: the case's matcher", () => {
  it("exact: the value must equal the expectation, extra keys included", () => {
    const want = { id: "pay_1", amount: 1200 };
    const exact = { decoded: { kind: "exact" as const, value: want } };
    expect(judge(value({ id: "pay_1", amount: 1200 }), WIRE, exact)).toEqual([]);
    expect(pairs(judge(value({ id: "pay_1", amount: 1200, extra: true }), WIRE, exact))).toEqual([["LS-DEC-VALUE-CHANGED", "/extra"]]);
    expect(pairs(judge(value({ id: "pay_1" }), WIRE, exact))).toEqual([["LS-DEC-FIELD-DROPPED", "/amount"]]);
    expect(pairs(judge(value({ id: "pay_2", amount: 1200 }), WIRE, exact))).toEqual([["LS-DEC-VALUE-CHANGED", "/id"]]);
  });
  it("subset: every expected member must be there; other members are free", () => {
    const subset = { decoded: { kind: "subset" as const, value: { id: "pay_1", billing_details: { country_code: "TR" } } } };
    expect(judge(value({ id: "pay_1", billing_details: { country_code: "TR", city: "Ankara" }, extra: 1 }), WIRE, subset)).toEqual([]);
    expect(pairs(judge(value({ id: "pay_1", billing_details: {} }), WIRE, subset))).toEqual([["LS-DEC-FIELD-DROPPED", "/billing_details/country_code"]]);
    // Honored also when the response map is unknown: the author wrote the value down.
    expect(pairs(judge(value({ id: "pay_2" }), WIRE, { ...subset, subject: subject({ responseMap: "unknown" }) }))).toEqual([["LS-DEC-VALUE-CHANGED", "/id"], ["LS-DEC-FIELD-DROPPED", "/billing_details"]]);
  });
  it("items: at least that many rows", () => {
    const page = { data: [{ ...WIRE, id: "pay_1" }, { ...WIRE, id: "pay_2" }], has_more: false };
    const items = (count: number) => ({ operationKey: LIST, decoded: { kind: "items" as const, count } });
    expect(judge(value(copy(page)), page, items(2))).toEqual([]);
    expect(judge(value(copy(page.data)), page, items(2))).toEqual([]);
    expect(pairs(judge(value(copy(page)), page, items(3)))).toEqual([["LS-DEC-ITEMS-DROPPED", "/data"]]);
    expect(pairs(judge(value(null), page, items(1)))).toEqual([["LS-DEC-ITEMS-DROPPED", "/data"]]);
  });
});

describe("judgeDecode: iterate over 3 recorded pages", () => {
  let rec: Recorder;
  beforeAll(async () => {
    rec = await recorder();
  });
  afterAll(async () => {
    await rec.server.close();
  });

  const row = (n: number) => ({ id: `pay_${n}`, amount: n * 100, currency: "usd", status: "pending" });
  const page = (rows: number[], next: string | null) => ({ status: 200, body: { json: { data: rows.map(row), has_more: next !== null, next_cursor: next } } });
  const script: Script = { steps: [{ match: { method: "GET", path: "/v1/payments" }, respond: [page([1, 2], "a"), page([3, 4], "b"), page([5], null)] }] };

  /** Walks the three pages over a real socket and returns what a pager would hand back. */
  async function walk(): Promise<{ window: ReturnType<typeof exchange>[]; items: unknown[] }> {
    const items: unknown[] = [];
    const records = await rec.record(script, async (baseUrl) => {
      let cursor: string | null | undefined;
      do {
        const response = await fetch(`${baseUrl}/v1/payments${cursor ? `?cursor=${cursor}` : ""}`);
        const body = (await response.json()) as { data: unknown[]; next_cursor: string | null };
        items.push(...body.data);
        cursor = body.next_cursor;
      } while (cursor);
    });
    return { window: records.map((record) => record.exchange), items };
  }
  const iterate = (parts: Partial<ContextParts> = {}) => context({ operationKey: LIST, mode: "iterate", maxAttempts: 3, ...parts });
  const run = (items: unknown[], window: ReturnType<typeof exchange>[], parts: Partial<ContextParts> = {}) => {
    const outcome: Outcome = { kind: "value", value: null, items, pages: 3 };
    const issues = judgeDecode(outcome, window[window.length - 1]!, iterate(parts), window);
    expect(judgeDecode(copy(outcome), window[window.length - 1]!, iterate(parts), copy(window))).toEqual(issues);
    return issues;
  };

  it("every row of every page, in order, raises nothing", async () => {
    const { window, items } = await walk();
    expect(window).toHaveLength(3);
    expect(items).toHaveLength(5);
    expect(run(items, window)).toEqual([]);
  });
  it("a pager that stops after the first page: LS-DEC-ITEMS-DROPPED against the rows of all three pages", async () => {
    const { window, items } = await walk();
    const issues = run(items.slice(0, 2), window);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "LS-DEC-ITEMS-DROPPED", kind: "items-dropped", at: { in: "result", pointer: "/data" }, expected: "5 items", observed: "2 items" });
    // The same without a response map: the count is still judged.
    expect(pairs(run(items.slice(0, 2), window, { subject: subject({ responseMap: "unknown" }) }))).toEqual([["LS-DEC-ITEMS-DROPPED", "/data"]]);
  });
  it("a limit the call asked for is not a dropped row", async () => {
    const { window, items } = await walk();
    expect(run(items.slice(0, 4), window, { limit: 4 })).toEqual([]);
    expect(pairs(run(items.slice(0, 3), window, { limit: 4 }))).toEqual([["LS-DEC-ITEMS-DROPPED", "/data"]]);
  });
  it("a row of the third page with another id: LS-DEC-VALUE-CHANGED on that row", async () => {
    const { window, items } = await walk();
    const returned = copy(items) as Array<Record<string, unknown>>;
    returned[4]!.id = "pay_9";
    const issues = run(returned, window);
    expect(issues.map((issue) => [issue.code, issue.kind, issue.at.pointer])).toEqual([["LS-DEC-VALUE-CHANGED", "wrong-id", "/data/4/id"]]);
    expect(issues[0]!.schemaPointer).toBe("#/components/schemas/Payment/properties/id");
  });
  it("without the window only the last page is known, so a full walk reads as fine and a short one is not caught", async () => {
    const { window, items } = await walk();
    const outcome: Outcome = { kind: "value", value: null, items: items.slice(4) };
    expect(judgeDecode(outcome, window[2]!, iterate())).toEqual([]);
  });
});

describe("judgeDecode: recorded payment classes", () => {
  let rec: Recorder;
  beforeAll(async () => {
    rec = await recorder();
  });
  afterAll(async () => {
    await rec.server.close();
  });

  it("a created payment read back with another id, and with the amount dropped", async () => {
    const created = { id: "pay_77", amount: 4999, currency: "usd", status: "pending" };
    const script: Script = { steps: [{ match: { method: "POST", path: "/v1/payments" }, respond: [{ status: 201, body: { json: created } }] }] };
    let received: Record<string, unknown> = {};
    const records = await rec.record(script, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/v1/payments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amount: 4999, currency: "usd" }) });
      received = (await response.json()) as Record<string, unknown>;
    });
    const last = records[0]!.exchange;
    const ctx = context({ operationKey: CREATE, maxAttempts: 1 });
    expect(judgeDecode({ kind: "value", value: received }, last, ctx)).toEqual([]);
    expect(judgeDecode({ kind: "value", value: { ...received, id: "pay_78" } }, last, ctx).map((issue) => [issue.code, issue.kind, issue.at.pointer])).toEqual([["LS-DEC-VALUE-CHANGED", "wrong-id", "/id"]]);
    const { amount: _amount, ...withoutAmount } = received;
    expect(judgeDecode({ kind: "value", value: withoutAmount }, last, ctx).map((issue) => [issue.code, issue.kind, issue.at.pointer])).toEqual([["LS-DEC-FIELD-DROPPED", "field-dropped", "/amount"]]);
  });
});
