// recover on the Formo fleet fixtures: a spec-less API with hand-written SDKs in
// six languages and a docs folder, drift injected on purpose (see
// test/fixtures/fleet/README.md). Same shape as Jotform's public sources.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { recover } from "../src/recover/build.js";
import { recoverFrom, runRecover } from "../src/recover/command.js";
import type { Exchange, Provenance } from "../src/recover/types.js";
import { routesFromSource } from "../src/routes/command.js";
import { typedFleetFixtures } from "./helpers/read.js";

// The fleet fixtures with the node client's transport typed as jotform-api-nodejs types it (AxiosInstance): with
// the fixture's `inner: any` every node verb is only a method name, which the reader never takes for a request.
const TYPED = typedFleetFixtures();
const F = TYPED.dir;
const SDKS = ["node", "python", "go", "php", "ruby", "java"].map((name) => `${name}=${join(F, name)}`);
const scratch = mkdtempSync(join(tmpdir(), "lockstep-recover-engine-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  TYPED.remove();
});

type Doc = { paths: Record<string, Record<string, Record<string, unknown>>>; components: { schemas: Record<string, unknown> } };

/** Every place the draft must carry provenance: operations, parameters, bodies, responses, properties. */
function missingProvenance(doc: Doc): string[] {
  const missing: string[] = [];
  const schema = (node: unknown, at: string): void => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.$ref) return;
    if (!record["x-lockstep-source"]) missing.push(at);
    for (const [name, child] of Object.entries((record.properties ?? {}) as Record<string, unknown>)) schema(child, `${at}.${name}`);
  };
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [verb, op] of Object.entries(item)) {
      const at = `${verb.toUpperCase()} ${path}`;
      if (!op["x-lockstep-source"]) missing.push(at);
      for (const param of (op.parameters ?? []) as Array<Record<string, unknown>>) if (!param["x-lockstep-source"]) missing.push(`${at} param ${String(param.name)}`);
      if (op.requestBody && !(op.requestBody as Record<string, unknown>)["x-lockstep-source"]) missing.push(`${at} requestBody`);
      for (const [status, response] of Object.entries(op.responses as Record<string, Record<string, unknown>>)) if (!response["x-lockstep-source"]) missing.push(`${at} ${status}`);
    }
  }
  for (const [name, component] of Object.entries(doc.components.schemas)) schema(component, name);
  return missing;
}

describe("recover: six SDKs and docs, no spec, no traffic", async () => {
  const report = await recoverFrom({ sdks: SDKS, har: [], postman: [], docs: [join(F, "docs")], title: "Formo" });
  const doc = report.document as unknown as Doc;
  const shapes = new Set(Object.entries(doc.paths).flatMap(([path, item]) => Object.keys(item).map((verb) => `${verb.toUpperCase()} ${path.replace(/\{[^}]*\}/g, "{}")}`)));

  it("puts every route of every SDK into the draft", async () => {
    for (const source of SDKS) {
      const extraction = await routesFromSource(source.split("=")[1]!);
      for (const operation of extraction.operations) expect(shapes, `${source}: ${operation.shape}`).toContain(operation.shape);
    }
  });

  it("puts provenance on every element", () => {
    expect(missingProvenance(doc)).toEqual([]);
  });

  it("lists the injected conflicts as review items with evidence on both sides", () => {
    const verb = report.review.find((item) => item.kind === "verb-mismatch")!;
    expect(verb.title).toBe("/user/history: python, go, php, ruby, java and docs send GET, node sends POST");
    expect(verb.evidence.map((entry) => entry.source)).toEqual(expect.arrayContaining(["sdk:node", "sdk:python"]));
    expect(report.review.some((item) => item.kind === "prefix-mismatch" && item.title.includes("/v1/user/logout"))).toBe(true);
    expect(report.review.some((item) => item.kind === "param-mismatch")).toBe(true);
    // Both sides of a dispute traffic cannot settle stay in the draft.
    expect(doc.paths["/user/history"]).toHaveProperty("get");
    expect(doc.paths["/user/history"]).toHaveProperty("post");
  });

  it("keeps docs-only routes at low confidence and joins docs example values to SDK holes", () => {
    const label = doc.paths["/label"]!.post!["x-lockstep-source"] as Provenance;
    expect(label).toMatchObject({ sources: ["docs"], confidence: "low" });
    expect(Object.keys(doc.paths).filter((path) => /\/form\/\d+$/.test(path))).toEqual([]);
  });

  it("names operations from SDK methods", () => {
    const ids = Object.values(doc.paths).flatMap((item) => Object.values(item).map((op) => op.operationId));
    expect(ids).toContain("getHistory");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("says a body field only source code named was never observed, at low confidence", () => {
    const fields = Object.values(doc.components.schemas as Record<string, { properties?: Record<string, { "x-lockstep-source": Provenance }> }>).flatMap((schema) => Object.values(schema.properties ?? {}));
    const unseen = fields.filter((field) => field["x-lockstep-source"].samples === 0);
    expect(unseen.length).toBeGreaterThan(0);
    for (const field of unseen) {
      expect(field["x-lockstep-source"].confidence).toBe("low");
      expect(field["x-lockstep-source"].note).toMatch(/^named by source code or docs; never observed/);
    }
  });

  it("says that response shapes and auth are unknown without traffic", () => {
    expect(report.review.map((item) => item.kind)).toEqual(expect.arrayContaining(["not-observed", "auth"]));
  });

  it("is a document the compiler reads", () => {
    const file = join(scratch, "formo.json");
    writeFileSync(file, JSON.stringify(doc));
    const ir = parseOpenApi(file, JSON.stringify(doc));
    expect(ir.resources.flatMap((resource) => resource.operations).length).toBe(report.summary.operations);
  });
});

function exchange(method: string, url: string, status: number, body?: unknown, extra: Partial<Exchange> = {}): Exchange {
  return {
    source: "har:t",
    method,
    url,
    requestHeaders: { authorization: "Bearer [REDACTED]" },
    status,
    responseHeaders: {},
    ...(body !== undefined ? { responseBody: { mediaType: "application/json", text: JSON.stringify(body) } } : {}),
    where: `t.har#${url}`,
    ...extra,
  };
}

describe("recover: traffic settles what it can see", () => {
  const sources = [{ id: "har:t", kind: "traffic" as const, label: "t.har", location: "t.har", items: 3, notes: [] }];

  it("keeps a route one edit away from an answered route when no other source names that route, and asks", async () => {
    const extraction = await routesFromSource(resolve("examples/harbor/clients/python"), { label: "python" });
    const report = recover({
      sources: [...sources, { id: "sdk:python", kind: "sdk", label: "python", location: "x", items: 12, notes: [] }],
      sdks: [{ id: "sdk:python", extraction }],
      docs: [],
      exchanges: [exchange("POST", "http://h.test/v1/shipments", 201, { id: "shp_1" }, { requestBody: { mediaType: "application/json", text: "{\"order_id\":\"ord_1\"}" } })],
    });
    // Traffic not calling /v1/shipment is no proof it does not exist; only a second source
    // naming /v1/shipments, or a 404, would be. Excluding it is covered by recover-near-miss.
    const paths = Object.keys((report.document as unknown as Doc).paths);
    expect(paths).toContain("/v1/shipments");
    expect(paths).toContain("/v1/shipment");
    const item = report.review.find((entry) => entry.kind === "path-mismatch")!;
    expect(item).toMatchObject({ severity: "medium", title: "python calls POST /v1/shipment, never recorded; the API answered POST /v1/shipments" });
    expect(report.summary.excluded).toBe(0);
  });

  it("requires a query parameter only after the API refused a request without it", () => {
    const run = (refused: boolean) => {
      const exchanges = [exchange("GET", "http://h.test/v1/items?limit=2", 200, []), exchange("GET", "http://h.test/v1/items?limit=5", 200, [])];
      if (refused) exchanges.push(exchange("GET", "http://h.test/v1/items", 400, { error: "limit required" }));
      const doc = recover({ sources, sdks: [], docs: [], exchanges }).document as unknown as Doc;
      return ((doc.paths["/v1/items"]!.get!.parameters as Array<Record<string, unknown>>)[0]!).required;
    };
    expect(run(false)).toBe(false);
    expect(run(true)).toBe(true);
  });

  it("counts a saved Postman example as an observation when it says what is unknown", () => {
    const postman = [{ id: "postman:p", kind: "postman" as const, label: "p", location: "p.json", items: 2, notes: [] }];
    const report = recover({
      sources: postman,
      sdks: [],
      docs: [],
      exchanges: [
        exchange("GET", "http://h.test/v1/notes/n_1", 404, { error: "missing" }, { source: "postman:p" }),
        exchange("GET", "http://h.test/v1/tags", 200, [{ name: "a" }], { source: "postman:p" }),
      ],
    });
    expect(report.summary.observed).toBe(2);
    const item = report.review.find((entry) => entry.kind === "not-observed")!;
    expect(item.title).toBe("1 of 2 operation(s) have no recorded 2xx response");
  });

  it("marks operations answered 2xx without credentials as public", () => {
    const doc = recover({ sources, sdks: [], docs: [], exchanges: [exchange("GET", "http://h.test/v1/health", 200, { ok: true }, { requestHeaders: {} }), exchange("GET", "http://h.test/v1/me", 200, { id: "u_1" })] }).document as unknown as Doc & { security: unknown };
    expect(doc.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.paths["/v1/health"]!.get!.security).toEqual([]);
    expect(doc.paths["/v1/me"]!.get!.security).toBeUndefined();
  });
});

describe("recover command: output", () => {
  it("writes the same bytes on a rerun and refuses a spec it did not write", async () => {
    const out = join(scratch, "out");
    const args = { sdks: SDKS.slice(0, 2), har: [], postman: [], docs: [join(F, "docs")], out, json: false, force: false, title: "Formo" };
    expect((await runRecover(args)).exitCode).toBe(0);
    const first = readFileSync(join(out, "openapi.json"), "utf8");
    expect((await runRecover(args)).exitCode).toBe(0);
    expect(readFileSync(join(out, "openapi.json"), "utf8")).toBe(first);
    expect(readFileSync(join(out, "review.md"), "utf8")).toContain("## Review items");
    writeFileSync(join(out, "openapi.json"), "{\"openapi\":\"3.1.0\",\"info\":{\"title\":\"mine\"}}");
    const refused = await runRecover(args);
    expect(refused.exitCode).toBe(2);
    expect(readFileSync(join(out, "openapi.json"), "utf8")).toContain("mine");
  });

  it("exits 2 with nothing to read", async () => {
    expect((await runRecover({ sdks: [], har: [], postman: [], docs: [], out: join(scratch, "none"), json: false, force: false })).exitCode).toBe(2);
  });
});
