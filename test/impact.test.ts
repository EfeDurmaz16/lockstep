import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { loadScenarios } from "../src/audit.js";
import { diffIr, fieldPathFromChange, formatImpact, impactExitCode, observeDiff, valueHasField, valueHasPath } from "../src/impact.js";
import { generateSurfaces } from "../src/generate.js";

const RATE_BEFORE = `openapi: 3.0.3
info: { title: Rate, version: "1" }
paths:
  /rate_limit:
    get:
      operationId: rate-limit/get
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                required: [resources, rate]
                properties:
                  rate: { type: object }
                  resources: { type: object }
`;

const RATE_AFTER = `openapi: 3.0.3
info: { title: Rate, version: "2" }
paths:
  /rate_limit:
    get:
      operationId: rate-limit/get
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                required: [resources]
                properties:
                  resources: { type: object }
`;

async function serveJson(
  body: unknown,
  status = 200,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((_req, res) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

describe("change impact", () => {
  it("maps Harbor v1 → v2 onto published-client surfaces", () => {
    const before = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const after = parseOpenApi("harbor-v2", readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8"));
    const scenarios = loadScenarios(resolve("examples/harbor/scenarios/harbor.yaml")).scenarios;
    const report = diffIr(before, after, scenarios);

    expect(report.mode).toBe("predicted");
    expect(report.observedFailures).toBe(0);
    expect(impactExitCode(report)).toBe(0);
    expect(impactExitCode(report, { failOnPredicted: true })).toBe(1);
    const text = formatImpact(report);
    expect(text).toContain("predicted only");
    expect(text).toContain("| predicted breaking |");
    expect(text).not.toContain("| observed gone |");
    expect(report.breaking).toBeGreaterThanOrEqual(3);
    expect(report.changes.some((item) => item.category === "nullable" && item.kind === "breaking")).toBe(true);
    expect(report.changes.some((item) => item.category === "enum-removed" && item.before === "cancelled")).toBe(true);
    expect(report.changes.some((item) => item.category === "required-added" && item.after === "country")).toBe(true);
    expect(report.changes.some((item) => item.category === "added-operation" && item.after === "listShipments")).toBe(true);
    expect(report.changes.some((item) => item.category === "field-added" && item.after === "note")).toBe(true);

    const nullable = report.changes.find((item) => item.category === "nullable");
    expect(nullable?.surfaces.some((hit) => hit.surface === "sdk.ts")).toBe(true);
    expect(nullable?.surfaces.some((hit) => hit.surface === "sdk.py")).toBe(true);
    expect(nullable?.surfaces.some((hit) => hit.surface === "cli")).toBe(true);
    expect(nullable?.surfaces.some((hit) => hit.surface === "scenarios")).toBe(true);
  });

  it("types Harbor list query params instead of a bag of strings", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const ts = generateSurfaces(ir).files["sdk.ts"] ?? "";
    expect(ts).toContain("cursor?:");
    expect(ts).toContain("limit?:");
    expect(ts).not.toMatch(/listOrders\([^)]*Record<string, string/);
    expect(ts).toContain("async *paginateOrders");
    expect(ts).toContain("async *listAllOrders");
    expect(ts).toContain("paginate:");
    expect(ts).toContain("listAll:");
    expect(ts).toContain("AsyncGenerator<Order>");
  });

  it("observes Harbor required country and cancelled enum against the v2 reference API", async () => {
    const before = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const after = parseOpenApi("harbor-v2", readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8"));
    const scenarios = loadScenarios(resolve("examples/harbor/scenarios/harbor.yaml")).scenarios;
    const report = await observeDiff(before, after, scenarios);
    expect(report.mode).toBe("observed");
    expect(report.breaking).toBeGreaterThanOrEqual(3);
    expect(report.observedFailures).toBeGreaterThanOrEqual(2);
    const country = report.changes.find((item) => item.category === "required-added" && item.after === "country");
    const cancelled = report.changes.find((item) => item.category === "enum-removed" && item.before === "cancelled");
    const nullable = report.changes.find((item) => item.category === "nullable");
    expect(country?.observed).toBe(true);
    expect(cancelled?.observed).toBe(true);
    expect(nullable?.observed).toBe(false);
    expect(report.observeTarget).toBe("reference");
  });

  it("treats a nested object field as present", () => {
    expect(valueHasField({ rate: { limit: 1 }, resources: {} }, "rate")).toBe(true);
    expect(valueHasField({ resources: { core: { limit: 1 } } }, "rate")).toBe(false);
    expect(valueHasField({ items: [{ has_downloads: true }] }, "has_downloads")).toBe(true);
  });

  it("does not treat a sibling name as the nested required_tag_groups name", () => {
    expect(fieldPathFromChange("op.getSite.success.categories[].required_tag_groups[].name")).toEqual([
      "categories",
      "required_tag_groups",
      "name",
    ]);
    const body = { categories: [{ name: "general", required_tag_groups: [] }] };
    expect(valueHasPath(body, ["categories", "required_tag_groups", "name"])).toBe(false);
    expect(valueHasPath(body, ["categories", "allowed_tags"])).toBe(false);
    expect(valueHasField(body, "name")).toBe(true);
  });

  it("marks a live field removal as observed when the wire dropped it", async () => {
    const before = parseOpenApi("rate-before", RATE_BEFORE);
    const after = parseOpenApi("rate-after", RATE_AFTER);
    const predicted = diffIr(before, after);
    expect(predicted.changes.some((item) => item.category === "field-removed" && item.path.endsWith(".rate"))).toBe(true);
    const gone = await serveJson({ resources: { core: {} } });
    try {
      const report = await observeDiff(before, after, [], { baseUrl: gone.url });
      expect(report.observeTarget).toBe("live");
      expect(report.observedGone).toBeGreaterThanOrEqual(1);
      expect(impactExitCode(report)).toBe(1);
      expect(formatImpact(report)).toContain("Confidence: observed.");
      expect(report.specAhead).toBe(0);
      const rate = report.changes.find((item) => item.category === "field-removed" && item.path.endsWith(".rate"));
      expect(rate?.observed).toBe(true);
      expect(rate?.specAhead).toBeFalsy();
    } finally {
      await gone.close();
    }
  });

  it("uses scenario args to probe a path-param GET", async () => {
    const before = parseOpenApi("item-before", `openapi: 3.0.3
info: { title: Item, version: "1" }
paths:
  /items/{id}:
    get:
      operationId: getItem
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                properties:
                  extra: { type: string }
                  name: { type: string }
`);
    const after = parseOpenApi("item-after", `openapi: 3.0.3
info: { title: Item, version: "2" }
paths:
  /items/{id}:
    get:
      operationId: getItem
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                properties:
                  name: { type: string }
`);
    const live = await serveJson({ name: "widget" });
    try {
      const report = await observeDiff(before, after, [
        { name: "get item", steps: [{ operation: "getItem", args: { id: "1" } }] },
      ], { baseUrl: live.url });
      const extra = report.changes.find((item) => item.category === "field-removed" && item.path.endsWith(".extra"));
      expect(extra?.observed).toBe(true);
      expect(report.observedGone).toBeGreaterThanOrEqual(1);
    } finally {
      await live.close();
    }
  });

  it("marks a live field removal as spec-ahead when the wire still has it", async () => {
    const before = parseOpenApi("rate-before", RATE_BEFORE);
    const after = parseOpenApi("rate-after", RATE_AFTER);
    const live = await serveJson({ rate: { limit: 60 }, resources: { core: {} } });
    try {
      const report = await observeDiff(before, after, [], { baseUrl: live.url });
      expect(report.observeTarget).toBe("live");
      expect(impactExitCode(report)).toBe(0);
      expect(formatImpact(report)).toContain("spec is ahead of the live API");
      expect(report.specAhead).toBeGreaterThanOrEqual(1);
      const rate = report.changes.find((item) => item.category === "field-removed" && item.path.endsWith(".rate"));
      expect(rate?.observed).toBeFalsy();
      expect(rate?.specAhead).toBe(true);
    } finally {
      await live.close();
    }
  });

  it("marks a removed GET as observed when live returns 404", async () => {
    const before = parseOpenApi("old-get", `openapi: 3.0.3
info: { title: Old, version: "1" }
paths:
  /legacy:
    get:
      operationId: getLegacy
      responses:
        "200":
          content:
            application/json:
              schema: { type: object }
`);
    const after = parseOpenApi("new-get", `openapi: 3.0.3
info: { title: New, version: "2" }
paths:
  /now:
    get:
      operationId: getNow
      responses:
        "200":
          content:
            application/json:
              schema: { type: object }
`);
    const gone = await serveJson({ message: "not found" }, 404);
    try {
      const report = await observeDiff(before, after, [], { baseUrl: gone.url });
      const removed = report.changes.find((item) => item.category === "removed-operation");
      expect(removed?.observed).toBe(true);
      expect(report.observedGone).toBeGreaterThanOrEqual(1);
    } finally {
      await gone.close();
    }
  });
});
