import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { loadScenarios } from "../src/audit.js";
import {
  diffIr,
  fieldPathFromChange,
  formatImpact,
  impactExitCode,
  observeDiff,
  valueHasField,
  valueHasPath,
} from "../src/impact.js";

// diff --observe reads through observeAgainst (read-walk flows): a collection is listed and its rows are
// judged. The live fixtures are therefore a list of rate limits whose rows lose the field `rate`.
const rateSpec = (version: string, rate: boolean): string => `openapi: 3.0.3
info: { title: Rate, version: "${version}" }
paths:
  /rate_limits:
    get:
      operationId: rate-limits/list
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: array
                items:
                  type: object
                  required: [id, resources${rate ? ", rate" : ""}]
                  properties:
                    id: { type: string }
${rate ? "                    rate: { type: object }\n" : ""}                    resources: { type: object }
`;
const RATE_BEFORE = rateSpec("1", true);
const RATE_AFTER = rateSpec("2", false);

const INCOMPLETE_BEFORE = `openapi: 3.1.0
info: { title: Incomplete, version: "1" }
paths:
  /jobs:
    get:
      operationId: listJobs
      responses:
        "2XX":
          description: jobs
          content:
            application/json:
              schema:
                type: array
                items: { type: string }
`;

const INCOMPLETE_AFTER = INCOMPLETE_BEFORE
  .replace('version: "1"', 'version: "2"')
  .replace('items: { type: string }', 'items: { type: integer }');

const DRIFT_BEFORE = `openapi: 3.1.0
info: { title: Drift, version: "1" }
paths:
  /jobs:
    get:
      operationId: listJobs
      responses:
        "2XX": { description: jobs }
    post:
      operationId: createJob
      responses:
        "2XX": { description: job }
  /gadgets:
    get:
      operationId: listGadgets
      responses:
        "2XX": { description: gadgets }
`;

const DRIFT_AFTER = `openapi: 3.1.0
info: { title: Drift, version: "2" }
paths:
  /jobs:
    post:
      operationId: createJob
      requestBody:
        content:
          application/xml:
            schema: { type: string }
      responses:
        "201": { description: job }
  /gadgets:
    get:
      operationId: listGadgets
      responses:
        "200":
          description: gadgets
          content:
            application/json:
              schema:
                type: array
                items: { type: string }
`;

async function serveJson(
  body: unknown,
  status = 200,
): Promise<{ url: string; methods: () => string[]; close: () => Promise<void> }> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(req.method ?? "");
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    methods: () => [...seen],
    close: () => new Promise((done) => server.close(() => done())),
  };
}

describe("change impact", () => {
  it("names unwaived omissions in predicted and observed reports instead of refusing", async () => {
    const before = parseOpenApi("incomplete-before", INCOMPLETE_BEFORE);
    const after = parseOpenApi("incomplete-after", INCOMPLETE_AFTER);
    const exact = "GET /jobs - success response range 2XX is not supported; exact success status required";

    const report = diffIr(before, after);
    expect(report.omitted).toEqual([`before: ${exact}`, `after: ${exact}`]);
    expect(report.waived).toBeUndefined();
    expect(impactExitCode(report)).toBe(0);
    expect(formatImpact(report)).toContain("| omitted operations | 2 |");
    expect(formatImpact(report)).toContain(`- before: ${exact}`);

    const observed = await observeDiff(before, after);
    expect(observed.mode).toBe("observed");
    expect(observed.omitted).toEqual([`before: ${exact}`, `after: ${exact}`]);
  });

  it("runs when the overlay waives the omissions and names them in the report", async () => {
    const before = parseOpenApi("incomplete-before", INCOMPLETE_BEFORE);
    const after = parseOpenApi("incomplete-after", INCOMPLETE_AFTER);
    const exact = "GET /jobs - success response range 2XX is not supported; exact success status required";

    const report = diffIr(before, after, [], { waiveOmissions: ["GET /jobs"] });
    expect(report.waived).toEqual([`before: ${exact}`, `after: ${exact}`]);
    expect(report.changes.filter((change) => change.category.startsWith("omitted-"))).toEqual([]);
    expect(formatImpact(report)).toContain(`- before: ${exact}`);
    expect(formatImpact(report)).toContain("| waived omissions | 2 |");

    const observed = await observeDiff(before, after, [], { waiveOmissions: ["GET /jobs"] });
    expect(observed.mode).toBe("observed");
    expect(observed.waived).toEqual([`before: ${exact}`, `after: ${exact}`]);
  });

  it("keeps naming the omissions the overlay does not waive", () => {
    const before = parseOpenApi("drift-before", DRIFT_BEFORE);
    const after = parseOpenApi("drift-after", DRIFT_AFTER);
    const report = diffIr(before, after, [], { waiveOmissions: ["GET /jobs"] });
    expect(report.omitted?.filter((row) => row.includes("GET /jobs"))).toEqual([]);
    expect(report.omitted?.filter((row) => row.includes("POST /jobs")).length).toBe(2);
    expect(report.waived?.filter((row) => row.includes("GET /jobs")).length).toBe(1);
    const rows = report.changes.map((change) => `${change.kind} ${change.category} ${change.path}`);
    expect(rows).toContain("breaking omitted-removed GET /jobs");
    expect(rows).toContain("warning omitted-changed POST /jobs");
  });

  it("keeps every removed omitted operation when their paths share a suffix", () => {
    const spec = (paths: string) => `openapi: 3.1.0
info: { title: Dotted, version: "1" }
paths:
${paths}
  /ping:
    get:
      operationId: ping
      responses:
        "200": { description: ok }
`;
    const range = `    get:
      operationId: x
      responses:
        "2XX": { description: x }
`;
    const before = parseOpenApi("dotted-before", spec(`  /a.json:\n${range}  /b.json:\n${range}`));
    const after = parseOpenApi("dotted-after", spec(""));
    const report = diffIr(before, after);
    const removed = report.changes.filter((change) => change.category === "omitted-removed").map((change) => change.path);
    expect(removed).toEqual(["GET /a.json", "GET /b.json"]);
    expect(report.breaking).toBe(2);
  });

  it("treats an omitted fragment path that becomes modeled as fixed, not removed", () => {
    const before = parseOpenApi("fragment-before", `openapi: 3.1.0
info: { title: Fragment, version: "1" }
paths:
  "/#Action=Create":
    post:
      operationId: create
      responses:
        "2XX": { description: created }
`);
    const after = parseOpenApi("fragment-after", `openapi: 3.1.0
info: { title: Fragment, version: "2" }
paths:
  "/#Action=Create":
    post:
      operationId: create
      responses:
        "200": { description: created }
`);
    const report = diffIr(before, after);
    expect(report.changes.filter((change) => change.category === "omitted-removed")).toEqual([]);
    expect(report.changes.map((change) => change.category)).toContain("added-operation");
  });

  it("surfaces removed and changed omitted operations as predicted findings", () => {
    const before = parseOpenApi("drift-before", DRIFT_BEFORE);
    const after = parseOpenApi("drift-after", DRIFT_AFTER);
    const waiveOmissions = ["GET /jobs", "POST /jobs", "GET /gadgets"];
    const report = diffIr(before, after, [], { waiveOmissions });
    const rows = report.changes.map((change) => `${change.kind} ${change.category} ${change.path}`);
    expect(rows).toContain("breaking omitted-removed GET /jobs");
    expect(report.breaking).toBe(1);
    expect(rows).toContain("warning omitted-changed POST /jobs");
    expect(rows).toContain("safe added-operation GET /gadgets");
    expect(rows.filter((row) => row.includes("omitted-") && row.includes("/gadgets"))).toEqual([]);
    const changed = report.changes.find((change) => change.category === "omitted-changed");
    expect(changed?.before).toBe("success response range 2XX is not supported; exact success status required");
    expect(changed?.after).toBe("request body content-type application/xml is not supported");
    expect(report.waived).toContain("after: POST /jobs - request body content-type application/xml is not supported");
  });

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
    const dir = mkdtempSync(join(tmpdir(), "lockstep-impact-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    // A caller's file, compiled strictly against the kit: the list params are typed, the pager yields Orders.
    writeFileSync(join(dir, "caller.ts"), [
      'import { HarborClient, type Order } from "./sdk/index.ts";',
      'const client = new HarborClient({ baseUrl: "http://127.0.0.1:9", apiKey: "k" });',
      "export async function walk(): Promise<Order[]> {",
      "  const rows: Order[] = [];",
      '  for await (const row of client.orders.paginate({ cursor: "c1", limit: 2 })) rows.push(row);',
      "  return rows;",
      "}",
      "// @ts-expect-error limit is a number, not a string",
      'export const wrongLimit = client.orders.list({ limit: "2" });',
      "// @ts-expect-error no such query parameter",
      'export const unknownParam = client.orders.list({ colour: "red" });',
      "",
    ].join("\n"));
    expect(strictTypeErrors(dir, ["caller.ts"])).toEqual([]);
  });

  it("observes Harbor required country and cancelled enum against the v2 reference API", async () => {
    const before = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const after = parseOpenApi("harbor-v2", readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8"));
    const scenarios = loadScenarios(resolve("examples/harbor/scenarios/harbor.yaml")).scenarios;
    const report = await observeDiff(before, after, scenarios);
    expect(report.mode).toBe("observed");
    expect(report.breaking).toBeGreaterThanOrEqual(3);
    expect(report.observeTarget).toBe("reference");
    // The observe pass is read-only (GET and HEAD). Harbor's two request-side breaks, the new required
    // `country` and the removed enum value `cancelled`, only show on a write, so neither is observed.
    const country = report.changes.find((item) => item.category === "required-added" && item.after === "country");
    const cancelled = report.changes.find((item) => item.category === "enum-removed" && item.before === "cancelled");
    const nullable = report.changes.find((item) => item.category === "nullable");
    expect(country?.observed).toBe(false);
    expect(cancelled?.observed).toBe(false);
    expect(nullable?.observed).toBe(false);
    expect(report.observedFailures).toBe(0);
    expect(impactExitCode(report)).toBe(0);
  });

  it("observes on the v2 stand-in a field the v1 spec requires and v2 no longer returns", async () => {
    const before = parseOpenApi("rate-before", RATE_BEFORE);
    const after = parseOpenApi("rate-after", RATE_AFTER);
    const report = await observeDiff(before, after);
    expect(report.observeTarget).toBe("reference");
    const rate = report.changes.find((item) => item.category === "field-removed" && item.path.endsWith(".rate"));
    expect(rate?.observed).toBe(true);
    expect(report.observedFailures).toBe(1);
    expect(report.changes.filter((item) => item.observed).map((item) => item.id)).toEqual([rate!.id]);
    expect(impactExitCode(report)).toBe(1);
    expect(formatImpact(report)).toContain("1 predicted changes failed at runtime");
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
    const gone = await serveJson([{ id: "core", resources: { core: {} } }]);
    try {
      const report = await observeDiff(before, after, [], { baseUrl: gone.url });
      expect(gone.methods().every((method) => method === "GET" || method === "HEAD")).toBe(true);
      expect(gone.methods().length).toBeGreaterThan(0);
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

  it("does not probe a read it has no list to take an id from, and marks it neither gone nor present", async () => {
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
      // The observe pass walks collections and takes ids from their rows. It takes no scenario, so the
      // id a scenario names is not used and GET /items/{id} is never sent: the row stays unprobed.
      const extra = report.changes.find((item) => item.category === "field-removed" && item.path.endsWith(".extra"));
      expect(extra?.observed).toBe(false);
      expect(extra?.specAhead).toBe(false);
      expect(report.observedGone).toBe(0);
      expect(live.methods()).toEqual([]);
      expect(formatImpact(report)).toContain("1 breaking rows were not probed");
    } finally {
      await live.close();
    }
  });

  it("keeps scenario impact and probe args when operation ids collide", () => {
    const before = parseOpenApi(
      "duplicate-before",
      `openapi: 3.0.3
info: { title: Duplicate Before, version: "1" }
paths:
  /projects/{project_id}/agents/{agent_id}:
    get:
      operationId: get
      parameters:
        - { in: path, name: project_id, required: true, schema: { type: string } }
        - { in: path, name: agent_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: agent
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: { type: string }
                  extra: { type: string }
  /users/{user_id}:
    get:
      operationId: get
      parameters:
        - { in: path, name: user_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: user
          content:
            application/json:
              schema: { type: object }
`,
    );
    const after = parseOpenApi(
      "duplicate-after",
      `openapi: 3.0.3
info: { title: Duplicate After, version: "2" }
paths:
  /projects/{project_id}/agents/{agent_id}:
    get:
      operationId: get
      parameters:
        - { in: path, name: project_id, required: true, schema: { type: string } }
        - { in: path, name: agent_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: agent
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: { type: string }
  /users/{user_id}:
    get:
      operationId: get
      parameters:
        - { in: path, name: user_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: user
          content:
            application/json:
              schema: { type: object }
`,
    );
    const scenarios = [{
      name: "get agent",
      steps: [{
        operation: "GET /projects/{project_id}/agents/{agent_id}",
        args: { project_id: "project_1", agent_id: "agent_1" },
      }],
    }];
    const report = diffIr(before, after, scenarios);
    const extra = report.changes.find((item) => item.category === "field-removed" && item.path.endsWith(".extra"));
    expect(extra?.surfaces).toContainEqual({ surface: "scenarios", name: "get agent" });
  });

  it("pairs unique operation ids before paths when routes move", () => {
    const make = (version: string, paths: Record<string, string>) =>
      parseOpenApi(
        `route-swap-${version}`,
        JSON.stringify({
          openapi: "3.0.3",
          info: { title: "Route Swap", version },
          paths: Object.fromEntries(
            Object.entries(paths).map(([operationId, path]) => [
              path,
              { get: { operationId, responses: { "200": { description: "ok" } } } },
            ]),
          ),
        }),
      );
    const before = make("1", { getA: "/a", getB: "/b" });
    const after = make("2", { getA: "/b", getB: "/a" });
    const report = diffIr(before, after);
    const moved = report.changes.filter((change) => change.category === "path-change");
    expect(moved).toHaveLength(2);
    expect(moved.map((change) => change.operationId).sort()).toEqual(["getA", "getB"]);
    expect(report.changes.some((change) => change.category === "added-operation")).toBe(false);
    expect(report.changes.some((change) => change.category === "removed-operation")).toBe(false);
  });

  it("marks a live field removal as spec-ahead when the wire still has it", async () => {
    const before = parseOpenApi("rate-before", RATE_BEFORE);
    const after = parseOpenApi("rate-after", RATE_AFTER);
    const live = await serveJson([{ id: "core", rate: { limit: 60 }, resources: { core: {} } }]);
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
      operationId: listLegacy
      responses:
        "200":
          content:
            application/json:
              schema: { type: array, items: { type: object, properties: { id: { type: string } } } }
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
      expect(gone.methods().every((method) => method === "GET" || method === "HEAD")).toBe(true);
    } finally {
      await gone.close();
    }
  });

  it("marks only the removed field the wire dropped, not its neighbor the wire still returns", async () => {
    const rows = (version: string, fields: string[]): string => `openapi: 3.0.3
info: { title: Limits, version: "${version}" }
paths:
  /limits:
    get:
      operationId: listLimits
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: array
                items:
                  type: object
                  required: [id${fields.map((field) => `, ${field}`).join("")}]
                  properties:
                    id: { type: string }
${fields.map((field) => `                    ${field}: { type: integer }\n`).join("")}`;
    const before = parseOpenApi("limits-before", rows("1", ["rate", "burst"]));
    const after = parseOpenApi("limits-after", rows("2", []));
    const live = await serveJson([{ id: "core", burst: 5 }]);
    try {
      const report = await observeDiff(before, after, [], { baseUrl: live.url });
      const rate = report.changes.find((item) => item.category === "field-removed" && item.path.endsWith(".rate"));
      const burst = report.changes.find((item) => item.category === "field-removed" && item.path.endsWith(".burst"));
      expect(rate).toMatchObject({ observed: true, specAhead: false });
      expect(burst).toMatchObject({ observed: false, specAhead: true });
      expect(report.observedGone).toBe(1);
      expect(report.specAhead).toBe(1);
    } finally {
      await live.close();
    }
  });

  it("marks a removed GET as spec-ahead when live still serves it", async () => {
    const list = (version: string, path: string, id: string): string => `openapi: 3.0.3
info: { title: Moved, version: "${version}" }
paths:
  ${path}:
    get:
      operationId: ${id}
      responses:
        "200":
          content:
            application/json:
              schema: { type: array, items: { type: object, properties: { id: { type: string } } } }
`;
    const before = parseOpenApi("old-list", list("1", "/legacy", "listLegacy"));
    const after = parseOpenApi("new-list", list("2", "/now", "listNow"));
    const live = await serveJson([{ id: "a" }]);
    try {
      const report = await observeDiff(before, after, [], { baseUrl: live.url });
      const removed = report.changes.find((item) => item.category === "removed-operation");
      expect(removed?.observed).toBe(false);
      expect(removed?.specAhead).toBe(true);
      expect(impactExitCode(report)).toBe(0);
    } finally {
      await live.close();
    }
  });
});
