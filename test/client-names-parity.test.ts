// The M1.4 name parity test (design-pr3 5.3 and 6.2): with the flat style, owner hints off and no lock,
// planClient gives exactly the names today's emitters give, read from the surface-manifest v2 snapshots
// captured at 6f9db3e6 (test/fixtures/name-parity): the TypeScript and Python resource paths and methods,
// the Python pagers and keyword names, the Go services, methods and pagers, the CLI commands,
// positionals and flags, the MCP server tool names, the docs names, and the classic MCP tool names
// (classicToolName over the snapshot's TypeScript names, the rule classic mode's mcp.ts applies).
// Two variants, no HTTP: graphs from graphFromLegacyIr over the frozen v1 parser, and graphs from
// openApi (loadApi, lowerApi), the graphs the product path builds after the flip.
//
// Every difference is either fixed or listed in ACCEPTED below with its reason. A listed difference
// that stops occurring fails the test too, so the list never goes stale.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { classicToolBase } from "../src/client/names/collisions.js";

/** The classic tool-name rule on snapshot names (the old plan.ts classicToolName, now classicToolNames): the base, `_2` on a repeat. */
function classicToolName(ns: string, verb: string, taken: Set<string>): string {
  const base = classicToolBase(ns, verb);
  let name = base;
  for (let i = 2; taken.has(name); i += 1) name = `${base.slice(0, 61)}_${i}`;
  taken.add(name);
  return name;
}
import { planClient, type ClientConfig } from "../src/client/plan.js";
import type { ClientModel } from "../src/client/model.js";
import { openApi } from "../src/graph/lower.js";
import type { ApiGraph } from "../src/graph/types.js";
import { legacyGraph } from "./fixtures/graph-infra/graphs.js";
import { corpusSpecs } from "./support/corpus.js";

interface Kw { wire: string; name: string }
interface SnapshotOp {
  key: string;
  ts?: { path: string[] };
  python?: {
    path: string[];
    kwargs: { path: Kw[]; query: Kw[]; headers: Kw[]; cookies: Kw[]; body?: { mode: "fields"; fields: Kw[] } | { mode: "value"; name: string } };
    pager?: { path: string[] };
  };
  go?: { service: string; method: string; pager?: string };
  cli?: { argv: string[]; positionals: string[]; flags: Record<string, string> };
  mcp?: { mode: string; tool?: string };
  docs?: { resource: string; method: string };
}
interface Snapshot { operations: SnapshotOp[] }
interface IndexEntry { spec?: string; corpus?: string; code: boolean; classic: boolean }

const DIR = resolve("test/fixtures/name-parity");
const INDEX = JSON.parse(readFileSync(resolve(DIR, "index.json"), "utf8")) as { specs: Record<string, IndexEntry> };

const CONFIG: ClientConfig = { identity: {}, mcpMode: "code", defaultNesting: "flat", readOwnerHints: false };

const PATH_ORDER = "path fields in URL order; Python declares them in spec order";

/**
 * Differences accepted on purpose, keyed "<spec id> <operation key> <field>", for both variants.
 * Contract fields list path parameters in URL order (design-pr3 4.10), the order the CLI already takes
 * them. The legacy Python SDK lists them in declared order. Names are equal; the adapter keeps Python's
 * declared order (src/legacy-emit/adapter.ts), so no kit changes.
 */
const BODY_PAGER = "a list paged through its request body: the Python SDK always emitted its namespace pager, and the surface plan "
  + "the snapshot was read from left the pager out; the model plans it since 4814e29b (test/pager-required-args.test.ts), so the kit "
  + "is unchanged and only the snapshot's record differs. Seen when this block ran on the re-fetched smoke corpus in the fix review";

const ACCEPTED: Readonly<Record<string, string>> = {
  "cli-path-order GET /orgs/{org_id}/requests/{id} python.pathOrder": PATH_ORDER,
  "cli-path-order DELETE /orgs/{org_id}/requests/{id} python.pathOrder": PATH_ORDER,
  "square GET /v2/loyalty/programs/{program_id}/promotions/{promotion_id} python.pathOrder": PATH_ORDER,
  "square POST /v2/loyalty/programs/{program_id}/promotions/{promotion_id}/cancel python.pathOrder": PATH_ORDER,
  "pagerduty GET /incidents/types/{type_id_or_name}/custom_fields/{field_id}/field_options/{field_option_id} python.pathOrder": PATH_ORDER,
  "pagerduty PUT /incidents/types/{type_id_or_name}/custom_fields/{field_id}/field_options/{field_option_id} python.pathOrder": PATH_ORDER,
  "pagerduty DELETE /incidents/types/{type_id_or_name}/custom_fields/{field_id}/field_options/{field_option_id} python.pathOrder": PATH_ORDER,
  "pagerduty GET /standards/scores/{resource_type}/{id} python.pathOrder": PATH_ORDER,
  "pagerduty POST /analytics/metrics/users/all python.pager": BODY_PAGER,
};

const ALLOF_BODY = "intended graph delta array-ref-followed and allof-merged-object (test/fixtures/graph-deltas/pagerduty.json): "
  + "the body is allOf [$ref .../OrchestrationGlobal/allOf/0, object]; v1 never followed a ref into an array and read a union, "
  + "the graph merges one object, so Python takes the body field by field; the legacy view carries the same object, so the flip makes this kit change";
const RESPONSE_REF = "the success is a components/responses ref v1 read as body-less (intended graph delta response-ref-now-typed, "
  + "test/fixtures/graph-deltas/ably.json); the graph reads the array and infers Link-header paging, so the planner names it a list. "
  + "The legacy view keeps v1's reading, so this one is a kit change m1-switch makes, not the flip";

/**
 * Differences the lowered graphs add, each one caused by an intended delta of the graph against v1 (design-pr3 4.9).
 * The legacy view carries the PagerDuty bodies too, so the flip makes that kit change; the Ably name follows the model.
 */
const ACCEPTED_LOWERED: Readonly<Record<string, string>> = {
  ...ACCEPTED,
  "pagerduty PUT /event_orchestrations/{id}/router python.kwargs": ALLOF_BODY,
  "pagerduty PUT /event_orchestrations/{id}/unrouted python.kwargs": ALLOF_BODY,
  "pagerduty PUT /event_orchestrations/services/{service_id} python.kwargs": ALLOF_BODY,
  "ably GET /channels/{channel_id}/presence ts.path": RESPONSE_REF,
  "ably GET /channels/{channel_id}/presence python.path": RESPONSE_REF,
  "ably GET /channels/{channel_id}/presence go": RESPONSE_REF,
  "ably GET /channels/{channel_id}/presence cli.argv": RESPONSE_REF,
  "ably GET /channels/{channel_id}/presence mcp.tool": RESPONSE_REF,
  "ably GET /channels/{channel_id}/presence mcp.classic": RESPONSE_REF,
  "ably GET /channels/{channel_id}/presence docs": RESPONSE_REF,
};

/** Keyword names by wire name, sorted: names are compared here, the order of path keywords separately. */
function kwMap(rows: readonly Kw[] | undefined): Record<string, string> {
  return Object.fromEntries((rows ?? []).map((row) => [row.wire, row.name] as const).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
}

/** The model's Python keyword names, in the snapshot's shape. */
function plannedKwargs(model: ClientModel, key: string): Record<string, unknown> {
  const contract = model.operations.get(key as never)!;
  const by = (location: string): Record<string, string> => kwMap(
    contract.fields.filter((field) => field.in === location && field.symbols.python).map((field) => ({ wire: field.wire, name: field.symbols.python!.name })),
  );
  const body = contract.body
    ? contract.body.mode === "fields"
      ? { mode: "fields", fields: by("body") }
      : { mode: "value", name: "body" }
    : undefined;
  return { path: by("path"), query: by("query"), headers: by("header"), cookies: by("cookie"), ...(body ? { body } : {}) };
}

function snapshotKwargs(op: SnapshotOp): Record<string, unknown> {
  const kwargs = op.python!.kwargs;
  const body = kwargs.body ? (kwargs.body.mode === "fields" ? { mode: "fields", fields: kwMap(kwargs.body.fields) } : { mode: "value", name: kwargs.body.name }) : undefined;
  return { path: kwMap(kwargs.path), query: kwMap(kwargs.query), headers: kwMap(kwargs.headers), cookies: kwMap(kwargs.cookies), ...(body ? { body } : {}) };
}

/** The CLI flag per wire name, first wins, as the manifest's cliBinding keys them. */
function plannedFlags(model: ClientModel, key: string): Record<string, string> {
  const contract = model.operations.get(key as never)!;
  const flags: Record<string, string> = {};
  for (const field of contract.fields) {
    if (field.in === "path" || field.in === "body") continue;
    const flag = field.symbols.cli?.name;
    if (flag && !(field.wire in flags)) flags[field.wire] = `--${flag}`;
  }
  return flags;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

/** Every difference between the planned names and one snapshot, as "<id> <key> <field>: planned ... snapshot ...". */
function differences(id: string, model: ClientModel, snapshot: Snapshot): string[] {
  const out: string[] = [];
  const note = (key: string, field: string, planned: unknown, held: unknown): void => {
    if (json(planned) !== json(held)) out.push(`${id} ${key} ${field}: planned ${json(planned)} snapshot ${json(held)}`);
  };
  const keys = [...model.operations.keys()];
  note("*", "operations", keys, snapshot.operations.map((op) => op.key));
  // The manifest builder (src/surface/manifest.ts, PR 1) looks the CLI command and the MCP tool up by route, the
  // method and wire path without the "#operationId" suffix, so twins on one route all show the last twin's command
  // and tool. The same lookup is applied to the planned side. Per operation, the planned commands and tools equal the
  // emitted cli.ts command table and mcp-server.ts OPERATIONS rows (checked on Box, Square and PagerDuty).
  const lastOnRoute = new Map<string, string>();
  for (const [key, contract] of model.operations) lastOnRoute.set(`${contract.route.method.toUpperCase()} ${contract.route.path}`, key);
  const classicTaken = new Set<string>();
  for (const op of snapshot.operations) {
    const contract = model.operations.get(op.key as never);
    if (!contract) continue;
    const names = contract.names;
    const routed = model.operations.get(lastOnRoute.get(`${contract.route.method.toUpperCase()} ${contract.route.path}`) as never)!;
    if (op.ts) {
      note(op.key, "ts.path", names.ts?.path, op.ts.path);
      note(op.key, "mcp.classic", contract.mcp.classicTool, classicToolName(op.ts.path[0]!, op.ts.path[1]!, classicTaken));
    }
    if (op.python) {
      note(op.key, "python.path", names.python?.path, op.python.path);
      note(op.key, "python.pager", contract.page?.symbols.python?.path, op.python.pager?.path);
      note(op.key, "python.kwargs", plannedKwargs(model, op.key), snapshotKwargs(op));
      note(op.key, "python.pathOrder", contract.fields.filter((field) => field.in === "path").map((field) => field.wire), op.python.kwargs.path.map((row) => row.wire));
    }
    note(op.key, "go", names.go ? [names.go.path[0], names.go.name] : undefined, op.go ? [op.go.service, op.go.method] : undefined);
    if (op.go) note(op.key, "go.pager", contract.page?.symbols.go?.name, op.go.pager);
    if (op.cli) {
      note(op.key, "cli.argv", routed.names.cli?.path, op.cli.argv);
      note(op.key, "cli.positionals", routed.fields.filter((field) => field.in === "path").map((field) => field.wire), op.cli.positionals);
      note(op.key, "cli.flags", plannedFlags(model, routed.key), op.cli.flags);
    }
    if (op.mcp?.tool) note(op.key, "mcp.tool", routed.names.mcp?.name, op.mcp.tool);
    if (op.docs) note(op.key, "docs", names.docs?.path, [op.docs.resource, op.docs.method]);
  }
  return out;
}

type GraphOf = (path: string) => ApiGraph;

const VARIANTS: ReadonlyArray<{ name: string; graphOf: GraphOf; accepted: Readonly<Record<string, string>> }> = [
  { name: "graphs from the legacy IR", graphOf: (path) => legacyGraph(path).graph, accepted: ACCEPTED },
  { name: "graphs from openApi", graphOf: (path) => openApi(path, { readOwnerHints: false }).graph, accepted: ACCEPTED_LOWERED },
];

function check(id: string, path: string, graphOf: GraphOf): { diffs: string[]; operations: number } {
  const model = planClient(graphOf(path), CONFIG);
  const snapshot = JSON.parse(readFileSync(resolve(DIR, `${id}.json`), "utf8")) as Snapshot;
  return { diffs: differences(id, model, snapshot), operations: snapshot.operations.length };
}

const fixtures = Object.entries(INDEX.specs).filter(([, entry]) => entry.spec && entry.code);
const corpus = Object.entries(INDEX.specs).filter(([, entry]) => entry.corpus && entry.code);

for (const variant of VARIANTS) {
  const seen = new Set<string>();
  /** Corpus specs this run checked: an accepted difference is expected only on a spec that ran. */
  const ran = new Set<string>();
  const unexplained = (diffs: readonly string[]): string[] => diffs.filter((diff) => !(diff.slice(0, diff.indexOf(":")) in variant.accepted));

  describe(`name parity with today's emitters (M1.4), ${variant.name}`, () => {
    it.each(fixtures.map(([id, entry]) => [id, entry.spec!] as const))("%s", (id, spec) => {
      const { diffs } = check(id, resolve(spec), variant.graphOf);
      for (const diff of diffs) seen.add(diff.slice(0, diff.indexOf(":")));
      expect(unexplained(diffs)).toEqual([]);
    });
  });

  describe.runIf(process.env.LOCKSTEP_CORPUS_SPECS)(`name parity on the smoke corpus (M1.4), ${variant.name}`, () => {
    const paths = corpusSpecs(`client-names-parity (${variant.name})`);
    it.each(corpus.filter(([id]) => paths[id]).map(([id]) => [id, paths[id]!] as const))("%s", (id, path) => {
      ran.add(id);
      const { diffs } = check(id, path, variant.graphOf);
      for (const diff of diffs) seen.add(diff.slice(0, diff.indexOf(":")));
      expect(unexplained(diffs)).toEqual([]);
    }, 120_000);
  });

  describe(`the accepted differences, ${variant.name}`, () => {
    it("every accepted difference still occurs, so the list stays short and true", () => {
      const corpusIds = new Set(corpus.map(([id]) => id));
      const checked = Object.keys(variant.accepted).filter((entry) => !corpusIds.has(entry.split(" ")[0]!) || ran.has(entry.split(" ")[0]!));
      expect(checked.filter((entry) => !seen.has(entry))).toEqual([]);
    });
  });
}
