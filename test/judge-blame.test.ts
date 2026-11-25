// The blame table of DESIGN 4.6, one test per row that one exchange can decide, and the kernel
// Finding toFinding builds. Exchanges are recorded on a real socket.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { fingerprint, isFinding } from "../src/findings/index.js";
import { attribute, evidenceFor, judge, judgeExchange, toFinding } from "../src/judge/index.js";
import type { JudgeContext, RawIssue } from "../src/judge/types.js";
import type { Exchange } from "../src/wirekit/exchange.js";
import { BEARER, CONTROL, JSON_TYPE, LIVE, REPLAY, caseOf, ctxOf, json, subjectSpec, wire, type Wire } from "./fixtures/judge/wire/support.js";

const shop = openContract("test/fixtures/judge/wire/shop.yaml");
const ORDER = { id: "ord_1", total: 1200, currency: "usd" };
const CREATED = json(201, ORDER, { location: "/v1/orders/ord_1" });

let server: Wire;
beforeAll(async () => {
  server = await wire();
});
afterAll(() => server.close());

const post = (body: unknown, respond = CREATED) => server.record({ method: "POST", url: "/v1/orders", headers: [BEARER, JSON_TYPE], body: JSON.stringify(body) }, respond);
const get = (respond: Parameters<Wire["record"]>[1]) => server.record({ method: "GET", url: "/v1/orders/ord_1", headers: [BEARER] }, respond);
const POST = "POST /orders";
const GET = "GET /orders/{id}";

/** The one issue of an exchange with its attribution. */
function only(exchange: Exchange, ctx: JudgeContext, code: string): { issue: RawIssue; blame: ReturnType<typeof attribute> } {
  const issues = judgeExchange(exchange, shop, ctx).issues.filter((issue) => issue.code === code);
  expect(issues.length, code).toBe(1);
  return { issue: issues[0]!, blame: attribute(issues[0]!, ctx) };
}

describe("attribute: request side", () => {
  // currency "gbp" is outside the enum. The subject sent what it was given.
  const bad = { total: 1200, currency: "gbp" };

  it("row 1: a value the engine invented, sent unchanged, that the contract rejects is blame input, certain, and never gates", async () => {
    const ctx = ctxOf(shop, { operationKey: POST, input: { body: bad }, built: { invented: ["/body/currency"], fromExample: [], fromPool: [] } });
    const { issue, blame } = only(await post(bad), ctx, "LS-REQ-BODY-SCHEMA");
    expect(issue).toMatchObject({ wireEqualsInput: true, at: { pointer: "/body/currency" } });
    expect(blame).toMatchObject({ blame: "input", confidence: "certain", gating: false, severity: "info" });
  });

  it("row 1: the same for a value taken from a spec example, and for a whole invented body", async () => {
    const fromExample = ctxOf(shop, { operationKey: POST, input: { body: bad }, built: { invented: [], fromExample: ["/body/currency"], fromPool: [] } });
    expect(only(await post(bad), fromExample, "LS-REQ-BODY-SCHEMA").blame).toMatchObject({ blame: "input", gating: false });
    const whole = ctxOf(shop, { operationKey: POST, input: { body: bad }, built: { invented: ["/body"], fromExample: [], fromPool: [] } });
    expect(only(await post(bad), whole, "LS-REQ-BODY-SCHEMA").blame).toMatchObject({ blame: "input", gating: false });
  });

  it("row 3: the same issue on the control subject is blame lockstep, certain, and never gates", async () => {
    const ctx = ctxOf(shop, { operationKey: POST, subject: CONTROL, input: { body: bad }, built: { invented: ["/body/currency"], fromExample: [], fromPool: [] } });
    const { blame } = only(await post(bad), ctx, "LS-REQ-BODY-SCHEMA");
    expect(blame).toMatchObject({ blame: "lockstep", confidence: "certain", gating: false });
  });

  it("row 2: the subject changed the value: its own blame, certain on a deterministic target, and it gates", async () => {
    const ctx = ctxOf(shop, { operationKey: POST, input: { body: { total: 1200, currency: "usd" } }, built: { invented: ["/body/currency"], fromExample: [], fromPool: [] } });
    const { issue, blame } = only(await post(bad), ctx, "LS-REQ-BODY-SCHEMA");
    expect(issue.wireEqualsInput).toBe(false);
    expect(blame).toMatchObject({ blame: "sdk", confidence: "certain", gating: true, severity: "high" });
  });

  it("row 2: the blame is the subject's own (cli, mcp, docs), and high on a live target", async () => {
    for (const [blame, findingSubject] of [["cli", "kit:cli"], ["mcp", "kit:mcp-server"], ["docs", "docs"]] as const) {
      const ctx = ctxOf(shop, { operationKey: POST, subject: subjectSpec({ blame, findingSubject }), input: { body: { total: 1200, currency: "usd" } }, target: LIVE, control: { kind: "accepted", status: 201 } });
      expect(only(await post(bad), ctx, "LS-REQ-BODY-SCHEMA").blame).toMatchObject({ blame, confidence: "high", gating: true });
    }
  });

  it("row 2: a dropped field, a wrong route and a missing credential are the subject's", async () => {
    const input = { body: { total: 1200, currency: "usd", note: "gift" } };
    expect(only(await post({ total: 1200, currency: "usd" }), ctxOf(shop, { operationKey: POST, input }), "LS-REQ-BODY-FIELD-DROPPED").blame).toMatchObject({ blame: "sdk", gating: true });
    const lost = await server.record({ method: "GET", url: "/v1/ordrs/ord_1", headers: [BEARER] }, { status: 404 });
    expect(only(lost, ctxOf(shop, { operationKey: GET }), "LS-REQ-ROUTE").blame).toMatchObject({ blame: "sdk", confidence: "certain", gating: true });
    const bare = await server.record({ method: "GET", url: "/v1/orders/ord_1" }, json(200, ORDER));
    expect(only(bare, ctxOf(shop, { operationKey: GET }), "LS-REQ-AUTH-MISSING").blame).toMatchObject({ blame: "sdk", gating: true });
  });

  it("a subject finding does not gate on a live target when the control was rejected or not sent", async () => {
    const input = { body: { total: 1200, currency: "usd" } };
    for (const control of [{ kind: "rejected", status: 400, excerpt: "no" }, { kind: "not-sent", reason: "write-blocked" }] as const) {
      const ctx = ctxOf(shop, { operationKey: POST, input, target: LIVE, control });
      expect(only(await post(bad), ctx, "LS-REQ-BODY-SCHEMA").blame).toMatchObject({ blame: "sdk", confidence: "high", gating: false });
    }
  });

  it("last row: the subject sent unchanged a contract-breaking value the engine did not make: ambiguous, low, never gates", async () => {
    const ctx = ctxOf(shop, { operationKey: POST, input: { body: bad } });
    expect(only(await post(bad), ctx, "LS-REQ-BODY-SCHEMA").blame).toMatchObject({ blame: "ambiguous", confidence: "low", gating: false });
  });

  it("an advisory code never gates, whoever is blamed", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_1", headers: [BEARER, JSON_TYPE], body: "{}" }, json(200, ORDER));
    expect(only(exchange, ctxOf(shop, { operationKey: GET }), "LS-REQ-BODY-UNDECLARED").blame).toMatchObject({ blame: "sdk", confidence: "certain", gating: false });
  });

  it("row 8: an undeclared query key the live API accepted, sent as given: the spec is behind, medium, advisory", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_1?expand=items", headers: [BEARER] }, json(200, ORDER));
    const given = ctxOf(shop, { operationKey: GET, input: { path: { id: "ord_1" }, query: { expand: "items" } }, target: LIVE });
    expect(only(exchange, given, "LS-REQ-QUERY-UNDECLARED").blame).toMatchObject({ blame: "spec", confidence: "medium", gating: false });
    // The subject added the key on its own: its blame.
    const added = ctxOf(shop, { operationKey: GET, input: { path: { id: "ord_1" } }, target: LIVE });
    expect(only(exchange, added, "LS-REQ-QUERY-UNDECLARED").blame).toMatchObject({ blame: "sdk", confidence: "high", gating: true });
  });
});

describe("attribute: response side", () => {
  const retyped = json(200, { ...ORDER, total: "1200" });

  it("row 5: the stand-in's response breaks the contract: standin, certain, never gates", async () => {
    expect(only(await get(retyped), ctxOf(shop, { operationKey: GET }), "LS-RES-SCHEMA").blame).toMatchObject({ blame: "standin", confidence: "certain", gating: false, severity: "info" });
  });

  it("row 6: live or replay, on the control's exchange: api, high, gates", async () => {
    for (const target of [LIVE, REPLAY]) {
      expect(only(await get(retyped), ctxOf(shop, { operationKey: GET, subject: CONTROL, target }), "LS-RES-SCHEMA").blame).toMatchObject({ blame: "api", confidence: "high", gating: true, severity: "high" });
    }
  });

  it("row 6: on a subject's exchange alone it is api at medium and does not gate until the control's exchange shows it too", async () => {
    expect(only(await get(retyped), ctxOf(shop, { operationKey: GET, target: LIVE }), "LS-RES-SCHEMA").blame).toMatchObject({ blame: "api", confidence: "medium", gating: false });
  });

  it("row 8: an undeclared response field on a live target: spec, medium, advisory", async () => {
    const exchange = await get(json(200, { ...ORDER, coupon: "x" }));
    expect(only(exchange, ctxOf(shop, { operationKey: GET, subject: CONTROL, target: LIVE }), "LS-RES-FIELD-UNDECLARED").blame).toMatchObject({ blame: "spec", confidence: "medium", gating: false });
  });

  it("the live status rules: a missing route is the API's on the control's exchange", async () => {
    const built = { invented: [], fromExample: [], fromPool: ["/path/id"] };
    const { blame } = only(await get({ status: 404 }), ctxOf(shop, { operationKey: GET, subject: CONTROL, target: LIVE, built }), "LS-API-ROUTE-MISSING");
    expect(blame).toMatchObject({ blame: "api", confidence: "high", gating: true, severity: "critical" });
  });

  it("last row: the API accepted the control and refused the subject on the same route: two rules disagree, ambiguous, low", async () => {
    const built = { invented: [], fromExample: [], fromPool: ["/path/id"] };
    const { blame } = only(await get({ status: 404 }), ctxOf(shop, { operationKey: GET, target: LIVE, built, control: { kind: "accepted", status: 200 } }), "LS-API-ROUTE-MISSING");
    expect(blame).toMatchObject({ blame: "ambiguous", confidence: "low", gating: false });
  });

  it("row 9: the contract-valid control request rejected on live: ambiguous at medium once, api at high when it repeats with a second seed", async () => {
    const body = { total: 1200, currency: "usd" };
    const rejected = json(400, { error: "currency not enabled" });
    const once = ctxOf(shop, { operationKey: POST, subject: CONTROL, input: { body }, target: LIVE, control: { kind: "rejected", status: 400, excerpt: "currency not enabled" } });
    expect(only(await post(body, rejected), once, "LS-API-REJECTS-VALID").blame).toMatchObject({ blame: "ambiguous", confidence: "medium", gating: false });
    const twice = ctxOf(shop, { operationKey: POST, subject: CONTROL, input: { body }, target: LIVE, control: { kind: "rejected", status: 400, excerpt: "currency not enabled", repeated: true } });
    expect(only(await post(body, rejected), twice, "LS-API-REJECTS-VALID").blame).toMatchObject({ blame: "api", confidence: "high", gating: true });
  });
});

describe("attribute: rows that are decided by the code or the stage", () => {
  const ctx = ctxOf(shop, { operationKey: GET });
  const issue = (over: Partial<RawIssue> & Pick<RawIssue, "code">): RawIssue => ({ kind: "k", stage: "decode", side: "result", operationKey: GET, at: { in: "result" }, ...over });

  it("row 10: a decode or attempts issue is the subject's: certain on a deterministic target, high on live, medium when the response map is not the identity", () => {
    expect(attribute(issue({ code: "LS-DEC-FIELD-DROPPED" }), ctx)).toMatchObject({ blame: "sdk", confidence: "certain", gating: true });
    expect(attribute(issue({ code: "LS-ATT-UNSAFE-REPEATED", stage: "attempts", side: "request", at: { in: "attempts" } }), ctx)).toMatchObject({ blame: "sdk", confidence: "certain", gating: true, severity: "critical" });
    expect(attribute(issue({ code: "LS-DEC-FIELD-DROPPED" }), { ...ctx, target: LIVE })).toMatchObject({ blame: "sdk", confidence: "high", gating: true });
    const normalized = { ...ctx, subject: subjectSpec({ capabilities: { ...ctx.subject.capabilities, responseMap: "key-normalized" as const } }) };
    expect(attribute(issue({ code: "LS-DEC-FIELD-DROPPED" }), normalized)).toMatchObject({ blame: "sdk", confidence: "medium", gating: false });
    expect(attribute(issue({ code: "LS-ATT-NO-RETRY", stage: "attempts", side: "request" }), ctx)).toMatchObject({ blame: "sdk", gating: false });
  });

  it("row 10, unknown response map: an empty result and dropped rows keep full confidence; anything read by the wire's keys stays at medium", () => {
    const unknown = { ...ctx, subject: subjectSpec({ capabilities: { ...ctx.subject.capabilities, responseMap: "unknown" as const } }) };
    expect(attribute(issue({ code: "LS-DEC-EMPTY-RESULT" }), unknown)).toMatchObject({ blame: "sdk", confidence: "certain", gating: true });
    expect(attribute(issue({ code: "LS-DEC-ITEMS-DROPPED" }), { ...unknown, target: LIVE })).toMatchObject({ blame: "sdk", confidence: "high", gating: true });
    // Rows looked up in the returned value under the wire's key: the map decides, so it does not gate.
    expect(attribute(issue({ code: "LS-DEC-ITEMS-DROPPED", responseMap: "unknown" }), unknown)).toMatchObject({ confidence: "medium", gating: false });
    expect(attribute(issue({ code: "LS-DEC-VALUE-CHANGED" }), unknown)).toMatchObject({ confidence: "medium", gating: false });
    expect(attribute(issue({ code: "LS-DEC-ERROR-STATUS-LOST" }), unknown)).toMatchObject({ confidence: "medium", gating: false });
    // A key-normalized subject is unchanged: every decode issue is held at medium.
    const normalized = { ...ctx, subject: subjectSpec({ capabilities: { ...ctx.subject.capabilities, responseMap: "key-normalized" as const } }) };
    expect(attribute(issue({ code: "LS-DEC-EMPTY-RESULT" }), normalized)).toMatchObject({ confidence: "medium", gating: false });
  });

  it("row 11: a subject that does not load is its own blame, certain, and gates", () => {
    expect(attribute(issue({ code: "LS-KIT-COMPILE", stage: "route", at: { in: "route" } }), ctx)).toMatchObject({ blame: "sdk", confidence: "certain", gating: true, severity: "critical" });
  });

  it("row 4: a construct the kit's input type cannot express: the subject's, high, advisory", () => {
    expect(attribute(issue({ code: "LS-KIT-CONSTRUCT-DROPPED", stage: "body", side: "request" }), ctx)).toMatchObject({ blame: "sdk", confidence: "high", gating: false });
  });

  it("the spec and engine notes of DESIGN 4.1 and the not-judged kind", () => {
    expect(attribute(issue({ code: "LS-SPEC-KEYWORD-NOT-JUDGED" }), ctx)).toMatchObject({ blame: "lockstep", gating: false });
    expect(attribute(issue({ code: "LS-SPEC-EXAMPLE-INVALID" }), ctx)).toMatchObject({ blame: "spec", confidence: "high", gating: false });
    expect(attribute(issue({ code: "LS-KIT-NOT-JUDGED" }), ctx)).toMatchObject({ blame: "input", gating: false });
  });

  it("a code that is not in the table never gates", () => {
    expect(attribute(issue({ code: "LS-DEC-SOMETHING-NEW" }), ctx)).toMatchObject({ blame: "sdk", gating: false, severity: "medium" });
  });
});

describe("toFinding: the kernel Finding with its proof", () => {
  const body = { total: 1200, currency: "usd", note: "gift" };
  const input = { path: {}, query: {}, headers: {}, cookies: {}, body };
  const wanted = caseOf(POST, input, { method: "POST", path: "/v1/orders", body: { mediaType: "application/json", json: body } }, { id: "POST /orders#encoding:it's", seed: 41 });

  it("one executed-wire item for the exchange, one declared item for the spec pointer, and a repro", async () => {
    const exchange = await post({ ...body, total: "1200" });
    const ctx = ctxOf(shop, { operationKey: POST, input, case: wanted });
    const finding = judge(exchange, shop, ctx).find((row) => row.code === "LS-REQ-BODY-SCHEMA")!;
    expect(isFinding(finding)).toBe(true);
    expect(finding).toMatchObject({
      code: "LS-REQ-BODY-SCHEMA",
      tool: "check",
      kind: "body-schema",
      blame: "sdk",
      subject: "sdk:typescript",
      operationKey: POST,
      severity: "high",
      confidence: "certain",
      evidenceClass: "declared",
      anchors: ["schema:#/components/schemas/NewOrder/properties/total/type", "keyword:type"],
      repro: { command: `lockstep replay 'POST /orders#encoding:it'\\''s' --subject ts`, seed: 41 },
    });
    expect(finding.evidence).toEqual([
      { class: "executed-wire", source: "sdk:typescript", exchange: exchange.seq, excerpt: 'POST /v1/orders body {"total":"1200","currency":"usd","note":"gift"}' },
      { class: "declared", source: "spec", file: expect.stringMatching(/shop\.yaml$/), anchor: "#/components/schemas/NewOrder/properties/total/type" },
    ]);
    expect(finding.claim).toBe('Request body breaks the declared schema on POST /orders (at /body/total): expected type integer, observed string "1200" [type at #/components/schemas/NewOrder/properties/total/type].');
    expect(finding.repro!.curl).toBe(`curl -X POST "$LOCKSTEP_BASE_ORIGIN"/v1/orders -H 'authorization: Bearer '"$LOCKSTEP_TOKEN" -H 'content-type: application/json' --data-raw '{"total":1200,"currency":"usd","note":"gift"}'`);
    expect(finding.fix!.summary).toContain("SDK");
    expect(finding.fingerprint).toBe(fingerprint(finding));
  });

  it("an excerpt is redacted through ctx.redact and is at most 240 characters", async () => {
    const long = { ...body, note: `judge-test-token ${"n".repeat(400)}` };
    const exchange = await post(long);
    const ctx = ctxOf(shop, { operationKey: POST, input: { ...input, body: long } });
    const findings = judge(exchange, shop, ctx);
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      for (const row of finding.evidence) expect((row.excerpt ?? "").length).toBeLessThanOrEqual(240);
      expect(JSON.stringify(finding)).not.toContain("judge-test-token");
    }
    expect(findings[0]!.evidence[0]!.excerpt).toContain("[secret]");
    // toFinding redacts and cuts evidence it is handed, too.
    const issue = judgeExchange(exchange, shop, ctx).issues[0]!;
    const own = evidenceFor(issue, [exchange], ctx)[0]!.excerpt!;
    expect([own.length, own.endsWith("..."), own.includes("judge-test-token")]).toEqual([240, true, false]);
    const handed = toFinding(issue, attribute(issue, ctx), ctx, [{ class: "executed-result", source: "sdk:typescript", excerpt: `judge-test-token ${"x".repeat(500)}` }]);
    expect(handed.evidence[0]!.excerpt).toMatch(/^\[secret\] x+\.\.\.$/);
    expect(handed.evidence[0]!.excerpt!.length).toBe(240);
    expect(handed.evidenceClass).toBe("executed-result");
  });

  it("a credential header and a query credential are never quoted, even when redact knows nothing", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_1", headers: [["authorization", "Token raw-secret-1"]] }, json(200, ORDER));
    const ctx = { ...ctxOf(shop, { operationKey: GET }), redact: (text: string) => text };
    const findings = judge(exchange, shop, ctx);
    expect(findings.map((finding) => finding.code)).toEqual(["LS-REQ-AUTH-PLACEMENT"]);
    expect(JSON.stringify(findings)).not.toContain("raw-secret-1");
    expect(findings[0]!.evidence[0]!.excerpt).toBe("GET /v1/orders/ord_1 authorization: [redacted]");
  });

  it("api and spec blame put the finding on the api or the spec, so six subjects give one finding", async () => {
    const exchange = await get(json(200, { ...ORDER, total: "1200", coupon: "x" }));
    const fromControl = judge(exchange, shop, ctxOf(shop, { operationKey: GET, subject: CONTROL, target: LIVE }));
    const fromCli = judge(exchange, shop, ctxOf(shop, { operationKey: GET, subject: subjectSpec({ id: "cli", blame: "cli", findingSubject: "kit:cli" }), target: LIVE }));
    expect(fromControl.map((finding) => [finding.code, finding.blame, finding.subject])).toEqual([
      ["LS-RES-SCHEMA", "api", "api"],
      ["LS-RES-FIELD-UNDECLARED", "spec", "spec"],
    ]);
    expect(fromCli.map((finding) => finding.fingerprint)).toEqual(fromControl.map((finding) => finding.fingerprint));
    // The wire proof still names who sent the request.
    expect(fromCli[0]!.evidence[0]).toMatchObject({ class: "executed-wire", source: "kit:cli" });
    expect(fromCli[0]!.evidence[0]!.excerpt).toBe('GET /v1/orders/ord_1 -> HTTP 200 application/json {"id":"ord_1","total":"1200","currency":"usd","coupon":"x"}');
  });

  it("a finding with no case has no repro, and one off any route has no operation key", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/nowhere", headers: [BEARER] }, { status: 404 });
    const [finding] = judge(exchange, shop, ctxOf(shop, { operationKey: "README.md:70", subject: subjectSpec({ id: "docs", target: "docs", blame: "docs", findingSubject: "docs" }) }));
    expect(finding).toMatchObject({ code: "LS-REQ-ROUTE", blame: "docs", subject: "docs" });
    expect([finding!.repro, finding!.operationKey]).toEqual([undefined, undefined]);
    expect(finding!.claim).toBe("Request went to a path the spec does not declare: expected a path the spec declares, observed GET /v1/nowhere.");
  });

  it("no claim states the same value as expected and observed (row CS-07)", async () => {
    const exchanges = [await post({ total: "12", currency: "gbp", extra: 1 }, json(201, { id: 5 })), await get(json(200, { total: 1.5 }))];
    const findings = [...judge(exchanges[0]!, shop, ctxOf(shop, { operationKey: POST })), ...judge(exchanges[1]!, shop, ctxOf(shop, { operationKey: GET }))];
    expect(findings.length).toBeGreaterThan(5);
    for (const finding of findings) {
      const found = /expected (.+?), observed (.+?)(?: \[|\.$)/.exec(finding.claim);
      if (found) expect(found[1], finding.claim).not.toBe(found[2]);
    }
  });

  it("evidenceFor keeps to the issue's own exchange", async () => {
    const first = await get(json(200, ORDER));
    const second = await get(json(200, { ...ORDER, total: "x" }));
    const ctx = ctxOf(shop, { operationKey: GET });
    const issue = judgeExchange(second, shop, ctx).issues[0]!;
    expect(evidenceFor(issue, [first, second], ctx).filter((row) => row.class === "executed-wire").map((row) => row.exchange)).toEqual([second.seq]);
  });
});

describe("import rule of src/judge", () => {
  const dir = "src/judge";
  const files = readdirSync(dir).filter((name) => name.endsWith(".ts"));
  const KERNEL = /^\.\.\/(wirekit|findings|match|stats|suppress)\/[a-z-]+\.js$/;
  const TYPES_ONLY = /^\.\.\/(cases|subjects|targets|engine)\/types\.js$/;
  // src/source holds the JSON and pointer helpers every folder shares; src/graph is read for types only.
  const SHARED = /^\.\.\/(contract\/[a-z-]+|source\/(json|pointers|document)|surface\/manifest|graph\/types)\.js$/;

  it("imports only src/contract, kernel folders, shared helpers and the types.ts of cases, subjects, targets and engine", () => {
    for (const file of files) {
      const text = readFileSync(join(dir, file), "utf8");
      for (const found of text.matchAll(/^(import|export)\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gm)) {
        const specifier = found[3]!;
        const where = `${file}: ${specifier}`;
        if (specifier.startsWith("node:") || specifier === "typescript" || specifier.startsWith("./")) continue;
        expect(KERNEL.test(specifier) || TYPES_ONLY.test(specifier) || SHARED.test(specifier), where).toBe(true);
        // From the folders above the judge, and from the graph, only types come in.
        if (TYPES_ONLY.test(specifier) || specifier === "../graph/types.js") expect(found[2] !== undefined || /^import\s+\{\s*(type\s+\w+\s*,?\s*)+\}/.test(found[0]), where).toBe(true);
      }
    }
  });

  it("the request and response judge and blame read no file, no clock and no environment", () => {
    for (const file of ["request.ts", "response.ts", "blame.ts", "codes.ts", "index.ts"]) {
      const specifiers = [...readFileSync(join(dir, file), "utf8").matchAll(/from\s+["'](node:[^"']+)["']/g)].map((found) => found[1]);
      expect(specifiers.filter((specifier) => specifier !== "node:crypto" && specifier !== "node:util"), file).toEqual([]);
    }
  });
});
