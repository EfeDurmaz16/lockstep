import { describe, expect, it } from "vitest";
import { confidenceFor, displayPolicy, displayValue, judge, renderCause, type Difference } from "../src/audit-difference.js";
import { createAuditNormalizer, idShape, timestampFormat, timestampMs } from "../src/audit-normalize.js";
import { compare, type Observation } from "../src/harness.js";

const http = (value: unknown): Observation => ({
  surface: "http", step: "get", stepId: "s1", operationId: "op", ok: true, status: 200, value,
  request: { method: "GET", url: "http://127.0.0.1/things/1", headers: { accept: "application/json" } },
});
const client = (value: unknown): Observation => ({
  surface: "ts", step: "get", stepId: "s1", operationId: "op", ok: true, status: 200, value, label: "sdk", clientId: "sdk",
  request: { method: "GET", url: "http://127.0.0.1/things/1", headers: { accept: "application/json" } },
  wire: [{ method: "GET", url: "http://127.0.0.1/things/1", requestHeaders: { accept: "application/json" }, status: 200, responseHeaders: {}, responseBody: value, ms: 1 }],
});

describe("cause line display policy", () => {
  it("prints short tokens, numbers, booleans and null as they are", () => {
    expect(displayValue("paid", "status")).toBe("\"paid\"");
    expect(displayValue("email_8", "id")).toBe("\"email_8\"");
    expect(displayValue(1200, "total")).toBe("1200");
    expect(displayValue(false, "has_more")).toBe("false");
    expect(displayValue(null, "phone")).toBe("null");
    expect(displayValue(undefined, "phone")).toBe("missing");
  });

  it("never prints a value under a credential-like field name", () => {
    for (const field of ["api_key", "client_secret", "session_token", "x-api-key", "password", "authorization"]) {
      expect(displayValue("short", field)).toBe("[REDACTED]");
    }
  });

  it("never prints a field the audit config names in redactExtraKeys", () => {
    expect(displayValue("ada", "nickname", displayPolicy(["NickName"]))).toBe("[REDACTED]");
  });

  it("never prints a known secret pattern or this run's token", () => {
    expect(displayValue("sk_live_abcdefgh12345678", "note")).toBe("[REDACTED]");
    expect(displayValue("v-run-token-7-x", "note", displayPolicy([], ["run-token-7"]))).toBe("[REDACTED]");
  });

  it("prints long opaque strings, emails and free text as their shape", () => {
    expect(displayValue("a3f9c2d17b8e4f6a9c0d2e4f6a8b0c1d", "fingerprint")).toBe("<string, 32 chars>");
    expect(displayValue("grace@example.com", "email")).toBe("<string, 17 chars>");
    expect(displayValue("hello there", "subject")).toBe("<string, 11 chars>");
  });

  it("prints personal data as its shape: card, phone and SSN digits, personal field names, URLs, IPs", () => {
    expect(displayValue("4242424242424242", "ref")).toBe("<string, 16 chars>");
    expect(displayValue(4242424242424242, "pan_ref")).toBe("<number, 16 digits>");
    expect(displayValue("123-45-6789", "ref")).toBe("<string, 11 chars>");
    expect(displayValue("+1 (415) 555-1234", "contact")).toBe("<string, 17 chars>");
    expect(displayValue("Alice", "first_name")).toBe("<string, 5 chars>");
    expect(displayValue("493021", "code")).toBe("<string, 6 chars>");
    expect(displayValue(4930, "postalCode")).toBe("<number, 4 digits>");
    expect(displayValue("1 Main St", "address")).toBe("<string, 9 chars>");
    expect(displayValue("https://hooks.x.test/T0/B0/secretpath", "target")).toBe("<string, 37 chars>");
    expect(displayValue("10.0.0.1", "origin")).toBe("<string, 8 chars>");
    expect(displayValue(true, "phone_verified")).toBe("true");
  });

  it("still prints ids, enum words, small numbers and timestamps", () => {
    expect(displayValue("cus_2", "customer_id")).toBe("\"cus_2\"");
    expect(displayValue("card_declined", "decline")).toBe("\"card_declined\"");
    expect(displayValue(12345678, "count")).toBe("12345678");
    expect(displayValue(1700000000, "created_at")).toBe("1700000000");
    expect(displayValue(1700000000, "total")).toBe("<number, 10 digits>");
    expect(displayValue("2026-11-17T10:00:00Z", "created_at")).toBe("\"2026-11-17T10:00:00Z\"");
    expect(displayValue("2026-11-17", "due_date")).toBe("\"2026-11-17\"");
  });

  it("keeps a credential-named response field out of the cause line end to end", () => {
    const report = compare([http({ session_token: "abc123" })], [client({ session_token: "def456" })], {}, [], undefined,
      createAuditNormalizer());
    expect(report.mismatches[0]?.cause).toBe("$.session_token: HTTP [REDACTED], client [REDACTED]");
    expect(JSON.stringify(report)).not.toMatch(/abc123|def456/);
  });
});

describe("lead difference", () => {
  it("leads a request body finding with the changed value, not an extra key", () => {
    const post = (body: unknown): Observation["request"] => ({ method: "POST", url: "http://127.0.0.1/things", headers: { "content-type": "application/json" }, body });
    const oracle: Observation = { ...http({ ok: true }), request: post({ amount: 100 }) };
    const sdk: Observation = { ...client({ ok: true }), request: post({ amount: 1, extra: true }), wire: [] };
    const report = compare([oracle], [sdk], {}, [], undefined, createAuditNormalizer());
    expect(report.mismatches.map((row) => row.cause)).toEqual(["request body $.amount: HTTP 100, client 1"]);
  });
});

describe("request compare", () => {
  const post = (body: unknown, headers: Record<string, string> = {}, url = "https://api.x.test/things") => ({
    method: "POST", url, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body }),
  });
  const pair = (httpBody: unknown, wire: ReturnType<typeof post>): [Observation, Observation] => [
    { ...http({ ok: true }), request: post(httpBody) },
    { ...client({ ok: true }), request: post(httpBody), wire: [{ method: wire.method, url: wire.url, requestHeaders: wire.headers, requestBody: wire.body, status: 200, responseHeaders: {}, responseBody: { ok: true }, ms: 1 }] },
  ];
  const audit = ([oracle, sdk]: [Observation, Observation]) => compare([oracle], [sdk], {}, [], undefined, createAuditNormalizer());

  it("reports a body HTTP sent that the client never put on the wire", () => {
    const report = audit(pair({ name: "a", amount: 5 }, post(undefined)));
    expect(report.mismatches.map((row) => [row.severity, row.cause])).toEqual([["high", "request body: HTTP object(2 fields), client none"]]);
  });

  it("does not guess when the wire saw a body length it could not read", () => {
    expect(audit(pair({ name: "a" }, post(undefined, { "content-length": "12" }))).mismatches).toEqual([]);
  });

  it("reports a client that calls another host than the one HTTP called", () => {
    const report = audit(pair({ name: "a" }, post({ name: "a" }, {}, "https://evil.test/things")));
    expect(report.mismatches.map((row) => [row.severity, row.cause])).toEqual([["critical", "request origin: HTTP https://api.x.test, client https://evil.test"]]);
  });
});

describe("renamed fields", () => {
  it("calls a field renamed only when its value moved unchanged", () => {
    const moved = compare([http({ status: "draft" })], [client({ state: "draft" })], {}, [], undefined, createAuditNormalizer());
    expect(moved.mismatches.map((row) => row.cause)).toEqual(["$.status renamed to $.state, value \"draft\" on both sides"]);
    const unrelated = compare([http({ email: "a@b.co" })], [client({ raw: 1 })], {}, [], undefined, createAuditNormalizer());
    expect(unrelated.mismatches.map((row) => [row.severity, row.cause])).toEqual([["high", "$.email: HTTP <string, 6 chars>, client missing"]]);
    expect(unrelated.mismatches[0]?.differences?.map((row) => `${row.kind} ${row.path}`)).toEqual(["value.missing $.email", "value.extra $.raw"]);
  });
});

describe("write timestamp window", () => {
  const write = (created_at: string, surface: "http" | "ts"): Observation => {
    const base = surface === "http" ? http({ id: "t_1", created_at }) : client({ id: "t_1", created_at });
    return { ...base, request: { ...base.request!, method: "POST", body: { name: "a" } }, ...(surface === "ts" ? { wire: [] } : {}) };
  };

  it("waives a gap inside the measured run span and reports one outside it", () => {
    const oracle = [write("2026-11-17T10:00:00Z", "http")];
    const sdk = [write("2026-11-17T10:01:00Z", "ts")];
    const unmeasured = compare(oracle, sdk, {}, [], undefined, createAuditNormalizer());
    expect(unmeasured.mismatches).toEqual([]);
    expect(unmeasured.normalization?.map((row) => row.rule)).toContain("volatile.write-timestamp");
    const measured = compare(oracle, sdk, {}, [], undefined, createAuditNormalizer({ runSpanMs: { sdk: 1_000 } }));
    expect(measured.mismatches.map((row) => row.cause)).toEqual(["$.created_at: HTTP \"2026-11-17T10:00:00Z\", client \"2026-11-17T10:01:00Z\""]);
  });

  it("reads epoch seconds, epoch milliseconds and date-times, never a date alone", () => {
    expect(timestampMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(timestampMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(timestampMs("2026-11-17T02:12:01.123456Z")).toBe(Date.parse("2026-11-17T02:12:01.123Z"));
    expect(timestampMs("2026-11-17")).toBeUndefined();
  });
});

describe("minted id on a POST", () => {
  const created = (value: unknown, surface: "http" | "ts"): Observation => {
    const base = surface === "http" ? http(value) : client(value);
    return { ...base, request: { ...base.request!, method: "POST", body: { name: "a" } }, ...(surface === "ts" ? { wire: [] } : {}) };
  };

  it("waives the id the scenario captures from an envelope", () => {
    const oracle = [created({ data: { id: "thing_1" } }, "http")];
    const sdk = [created({ data: { id: "thing_2" } }, "ts")];
    expect(compare(oracle, sdk, {}, [], undefined, createAuditNormalizer()).mismatches.map((row) => row.cause))
      .toEqual(["$.data.id: HTTP \"thing_1\", client \"thing_2\""]);
    const captured = compare(oracle, sdk, {}, [], undefined, createAuditNormalizer({ capturePaths: { s1: ["data.id"] } }));
    expect(captured.mismatches).toEqual([]);
    expect(captured.normalization?.map((row) => `${row.rule} ${row.path}`)).toEqual(["volatile.minted-id $.data.id"]);
  });

  it("reports a foreign key that differs at medium confidence, because each side wrote", () => {
    const report = compare([created({ id: 1, author_id: 7 }, "http")], [created({ id: 2, author_id: 99 }, "ts")], {}, [], undefined, createAuditNormalizer());
    expect(report.mismatches.map((row) => [row.cause, row.confidence])).toEqual([["$.author_id: HTTP 7, client 99", "medium"]]);
    expect(report.mismatches[0]?.confidenceReasons?.join(" ")).toMatch(/each wrote in this step/);
  });
});

describe("id and timestamp shapes", () => {
  it("treats a growing counter as one shape and a different prefix as another", () => {
    expect(idShape("email_9")).toBe(idShape("email_10"));
    expect(idShape("email_9")).not.toBe(idShape("order_9"));
    expect(idShape("3f2a1b9c-1d2e-4f3a-9b8c-7d6e5f4a3b2c")).toBe("uuid");
    expect(idShape("")).toBeUndefined();
    expect(idShape(8)).toBe(idShape(9));
    expect(idShape(0)).toBeUndefined();
    expect(idShape(-1)).toBeUndefined();
  });

  it("keeps timestamp zone style and unit in the format", () => {
    expect(timestampFormat("2026-11-17T02:12:01.12Z")).toBe(timestampFormat("2026-11-17T02:12:01.123Z"));
    expect(timestampFormat("2026-11-17T02:12:01Z")).not.toBe(timestampFormat("2026-11-17T02:12:01+03:00"));
    expect(timestampFormat(1763345521)).not.toBe(timestampFormat(1763345521000));
    expect(timestampFormat("paid")).toBeUndefined();
  });
});

describe("severity by buyer impact", () => {
  const at = (kind: Difference["kind"], extra: Partial<Difference> = {}): Difference => ({ kind, path: "$.x", http: "1", client: "2", ...extra });

  it("rates data loss and wrong values high or worse, cosmetic differences low", () => {
    expect(judge(at("value.nulled")).severity).toBe("critical");
    expect(judge(at("value.missing")).severity).toBe("high");
    expect(judge(at("value.changed")).severity).toBe("high");
    expect(judge(at("value.length")).severity).toBe("high");
    expect(judge(at("value.extra")).severity).toBe("low");
    expect(judge(at("value.envelope")).severity).toBe("informational");
    expect(judge(at("outcome.status")).severity).toBe("medium");
  });

  it("rates a wrong path critical only when the call broke", () => {
    expect(judge(at("request.path", { clientOk: false, clientStatus: 404 })).severity).toBe("critical");
    expect(judge(at("request.path", { clientOk: true, clientStatus: 200 })).severity).toBe("high");
  });

  it("names the path and both sides in every value cause", () => {
    expect(renderCause(at("value.changed", { path: "$.status", http: "\"paid\"", client: "\"pending\"" })))
      .toBe("$.status: HTTP \"paid\", client \"pending\"");
    expect(renderCause(at("request.query", { path: "request.query.cursor", http: "\"2\"", client: "missing" })))
      .toBe("request query cursor: HTTP \"2\", client missing");
  });
});

describe("confidence", () => {
  const value: Difference = { kind: "value.changed", path: "$.x", http: "1", client: "2" };
  const path: Difference = { kind: "request.path", path: "request.path", http: "/a", client: "/b" };

  it("is high with wire evidence and no earlier write", () => {
    expect(confidenceFor(path, { clientRequest: "wire", wroteBefore: false, harness: false }).level).toBe("high");
    expect(confidenceFor(value, { clientRequest: "wire", wroteBefore: false, harness: false }).level).toBe("high");
  });

  it("drops to medium when the scenario wrote before a response difference", () => {
    const verdict = confidenceFor(value, { clientRequest: "wire", wroteBefore: true, harness: false });
    expect(verdict.level).toBe("medium");
    expect(verdict.reasons.join(" ")).toMatch(/different server state/);
  });

  it("drops to low when no client request was recorded or the harness failed", () => {
    expect(confidenceFor(path, { clientRequest: "planned", wroteBefore: false, harness: false }).level).toBe("low");
    expect(confidenceFor(value, { clientRequest: "wire", wroteBefore: false, harness: true }).level).toBe("low");
  });
});
