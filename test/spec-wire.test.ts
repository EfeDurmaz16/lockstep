import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { compare, runHttp, type Step } from "./helpers/legacy/harness.js";
import { specWireFindings } from "../src/spec-wire.js";
import { detectionRates } from "../src/detect.js";
import { polarOrganizationSchema, specLagFields } from "../bench/lab/polar-python.js";

async function serve(routes: Record<string, unknown>): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const body = routes[path];
    if (body === undefined) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((ok) => server.listen(0, ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}

const spec = readFileSync(resolve("test/fixtures/spec-wire.yaml"), "utf8");

describe("spec vs wire", () => {
  it("rejects non-finite numbers before JSON transport changes them", () => {
    expect(specWireFindings({ kind: "number", nullable: false }, Number.NaN)).toEqual([
      { kind: "type", path: "$", detail: "expected number, observed number" },
    ]);
    expect(specWireFindings({ kind: "number", nullable: false }, Number.POSITIVE_INFINITY)).toEqual([
      { kind: "type", path: "$", detail: "expected number, observed number" },
    ]);
  });

  it("stays quiet when HTTP matches the spec", async () => {
    const ir = parseOpenApi("spec-wire", spec);
    const server = await serve({
      "/account": { id: "acc_1", email: "ada@example.com" },
    });
    try {
      const steps: Step[] = [{ name: "get account", operationId: "getAccount", args: {} }];
      const http = await runHttp(ir, steps, server.url);
      const report = compare(http, [], ir.schemas);
      expect(report.ok).toBe(true);
      expect(report.mismatches).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("names extra live fields as informational (wd-016)", async () => {
    const ir = parseOpenApi("spec-wire", spec);
    const server = await serve({
      "/account": { id: "acc_1", email: "ada@example.com", shadow_id: "internal" },
    });
    try {
      const steps: Step[] = [{ name: "get account", operationId: "getAccount", args: {} }];
      const http = await runHttp(ir, steps, server.url);
      const report = compare(http, [], ir.schemas);
      expect(report.ok).toBe(false);
      expect(report.mismatches.some((item) => /spec: \$\.shadow_id: extra field not in spec/.test(item.cause))).toBe(true);
      expect(report.mismatches.find((item) => item.cause.includes("shadow_id"))?.severity).toBe("informational");
    } finally {
      await server.close();
    }
  });

  it("catches a type lie on a documented audit field (wd-048)", async () => {
    const ir = parseOpenApi("spec-wire", spec);
    const server = await serve({
      "/audit": { actor_id: 99, created_at: "2026-08-21" },
    });
    try {
      const steps: Step[] = [{ name: "get audit", operationId: "getAudit", args: {} }];
      const http = await runHttp(ir, steps, server.url);
      const report = compare(http, [], ir.schemas);
      expect(report.mismatches.some((item) => /spec: \$\.actor_id: expected string, observed number/.test(item.cause))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("catches a missing required field on the wire", async () => {
    const ir = parseOpenApi("spec-wire", spec);
    const server = await serve({
      "/roles": { id: "role_1" },
    });
    try {
      const steps: Step[] = [{ name: "get roles", operationId: "getRoles", args: {} }];
      const http = await runHttp(ir, steps, server.url);
      const report = compare(http, [], ir.schemas);
      expect(report.mismatches.some((item) => /spec: \$\.name: missing required field/.test(item.cause))).toBe(true);
    } finally {
      await server.close();
    }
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
