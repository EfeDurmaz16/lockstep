// The model as the kit's surface files (design-pr3 3.13, M2.4 client half): surfaceManifestOf fills PR 1's
// SurfaceManifestV2 from the model, the kernel's parseSurfaceManifest accepts it, and on every fixture spec its
// bindings equal what today's emitters bound (the surface-manifest v2 snapshots in test/fixtures/name-parity),
// with one name per env variable and twins on one route keeping their own command and tool. surfaceContractOf
// writes the public surface with empty CLI and MCP sections. Graphs come from openApi with the parity
// configuration (flat names, owner hints off, no lock). No HTTP: these are data files; the wirekit call through
// them is stage m2-kit's.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { EmittedSymbols } from "../src/client/bind.js";
import { SURFACE_CONTRACT_FILE, surfaceContractOf, surfaceManifestOf } from "../src/client/manifest.js";
import type { ClientModel } from "../src/client/model.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import { TARGETS } from "../src/client/targets/registry.js";
import { openApi } from "../src/graph/lower.js";
import type { ApiGraph } from "../src/graph/types.js";
import { parseSurfaceManifest, SURFACE_NAMES, type SurfaceManifestV2, type SurfaceOperationV2 } from "../src/surface/manifest.js";
import { corpusSpecs } from "./support/corpus.js";

const CONFIG: ClientConfig = { identity: {}, mcpMode: "code", defaultNesting: "flat", readOwnerHints: false };
const DIR = resolve("test/fixtures/name-parity");
const INDEX = JSON.parse(readFileSync(resolve(DIR, "index.json"), "utf8")) as { specs: Record<string, { spec?: string; code: boolean }> };
const FIXTURES = Object.entries(INDEX.specs).filter(([, entry]) => entry.spec && entry.code).map(([id, entry]) => [id, entry.spec!] as const);

const ALLOF_BODY = "intended graph delta allof-merged-object (test/fixtures/graph-deltas/pagerduty.json): the body is one merged object, "
  + "so Python takes it field by field; test/client-names-parity.test.ts accepts the same rows";
const RESPONSE_REF = "intended graph delta response-ref-now-typed (test/fixtures/graph-deltas/<id>.json): the success is a "
  + "components/responses ref v1 read as body-less and classed by the path; the graph reads the body and classes it by its shape";

/** Rows of the smoke corpus that differ on purpose, "<id> <key> <field>", each an intended graph delta of the openApi graph against v1. */
const CORPUS_ACCEPTED: Readonly<Record<string, string>> = {
  "pagerduty PUT /event_orchestrations/{id}/router python": ALLOF_BODY,
  "pagerduty PUT /event_orchestrations/{id}/unrouted python": ALLOF_BODY,
  "pagerduty PUT /event_orchestrations/services/{service_id} python": ALLOF_BODY,
  "pagerduty GET /enrichment/event_enrichments/default kind": RESPONSE_REF,
  "pagerduty GET /event_orchestrations/{id}/router kind": RESPONSE_REF,
  "pagerduty GET /event_orchestrations/{id}/unrouted kind": RESPONSE_REF,
  "pagerduty GET /event_orchestrations/services/{service_id}/active kind": RESPONSE_REF,
  "pagerduty GET /event_orchestrations/{id}/cache_variables/{cache_variable_id}/data kind": RESPONSE_REF,
  "pagerduty GET /event_orchestrations/services/{service_id}/cache_variables/{cache_variable_id}/data kind": RESPONSE_REF,
  ...Object.fromEntries(["ts", "python", "go", "cli", "mcp", "docs"].map((field) => [`ably GET /channels/{channel_id}/presence ${field}`, RESPONSE_REF])),
};

function built(path: string, text?: string): { graph: ApiGraph; model: ClientModel; manifest: SurfaceManifestV2 } {
  const { graph } = openApi(path, { readOwnerHints: false, ...(text === undefined ? {} : { text }) });
  const model = planClient(graph, CONFIG);
  return { graph, model, manifest: surfaceManifestOf(model, graph, []) };
}

/**
 * A row without what the model does not decide: the Go body and params types are the Go emitter's. The CLI
 * binding's callFlag came after these snapshots (the PR 7 review): the test checks it apart.
 */
function comparable(row: SurfaceOperationV2): SurfaceOperationV2 {
  const out = structuredClone(row);
  if (out.go) {
    delete out.go.body;
    delete out.go.params;
  }
  if (out.cli) delete out.cli.callFlag;
  return out;
}

describe("surfaceManifestOf", () => {
  it.each(FIXTURES)("%s: the kernel reader accepts it and its bindings equal today's", (id, spec) => {
    const { manifest } = built(resolve(spec));
    expect(parseSurfaceManifest(JSON.stringify(manifest))).toEqual(manifest);
    const snapshot = JSON.parse(readFileSync(resolve(DIR, `${id}.json`), "utf8")) as SurfaceManifestV2;
    expect(manifest.schema).toBe(snapshot.schema);
    expect(manifest.api).toEqual(snapshot.api);
    expect(manifest.packages).toEqual(snapshot.packages);
    // The kernel puts the rows in key order (design-pr3 3.13); today's manifest listed them in plan order.
    const byText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
    expect(manifest.operations.map((row) => row.key)).toEqual(snapshot.operations.map((row) => row.key).sort(byText));
    const rowOf = new Map(manifest.operations.map((row) => [row.key, row] as const));
    // A PR 7 kit's CLI prints one call's value under --raw, and the binding says so for every command.
    for (const row of manifest.operations) if (row.cli) expect(row.cli.callFlag, row.key).toBe("--raw");
    // Today's builder looks the CLI command and the MCP tool up by route, so twins on one route show the last
    // twin's; rows that share a route are compared in the twins test below instead.
    const routes = new Map<string, number>();
    for (const row of snapshot.operations) routes.set(row.key.split("#")[0]!, (routes.get(row.key.split("#")[0]!) ?? 0) + 1);
    snapshot.operations.forEach((held) => {
      const planned = comparable(rowOf.get(held.key)!);
      const today = comparable(held);
      if ((routes.get(held.key.split("#")[0]!) ?? 0) > 1) {
        delete planned.cli;
        delete planned.mcp;
        delete today.cli;
        delete today.mcp;
      }
      expect(planned, held.key).toEqual(today);
    });
  });

  const corpusPaths = corpusSpecs("surface-contract");
  const CORPUS = Object.entries(INDEX.specs).filter(([id, entry]) => !entry.spec && entry.code && corpusPaths[id]).map(([id]) => [id, corpusPaths[id]!] as const);
  it.runIf(CORPUS.length > 0).each(CORPUS)("%s (smoke corpus): rows equal today's", (id, path) => {
    const { manifest } = built(path);
    const snapshot = JSON.parse(readFileSync(resolve(DIR, `${id}.json`), "utf8")) as SurfaceManifestV2;
    const differ: string[] = [];
    const routes = new Map<string, number>();
    for (const row of snapshot.operations) routes.set(row.key.split("#")[0]!, (routes.get(row.key.split("#")[0]!) ?? 0) + 1);
    const byKey = new Map(manifest.operations.map((row) => [row.key, row]));
    for (const held of snapshot.operations) {
      const planned = byKey.get(held.key);
      if (!planned) {
        differ.push(`${held.key} missing`);
        continue;
      }
      for (const field of ["ts", "python", "go", "cli", "mcp", "docs", "pageable", "streaming", "safe", "kind", "operationId"] as const) {
        if ((field === "cli" || field === "mcp") && (routes.get(held.key.split("#")[0]!) ?? 0) > 1) continue;
        const left = field === "go" ? comparable(planned).go : planned[field];
        const right = field === "go" ? comparable(held).go : held[field];
        if (JSON.stringify(left) !== JSON.stringify(right)) differ.push(`${held.key} ${field}: ${JSON.stringify(left)} vs ${JSON.stringify(right)}`);
      }
    }
    expect(differ.filter((line) => !(`${id} ${line.slice(0, line.indexOf(":") < 0 ? undefined : line.indexOf(":"))}` in CORPUS_ACCEPTED))).toEqual([]);
  }, 120_000);

  it("names one credential and one base URL variable for every surface, the identity's", () => {
    const { manifest, model } = built(resolve("test/fixtures/collision-widgets.yaml"));
    for (const surface of SURFACE_NAMES) expect(manifest.env[surface]).toEqual({ credential: model.identity.credentialEnv, baseUrl: model.identity.baseUrlEnv });
    // Today the Go kit read another prefix (COLLISIONWIDGETS_API_KEY); one name is the point of the model.
    const snapshot = JSON.parse(readFileSync(resolve(DIR, "collision-widgets.json"), "utf8")) as SurfaceManifestV2;
    expect(snapshot.env.go?.credential).not.toBe(model.identity.credentialEnv);
    expect(snapshot.env.ts?.credential).toBe(model.identity.credentialEnv);
  });

  it("keeps each twin's own command and tool on a Box-like route", () => {
    const spec = [
      "openapi: 3.0.3",
      "info: { title: Box Platform API, version: 2.0.0 }",
      "paths:",
      "  /files/{file_id}:",
      "    get:",
      "      operationId: get_files_id",
      "      parameters:",
      "        - { name: file_id, in: path, required: true, schema: { type: string } }",
      "        - { name: fields, in: query, required: false, schema: { type: string } }",
      "      responses:",
      '        "200": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } }',
      "  /files/{file_id}#get_shared_link:",
      "    get:",
      "      operationId: get_files_id#get_shared_link",
      "      parameters:",
      "        - { name: file_id, in: path, required: true, schema: { type: string } }",
      "        - { name: fields, in: query, required: true, schema: { type: string, enum: [shared_link] } }",
      "      responses:",
      '        "200": { description: ok, content: { application/json: { schema: { type: object, properties: { shared_link: { type: string } } } } } }',
      "",
    ].join("\n");
    const { manifest, model } = built("box-like.yaml", spec);
    expect(manifest.operations.map((row) => row.key)).toEqual(["GET /files/{file_id}#get_files_id", "GET /files/{file_id}#get_files_id#get_shared_link"]);
    const [plain, shared] = manifest.operations;
    // One route: the lookup by route today's builder does would give both rows one command and one tool.
    const contracts = [...model.operations.values()];
    expect(contracts[0]!.route).toEqual(contracts[1]!.route);
    expect(plain!.cli?.argv).toEqual(["files", "get"]);
    expect(shared!.cli?.argv).toEqual(["files", "get-files-id-get-shared-link"]);
    expect(plain!.mcp).toEqual({ kind: "mcp", mode: "tool", tool: "box_platform_files_get" });
    expect(shared!.mcp).toEqual({ kind: "mcp", mode: "tool", tool: "box_platform_files_get_files_id_get_shared_link" });
    for (const contract of contracts) {
      const row = manifest.operations.find((candidate) => candidate.key === contract.key)!;
      expect(row.cli?.argv).toEqual(contract.names.cli!.path);
      expect(row.ts?.path).toEqual(contract.names.ts!.path);
    }
  });

  it("binds a surface a collector reported for to what it reported, and leaves out what it did not report", () => {
    const { graph, model } = built(resolve("test/fixtures/client/widgets.yaml"));
    const keys = [...model.operations.keys()];
    const emitted: EmittedSymbols[] = [{ target: "ts", operations: [{ key: keys[0]!, path: ["widgets", "listAll"] }] }];
    const manifest = surfaceManifestOf(model, graph, emitted);
    const rowOf = (key: string) => manifest.operations.find((row) => row.key === key)!;
    expect(rowOf(keys[0]!).ts?.path).toEqual(["widgets", "listAll"]);
    expect(manifest.operations.filter((row) => row.key !== keys[0]).every((row) => row.ts === undefined)).toBe(true);
    // Python had no collector, so it is bound to the model's names.
    expect(rowOf(keys[1]!).python?.path).toEqual(model.operations.get(keys[1]!)!.names.python!.path);
  });

  it("takes the Go emitter's body and params types when they are passed", () => {
    const { graph, model } = built(resolve("test/fixtures/client/widgets.yaml"));
    const key = "POST /widgets" as never;
    const manifest = surfaceManifestOf(model, graph, [], { go: new Map([[key, { body: { type: "WidgetInput", optional: false, encoding: "json" as const } }]]) });
    const row = manifest.operations.find((candidate) => candidate.key === "POST /widgets")!;
    expect(row.go?.body).toEqual({ type: "WidgetInput", optional: false, encoding: "json" });
  });
});

describe("surfaceContractOf", () => {
  it("writes every operation and type with its names on every target, and empty CLI and MCP sections", () => {
    const { model } = built(resolve("examples/harbor/openapi.yaml"));
    const contract = surfaceContractOf(model);
    expect(SURFACE_CONTRACT_FILE).toBe("surface-contract.json");
    expect(contract.schema).toBe("lockstep.surface-contract/v2");
    expect(contract.graph).toBe(model.graph);
    expect(contract.cli).toEqual({ commands: [], exitCodes: [], env: [] });
    expect(contract.mcp).toEqual({ tools: [] });
    expect(contract.identity).toEqual({
      slug: model.identity.slug,
      envPrefix: model.identity.envPrefix,
      credentialEnv: model.identity.credentialEnv,
      baseUrlEnv: model.identity.baseUrlEnv,
      packages: model.identity.packages,
      bins: model.identity.bins,
      version: model.identity.version,
    });
    expect(contract.operations.map((row) => row.key)).toEqual([...model.operations.keys()]);
    for (const row of contract.operations) {
      const planned = model.operations.get(row.key)!;
      expect(row.canonical).toBe(planned.canonical.full);
      for (const target of TARGETS) expect(row.names[target]?.path, `${row.key} ${target}`).toEqual(planned.names[target]?.path);
      expect(row.fields.map((field) => field.id)).toEqual(planned.fields.map((field) => field.id));
      expect(row.response).toBe(planned.response.kind);
      expect(row.paged).toBe(planned.page !== undefined);
    }
    expect(contract.types.map((type) => type.id)).toEqual([...model.types.keys()]);
    expect(contract.types.every((type) => typeof type.names.ts === "string")).toBe(true);
    // Plain data: it survives JSON unchanged.
    expect(JSON.parse(JSON.stringify(contract))).toEqual(contract);
  });
});
