import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classify, classifyApi, CLOSED_ROLES, formatClassify, TRAIN_ROLE_EVIDENCE } from "../src/semantic-classify.js";
import { nameOperation, scoreNamedPairs } from "../src/client/names/overlay.js";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import type { SemanticPair } from "../src/semantic.js";

describe("S2 role pass", () => {
  it("keeps a closed list derived from train evidence", () => {
    expect([...CLOSED_ROLES]).toEqual(["list", "get", "create", "update", "delete", "action"]);
    expect(TRAIN_ROLE_EVIDENCE.list.train).toBeGreaterThan(30);
    expect("search" in TRAIN_ROLE_EVIDENCE).toBe(false);
  });

  it("classifies collection GET as list and item GET as get", () => {
    expect(classify({ method: "get", path: "/v1/customers", kind: "list", id: "GetCustomers" })).toMatchObject({
      role: "list",
      entity: "customers",
      residual: false,
    });
    expect(classify({ method: "get", path: "/v1/customers/{id}", kind: "get", id: "GetCustomer" })).toMatchObject({
      role: "get",
      entity: "customers",
    });
  });

  it("classifies a nested POST verb as action with parent and entity", () => {
    const row = classify({
      method: "post",
      path: "/v1/test_helpers/customers/{id}/fund_cash_balance",
      kind: "create",
      id: "Fund",
    });
    expect(row).toMatchObject({ role: "action", entity: "customers", parent: "test_helpers", action: "fund_cash_balance" });
  });

  it("classifies dotted RPC paths from the last segment", () => {
    expect(classify({ method: "post", path: "/admin.apps.approve", kind: "create", id: "admin.apps.approve" })).toMatchObject({
      role: "action",
      entity: "apps",
      parent: "admin",
      action: "approve",
    });
    expect(classify({ method: "get", path: "/users.info", kind: "list", id: "users.info" })).toMatchObject({
      role: "get",
      entity: "users",
    });
  });

  it("prints a residual and names Harbor ops", () => {
    const ir = parseOpenApi("harbor", readFileSync("examples/harbor/openapi.yaml", "utf8"));
    const report = classifyApi(ir);
    expect(report.operations).toBeGreaterThan(0);
    expect(formatClassify(report)).toContain("residual");
    const listed = nameOperation({ method: "get", path: "/v1/customers", kind: "list", id: "customers:list" });
    expect(listed).toEqual(expect.objectContaining({ resource: "customers", method: "list" }));
  });
});

describe("S3 naming policy", () => {
  it("uses create/get/list from train, not HTTP verbs or retrieve", () => {
    expect(nameOperation({ method: "post", path: "/v1/customers", kind: "create", id: "x" }).method).toBe("create");
    expect(nameOperation({ method: "get", path: "/v1/customers/{id}", kind: "get", id: "x" }).method).toBe("get");
    expect(nameOperation({ method: "get", path: "/v1/customers/{id}", kind: "get", id: "x" }).method).not.toBe("retrieve");
  });

  it("names a trailing verb without query-string leftovers", () => {
    const named = nameOperation({
      method: "post",
      path: "/v1/environments/{environment_id}/work/{work_id}/ack?beta=true",
      kind: "create",
      id: "beta_acknowledge_work_v1_environments__environment_id__work__work_id__ack_post",
    });
    expect(named.method).toBe("ack");
    expect(named.method).not.toBe("ackBetaTrue");
    expect(named.resource).toBe("environmentsWork");
  });

  it("joins nested resources and names the trailing verb", () => {
    const named = nameOperation({
      method: "post",
      path: "/v1/test_helpers/customers/{id}/fund_cash_balance",
      kind: "create",
      id: "x",
    });
    expect(named.resource).toBe("testHelpersCustomers");
    expect(named.method).toBe("fundCashBalance");
  });

  it("obeys a frozen naming overlay", () => {
    const named = nameOperation(
      { method: "get", path: "/v1/customers/{id}", kind: "get", id: "GetCustomersCustomer" },
      { methods: { "GET /v1/customers/{id}": "retrieve" } },
    );
    expect(named.method).toBe("retrieve");
  });

  it("omits operationId from method docs", () => {
    // The native kit's method docs are the summary and the route; the authored call examples live in the docs
    // group's README and api.md (test/kit-docs*.test.ts), not in JSDoc @example blocks.
    const ir = parseOpenApi("harbor", readFileSync("examples/harbor/openapi.yaml", "utf8"));
    const files = generateSurfaces(ir).files;
    for (const [path, text] of Object.entries(files).filter(([name]) => name.startsWith("sdk/resources/") || name === "sdk/client.ts")) {
      expect(text, path).not.toMatch(/operationId:/);
    }
  });

  it("generates identical bytes twice and applies a naming overlay", () => {
    const ir = parseOpenApi("harbor", readFileSync("examples/harbor/openapi.yaml", "utf8"));
    const a = generateSurfaces(ir).files;
    const b = generateSurfaces(ir).files;
    expect(b).toEqual(a);
    // The overlay names Harbor's real route; the surface contract says where the method is in every language.
    const over = generateSurfaces(ir, { naming: { methods: { "GET /v1/customers/{id}": "retrieve" } } }).files;
    const tsPath = (files: Record<string, string>) =>
      (JSON.parse(files["surface-contract.json"] ?? "{}") as { operations: Array<{ key: string; names: Record<string, { path: string[] }> }> }).operations.find((op) => op.key === "GET /v1/customers/{id}")?.names;
    expect(tsPath(a)?.ts?.path).toEqual(["customers", "get"]);
    expect(tsPath(over)?.ts?.path).toEqual(["customers", "retrieve"]);
    expect(tsPath(over)?.python?.path).toEqual(["customers", "retrieve"]);
    const named = nameOperation(
      { method: "get", path: "/v1/customers/{id}", kind: "get", id: "x" },
      { methods: { "GET /v1/customers/{id}": "retrieve" } },
    );
    expect(named.method).toBe("retrieve");
  });

  it("improves held-out MN over the S1 baseline when scored on the remine pairs", () => {
    const corpus = JSON.parse(readFileSync("experiments/semantic/pairs.json", "utf8")) as { pairs: SemanticPair[] };
    const scored = scoreNamedPairs(corpus.pairs);
    expect(scored.heldOut.total).toBe(2451);
    // 125 -> 120 with the nested-create rule (POST /parent/{id}/children names
    // childResource.create). The five lost pairs carry junk mined labels
    // ("client.post" x5, "assistantStream.run"), while the real official
    // surfaces agree with the new naming: OpenAI threads.messages.create,
    // Cloudflare dns.records.create.
    expect(scored.heldOut.agree).toBeGreaterThanOrEqual(120);
  });
});
