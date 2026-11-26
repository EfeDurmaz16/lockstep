// The static TypeScript check: fixture declaration files read with the TypeScript compiler,
// compared with the success response schemas of test/fixtures/judge/call/pay.yaml.
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { judgeTsTypes, tsEntryOf } from "../src/judge/types-ts.js";
import type { OpBinding } from "../src/wirekit/protocol.js";
import { contract, subject } from "./fixtures/judge/call/support.js";

const DIR = resolve("test/fixtures/judge/call");
const ts = (path: string[]): OpBinding => ({ kind: "ts", path, args: [] });
const BINDINGS: Record<string, OpBinding> = {
  "POST /v1/payments": ts(["payments", "create"]),
  "GET /v1/payments": ts(["payments", "list"]),
  "GET /v1/payments/{id}": ts(["payments", "retrieve"]),
  "POST /v1/payments/{id}/capture": ts(["payments", "capture"]),
};
const at = (name: string, parts: Parameters<typeof subject>[0] = {}) => subject({ root: join(DIR, name), ...parts });
const rows = (issues: ReturnType<typeof judgeTsTypes>) => issues.map((issue) => [issue.operationKey, issue.code, issue.at.pointer]);

describe("tsEntryOf", () => {
  it("reads package.json types, else index.d.ts; nothing for a folder with no declarations", () => {
    expect(tsEntryOf(join(DIR, "ts-match"))).toEqual({ file: join(DIR, "ts-match", "dist", "index.d.ts") });
    expect(tsEntryOf(join(DIR, "ts-drift"))).toEqual({ file: join(DIR, "ts-drift", "index.d.ts") });
    expect(tsEntryOf(join(DIR, "no-such-folder"))).toBeUndefined();
  });
});

describe("judgeTsTypes", () => {
  it("declarations that match the schemas raise nothing", () => {
    expect(judgeTsTypes(at("ts-match"), BINDINGS, contract)).toEqual([]);
  });

  it("a return type that lacks a declared field and renames another raises both, and the second level is read", () => {
    const issues = judgeTsTypes(at("ts-drift"), BINDINGS, contract);
    // Document order of the operations; create and capture are not on this client, so they are not judged.
    expect(rows(issues)).toEqual([
      ["GET /v1/payments", "LS-TYPE-FIELD-MISSING", "/data/currency"],
      ["GET /v1/payments", "LS-TYPE-FIELD-MISSING", "/data/created_at"],
      ["GET /v1/payments", "LS-TYPE-FIELD-UNDECLARED", "/data/createdAt"],
      ["GET /v1/payments/{id}", "LS-TYPE-FIELD-MISSING", "/currency"],
      ["GET /v1/payments/{id}", "LS-TYPE-FIELD-MISSING", "/created_at"],
      ["GET /v1/payments/{id}", "LS-TYPE-FIELD-UNDECLARED", "/createdAt"],
      ["GET /v1/payments/{id}", "LS-TYPE-FIELD-MISSING", "/billing_details/postal_code"],
    ]);
    const missing = issues.find((issue) => issue.at.pointer === "/currency")!;
    expect(missing).toEqual({
      code: "LS-TYPE-FIELD-MISSING", kind: "type-field-missing", stage: "decode", side: "result", operationKey: "GET /v1/payments/{id}",
      at: { in: "result", name: "currency", pointer: "/currency" },
      schemaPointer: "#/components/schemas/Payment/properties/currency",
      expected: "a property \"currency\" on the return type of payments.retrieve",
      observed: "Payment has no \"currency\"",
    });
    const nested = issues.find((issue) => issue.at.pointer === "/billing_details/postal_code")!;
    expect(nested.schemaPointer).toBe("#/components/schemas/Billing/properties/postal_code");
    expect(nested.observed).toBe("Billing has no \"postal_code\"");
    // The SDK's own members (_raw, refresh()) are not reported as undeclared fields.
    expect(issues.some((issue) => issue.at.name === "_raw" || issue.at.name === "refresh")).toBe(false);
    for (const issue of issues) expect(issue.expected).not.toBe(issue.observed);
  });

  it("is pure: the same subject and contract give the same issues", () => {
    expect(judgeTsTypes(at("ts-drift"), BINDINGS, contract)).toEqual(judgeTsTypes(at("ts-drift"), BINDINGS, contract));
  });

  it("a camel-case SDK matches under key-normalized and is seven renames under identity", () => {
    const only = { "GET /v1/payments/{id}": BINDINGS["GET /v1/payments/{id}"]! };
    expect(judgeTsTypes(at("ts-camel", { responseMap: "key-normalized" }), only, contract)).toEqual([]);
    expect(rows(judgeTsTypes(at("ts-camel"), only, contract))).toEqual([
      ["GET /v1/payments/{id}", "LS-TYPE-FIELD-MISSING", "/created_at"],
      ["GET /v1/payments/{id}", "LS-TYPE-FIELD-MISSING", "/billing_details"],
      ["GET /v1/payments/{id}", "LS-TYPE-FIELD-UNDECLARED", "/billingDetails"],
      ["GET /v1/payments/{id}", "LS-TYPE-FIELD-UNDECLARED", "/createdAt"],
    ]);
  });

  it("any, unknown, void, an open record and an envelope with no name in common are not judged", () => {
    const loose = { ...BINDINGS, "GET /v1/ledger/{id}": ts(["ledger", "retrieve"]) };
    expect(judgeTsTypes(at("ts-loose"), loose, contract)).toEqual([]);
  });

  it("a subject that is not TypeScript, has no root, no declarations or no ts binding gives nothing", () => {
    expect(judgeTsTypes(at("ts-drift", { target: "python" }), BINDINGS, contract)).toEqual([]);
    expect(judgeTsTypes(subject({ root: "" }), BINDINGS, contract)).toEqual([]);
    expect(judgeTsTypes(at("no-such-folder"), BINDINGS, contract)).toEqual([]);
    expect(judgeTsTypes(at("ts-drift"), { "GET /v1/payments/{id}": { kind: "adapter" } }, contract)).toEqual([]);
    expect(judgeTsTypes(at("ts-drift"), {}, contract)).toEqual([]);
  });

  it("a binding whose path is not on the client is skipped, the others are still judged", () => {
    const issues = judgeTsTypes(at("ts-drift"), { "GET /v1/payments/{id}": BINDINGS["GET /v1/payments/{id}"]!, "POST /v1/payments": ts(["charges", "create"]) }, contract);
    expect(new Set(issues.map((issue) => issue.operationKey))).toEqual(new Set(["GET /v1/payments/{id}"]));
  });
});
