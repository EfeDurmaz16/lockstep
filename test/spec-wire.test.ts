import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { openContract } from "../src/contract/doc.js";
import { attribute, judgeExchange } from "../src/judge/index.js";
import { CONTROL, LIVE, ctxOf, json, wire, type Wire } from "./fixtures/judge/wire/support.js";
import { specWireFindings } from "../src/spec-wire.js";
import { detectionRates } from "../src/detect.js";
import { polarOrganizationSchema, specLagFields } from "../bench/lab/polar-python.js";


describe("spec vs wire", () => {
  it("rejects non-finite numbers before JSON transport changes them", () => {
    expect(specWireFindings({ kind: "number", nullable: false }, Number.NaN)).toEqual([
      { kind: "type", path: "$", detail: "expected number, observed number" },
    ]);
    expect(specWireFindings({ kind: "number", nullable: false }, Number.POSITIVE_INFINITY)).toEqual([
      { kind: "type", path: "$", detail: "expected number, observed number" },
    ]);
  });

  it("accepts OpenAPI 3.1 null members without weakening other union types", () => {
    const ir = parseOpenApi(
      "pagination-union",
      readFileSync(resolve("test/fixtures/pagination-union.yaml"), "utf8"),
    );
    const success = ir.resources[0]?.operations[0]?.success;
    expect(success).toBeTruthy();
    expect(
      specWireFindings(success!, {
        items: [{ id: "animal_1", kind: "cat", name: "Cat 1" }],
        next: null,
        previous: null,
      }, ir.schemas),
    ).toEqual([]);
    expect(
      specWireFindings(success!, {
        items: [{ id: "animal_1", kind: "cat", name: "Cat 1" }],
        next: 42,
        previous: null,
      }, ir.schemas),
    ).toEqual(expect.arrayContaining([expect.objectContaining({ path: "$.next", kind: "type" })]));
  });

  it("accepts null when a union member is nullable", () => {
    expect(specWireFindings({
      kind: "union",
      variants: [
        { kind: "string", nullable: false },
        { kind: "object", properties: {}, required: [], additional: true, nullable: true },
      ],
      nullable: false,
    }, null)).toEqual([]);
  });

  it("names Polar Organization extras from the 2026-04 schema, not a hardcoded list", () => {
    const schema = polarOrganizationSchema();
    const wire = {
      id: "org_1",
      slug: "acme",
      name: "Acme",
      bio: "hello",
      company: "Acme Inc",
      blog: "https://acme.test",
      location: "Oslo",
      twitter_username: "acme",
      pledge_minimum_amount: 0,
      pledge_badge_show_amount: false,
      notification_settings: {},
    };
    const extras = specLagFields(specWireFindings(schema, wire));
    expect(extras).toEqual(
      expect.arrayContaining(["bio", "company", "blog", "location", "twitter_username", "notification_settings"]),
    );
    expect(extras).not.toContain("id");
  });
});

// What HTTP sends against what the spec declares is the response judge's job (src/judge/response.ts).
// The control's request to a live API, recorded on a real socket, judged against the spec-wire fixture.
describe("the response judge on the spec-wire fixture, live, on the control's exchange", () => {
  const contract = openContract("test/fixtures/spec-wire.yaml");
  let server: Wire;
  beforeAll(async () => {
    server = await wire();
  });
  afterAll(() => server.close());

  const judged = async (path: string, body: unknown) => {
    const exchange = await server.record({ method: "GET", url: path }, json(200, body));
    const ctx = ctxOf(contract, { operationKey: `GET ${path}`, subject: CONTROL, target: LIVE });
    const result = judgeExchange(exchange, contract, ctx);
    return result.issues.map((issue) => ({ code: issue.code, keyword: issue.keyword, at: issue.at.pointer ?? issue.at.name, observed: issue.observed, gating: attribute(issue, ctx).gating }));
  };

  it("stays quiet when HTTP matches the spec", async () => {
    expect(await judged("/account", { id: "acc_1", email: "ada@example.com" })).toEqual([]);
  });

  it("names an extra live field the closed schema forbids (wd-016), on the API, and it gates", async () => {
    expect(await judged("/account", { id: "acc_1", email: "ada@example.com", shadow_id: "internal" })).toMatchObject([
      { code: "LS-RES-SCHEMA", keyword: "additionalProperties", gating: true },
    ]);
  });

  it("catches a type lie on a documented audit field (wd-048)", async () => {
    expect(await judged("/audit", { actor_id: 99, created_at: "2026-08-21" })).toMatchObject([
      { code: "LS-RES-SCHEMA", keyword: "type", at: "/actor_id", gating: true },
    ]);
  });

  it("catches a missing required field on the wire", async () => {
    expect(await judged("/roles", { id: "role_1" })).toMatchObject([
      { code: "LS-RES-SCHEMA", keyword: "required", gating: true },
    ]);
  });
});

describe("detection headline", () => {
  it("recomputes M1 after spec-vs-wire flips", () => {
    const incidents = JSON.parse(readFileSync(resolve("experiments/research/incidents.json"), "utf8")) as Array<{
      id: string;
      detect_today: string;
    }>;
    expect(incidents.find((row) => row.id === "wd-016")?.detect_today).toBe("yes");
    expect(incidents.find((row) => row.id === "wd-048")?.detect_today).toBe("yes");
    expect(incidents.find((row) => row.id === "wd-015")?.detect_today).toBe("yes");
    expect(incidents.find((row) => row.id === "wd-001")?.detect_today).toBe("no");
    expect(incidents.find((row) => row.id === "wd-066")?.detect_today).toBe("no");
    const rates = detectionRates(incidents, 70);
    expect(rates).toMatchObject({ n: 70, full: 30, partial: 21, miss: 19, fullPct: 43, partialPct: 30 });
  });
});

describe("the enum gate", () => {
  // A gate that cannot turn red is not a gate. The reference server used to serve
  // `service_1` here and spec-wire stayed quiet, because the inlined site view of
  // ProductMedia had lost the `const` the component declared.
  const ir = () => parseOpenApi("shop", readFileSync(resolve("test/fixtures/polar-product-update.yaml"), "utf8"));
  const page = (service: string) => ({
    items: [{ id: "product_1", name: "Widget", medias: [{ id: "media_1", service }] }],
  });

  it("reds a served value the spec's const forbids", () => {
    const api = ir();
    const list = api.resources.flatMap((resource) => resource.operations).find((op) => op.id === "listProducts")!;
    expect(specWireFindings(list.success, page("product_media"), api.schemas)).toEqual([]);
    expect(specWireFindings(list.success, page("service_1"), api.schemas)).toEqual([
      { kind: "type", path: "$.items[0].medias[0].service", detail: "expected one of product_media" },
    ]);
  });
});
