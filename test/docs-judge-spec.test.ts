// Spec judge (design PR 9 section 4.5, stage E1). The assertions of test/docs-check-http.test.ts that judge a
// lowered request are ported here with the same kinds, found and expected values; the curl and host-reading
// assertions belong to the lowering (stage D1) and stay with its tests.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acceptsNoValue, createSpecJudge, methodEdit, specJudge } from "../src/docs/judge/spec.js";
import { openDocsContract } from "../src/docs/judge/target.js";
import type { JudgeInput, Observation } from "../src/docs/judge/types.js";
import { loadSpecView } from "../src/read/spec-view.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { E1_DIR, loadModel } from "./fixtures/docs/models/e1/model.js";

const ctx = createRuntimeContext();

async function judge(model: string, spec: string, set: Record<string, string> = {}): Promise<Observation> {
  const path = join(E1_DIR, spec);
  const view = loadSpecView([path]);
  const input: JudgeInput = { model: loadModel(model), spec: { view, graphs: [openDocsContract(path).graph] }, sdks: [], ctx, set };
  return specJudge.run(input);
}

function of(observation: Observation, block: string, fields: Array<"kind" | "found" | "expected" | "severity"> = ["kind", "expected"]) {
  return observation.issues.filter((issue) => issue.blocks.includes(block)).map((issue) => fields.map((field) => issue[field]));
}

describe("each v1 kind against the spec", async () => {
  const shop = await judge("spec-shop.json", "shop.yaml");

  it("unknown-endpoint names the closest route", () => {
    expect(of(shop, "unknown-endpoint")).toEqual([["unknown-endpoint", "GET /orders/{order_id}"]]);
  });

  it("unknown-endpoint carries the corrected path as an edit, ids kept (fix-review: v1's suggested example)", () => {
    const issue = shop.issues.find((item) => item.blocks.includes("unknown-endpoint") && item.kind === "unknown-endpoint")!;
    expect(issue.edit).toMatchObject({ block: "unknown-endpoint", text: "/v2/orders/o_1" });
    const code = "curl https://api.shop.test/v2/order/o_1";
    expect(code.slice(0, issue.edit!.start) + issue.edit!.text + code.slice(issue.edit!.end)).toBe("curl https://api.shop.test/v2/orders/o_1");
  });

  it("wrong-method with one allowed method carries the method as an edit", () => {
    const block = { id: "b", code: "curl -X PUT https://api.shop.test/v2/orders/o_1" } as Parameters<typeof methodEdit>[0];
    const call = { method: "PUT", span: { start: 0, end: block.code.length } } as Parameters<typeof methodEdit>[1];
    expect(methodEdit(block, call, "PATCH")).toEqual({ block: "b", start: 8, end: 11, text: "PATCH" });
  });

  it("wrong-method", () => {
    expect(of(shop, "wrong-method", ["kind"])).toEqual([["wrong-method"]]);
  });

  it("unknown-param suggests the declared name", () => {
    expect(of(shop, "unknown-param")).toEqual([["unknown-param", "status"]]);
  });

  it("missing-required covers query params and body fields", () => {
    expect(of(shop, "missing-query")).toEqual([["missing-required", "store_id"]]);
    expect(of(shop, "missing-body-field")).toEqual([["missing-required", "status"]]);
  });

  it("unknown-field and invalid-enum reach into arrays of objects", () => {
    expect(of(shop, "enum-and-field", ["kind", "found"])).toEqual([["invalid-enum", "closed"], ["unknown-field", "lines.0.quantity"]]);
  });

  it("invalid-type catches a string where the spec wants an integer", () => {
    expect(of(shop, "invalid-type", ["kind", "found", "expected"])).toEqual([["invalid-type", "string", "integer"]]);
  });

  it("holes are filled with values the contract accepts and are never a finding", () => {
    expect(of(shop, "holes")).toEqual([]);
    expect(of(shop, "get-order")).toEqual([]);
    expect(shop.judged).toContain("holes");
  });

  it("unknown-response-field names a field of array items once, indices dropped (Resend list-emails gave data.0 and data.1)", () => {
    expect(of(shop, "list-response", ["kind", "found"])).toEqual([["unknown-response-field", "note"]]);
  });

  it("unknown-response-field: a response sample field the success schema lacks", () => {
    expect(of(shop, "order-response", ["kind", "found"])).toEqual([["unknown-response-field", "state"]]);
  });

  it("treats a schema with declared additionalProperties as a map, not a closed object", () => {
    expect(of(shop, "metrics-response")).toEqual([]);
  });

  it("a response sample with no operation is unbound, and other hosts are not judged", () => {
    expect(shop.notJudged).toEqual(expect.arrayContaining([
      { block: "unbound-response", reason: "unbound" },
      { block: "third-party", reason: "host-third-party" },
      { block: "app-code", reason: "not-api" },
    ]));
  });

  it("required-mismatch and unknown rows from the parameter tables", () => {
    const rows = shop.issues.filter((issue) => issue.blocks.length === 0).map((issue) => [issue.kind, issue.found, issue.expected, issue.operation]);
    expect(rows).toEqual([
      ["required-mismatch", "optional", "required", "GET /orders"],
      ["unknown-param", "state", "status", "GET /orders"],
    ]);
  });

  it("issues yield docs claims on the reference operation", () => {
    expect(shop.claims).toEqual(expect.arrayContaining([
      expect.objectContaining({ artifact: "docs", operation: "GET /orders", aspect: "query-param", name: "state", value: true }),
      expect.objectContaining({ artifact: "docs", operation: "POST /orders", aspect: "body-field", name: "lines.0.quantity", value: true }),
      expect.objectContaining({ artifact: "docs", operation: "GET /orders/{order_id}", aspect: "response-field", name: "state", value: true }),
      expect.objectContaining({ artifact: "docs", operation: "GET /orders", aspect: "required", name: "store_id", value: false }),
    ]));
  });

  it("every issue carries the block evidence and no fixed blame", () => {
    for (const issue of shop.issues) {
      expect(issue.blame).toBeUndefined();
      expect(issue.evidence[0]).toMatchObject({ source: "docs" });
    }
  });
});

describe("objects that declare additionalProperties inline or nested", () => {
  it("accepts extra keys on inline and nested open objects and still flags a closed nested one", async () => {
    const events = await judge("spec-events.json", "events.yaml");
    expect(events.issues.map((issue) => [issue.kind, issue.found])).toEqual([["unknown-field", "context.ipp"]]);
  });
});

describe("oneOf variants told apart by a one-value tag, with no discriminator mapping", async () => {
  const content = await judge("spec-content.json", "content.yaml");

  it("judges each item against the variant its tag names, not the first variant's enum", () => {
    expect(of(content, "both", ["kind", "found", "expected"])).toEqual([]);
    // The image item misses image_url: the image variant's required field, and the schema check agrees.
    expect(of(content, "no-image", ["kind", "expected"])).toEqual([["invalid-type", undefined], ["missing-required", "content.0.image_url"]]);
  });

  it("a tag no variant allows is still invalid, and names every allowed value", () => {
    expect(of(content, "bad-tag", ["kind", "found", "expected"]).filter(([kind]) => kind === "invalid-enum")).toEqual([["invalid-enum", "video", "text, image_url"]]);
  });
});

describe("a schema that accepts no value is the spec's defect, not the example's type (precision harness: Brevo)", async () => {
  const preview = await judge("spec-preview.json", "preview.yaml");

  it("reports it once for the operation, on every example, with blame on the spec and no invalid-type", () => {
    const issues = preview.issues.filter((issue) => issue.operation === "POST /preview");
    expect(issues.map((issue) => [issue.kind, issue.found, issue.expected, issue.blame, issue.blocks])).toEqual([
      ["spec-schema-unsatisfiable", "#/components/schemas/PreviewRequest", "oneOf", "spec", ["preview-curl", "preview-go"]],
    ]);
  });

  it("a oneOf whose branches can be told apart still judges the example", () => {
    expect(of(preview, "render-bad", ["kind"]).map(([kind]) => kind)).not.toContain("spec-schema-unsatisfiable");
    expect(of(preview, "render-bad", ["kind"]).length).toBeGreaterThan(0);
  });

  it("reads unsatisfiable schemas conservatively", () => {
    const none = (node: unknown) => acceptsNoValue(node, () => ({}));
    expect([none({ enum: [] }), none(false), none({ not: {} }), none({ allOf: [{ type: "string" }, { enum: [] }] }), none({ anyOf: [{ enum: [] }, false] })]).toEqual([true, true, true, true, true]);
    expect([none({}), none({ oneOf: [{}, { type: "string" }] }), none({ oneOf: [{ type: "string" }, { type: "integer" }] }), none({ anyOf: [{}, {}] }), none({ allOf: [{ type: "string" }, { type: "integer" }] })]).toEqual([false, false, false, false, false]);
  });
});

describe("a path parameter that swallows a route the spec lacks", async () => {
  const mail = await judge("spec-mail.json", "mail.yaml");

  it("warns unknown-endpoint, not wrong-method, when a word fills an id beside sibling literal routes", () => {
    expect(of(mail, "sending", ["kind", "severity"])).toEqual([["unknown-endpoint", "medium"]]);
    expect(of(mail, "email-id")).toEqual([]);
  });

  it("warns when the word fails the parameter's format", () => {
    expect(of(mail, "segment-word", ["kind", "severity"])).toEqual([["unknown-endpoint", "medium"]]);
    expect(of(mail, "segment-uuid")).toEqual([]);
  });

  it("reports the same for an endpoint named in prose", () => {
    expect(mail.issues.filter((issue) => issue.blocks.length === 0).map((issue) => [issue.kind, issue.severity])).toEqual([["unknown-endpoint", "medium"]]);
  });
});

describe("query value types and required headers", async () => {
  const typed = await judge("spec-typed.json", "typed.yaml");

  it("invalid-type for a query value that is not the declared integer, number or boolean", () => {
    expect(of(typed, "bad-values", ["kind", "severity", "found"])).toEqual([
      ["invalid-type", "high", "limit=abc"],
      ["invalid-type", "high", "ratio=x1"],
      ["invalid-type", "high", "archived=maybe"],
    ]);
    expect(of(typed, "good-values")).toEqual([]);
    expect(of(typed, "hole-value")).toEqual([]);
  });

  it("missing-required for a required header parameter the curl leaves out, and not for a script", () => {
    expect(of(typed, "no-header", ["kind", "severity"])).toEqual([["missing-required", "medium"]]);
    expect(of(typed, "no-header-script")).toEqual([]);
  });
});

describe("without a spec", () => {
  it("an API block is no-reference, never a pass", async () => {
    const observation = await createSpecJudge({ contracts: [] }).run({ model: loadModel("spec-typed.json"), sdks: [], ctx, set: {} });
    expect(observation.judged).toEqual([]);
    expect(observation.notJudged.map((row) => row.reason)).toEqual(Array(5).fill("no-reference"));
  });
});

describe("a comma-joined query array (style form, explode false), fix-review regression from the Resend metrics page", async () => {
  const metrics = await judge("spec-metrics.json", "metrics.yaml");

  it("keeps the comma as the array delimiter, so two allowed values are clean", () => {
    expect(of(metrics, "two-values")).toEqual([]);
    expect(of(metrics, "one-value")).toEqual([]);
  });

  it("a value outside the enum is still found, and the sentence names the allowed values", () => {
    expect(of(metrics, "bad-value", ["kind", "expected"])).toEqual([["invalid-enum", "period, domain, tag"]]);
  });
});

describe("multipart bodies (fix-review: Cohere's audio page gave body-malformed and content-type on every tab)", async () => {
  const audio = await judge("spec-audio.json", "audio.yaml");

  it("a curl -F form and a hand-built multipart string give no assembly findings", () => {
    expect(of(audio, "curl-form")).toEqual([]);
    expect(of(audio, "go-raw")).toEqual([]);
    expect(of(audio, "go-split")).toEqual([]);
  });

  it("a call to another company's host in an API block is not judged against the spec", () => {
    expect(of(audio, "image-first")).toEqual([]);
  });

  it("a misspelt part name is still unknown-field, by the part names", () => {
    expect(of(audio, "curl-typo", ["kind", "found"])).toEqual(expect.arrayContaining([["unknown-field", "modle"]]));
  });
});
