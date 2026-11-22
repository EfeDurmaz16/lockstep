// The adapter (design-pr3 5.3 M1.5, src/legacy-emit/adapter.ts): with the flat style, owner hints off and no lock,
// adapterSurfacePlan over the model planned from an openApi graph is the SurfacePlan buildSurfacePlan builds today,
// and every lookup gives the answer the old decider gives. The old deciders still exist (stage m1-switch deletes
// them), so they are called here: buildSurfacePlan on the frozen v1 IR, and the name ladders on the legacy view
// (toLegacyIr of the same graph), whose operations carry their graph key. No HTTP.
//
// Listed differences, each with its reason; a listed difference that stops occurring fails the test.
// MODEL_CHANGES and LOOKUP_CHANGES: the model names one Ably operation from the pagination the graph infers; the
// legacy view keeps v1's reading, so this is a kit change m1-switch makes. GRAPH_DELTAS: the SurfacePlan against v1
// also differs where the graph reads the spec differently on purpose (test/fixtures/graph-deltas) and the legacy view
// carries the same reading, so the flip makes the kit change. CLI_BODY_FLAGS: body flags the model does not hold.
// Identity: the model decides one credential name and one env prefix (design-pr3 decision 3) where today's surfaces
// each decided their own; the env names and user agents that change are measured in the stage report, not listed
// here, and m1-switch turns them on (M1.7). Every other identity string is compared with its old decider.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openApi } from "../src/graph/lower.js";
import { toLegacyIr } from "../src/graph/legacy.js";
import { componentTypeId } from "../src/graph/schema.js";
import type { ApiGraph } from "../src/graph/types.js";
import type { ApiIR, Operation, Resource } from "../src/ir.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import type { ClientModel } from "../src/client/model.js";
import { operationUnitKeys } from "../src/client/units.js";
import { emptyLock, type LockUnitV2, type LockV2 } from "../src/lock/v2.js";
import type { Digest } from "../src/source/document.js";
import {
  adapterClassicTool,
  adapterCli,
  adapterFieldNames,
  adapterGo,
  adapterGoSymbol,
  adapterIdentity,
  adapterKey,
  adapterMember,
  adapterMethodIds,
  adapterMcpTool,
  adapterNamespacePager,
  adapterPageable,
  adapterRawPagers,
  adapterRawPathParams,
  adapterSurfacePlan,
  legacyNamesOf,
} from "../src/legacy-emit/adapter.js";
import {
  aliasName,
  asyncClientClassName,
  buildSurfacePlan,
  classicToolName,
  clientClassName,
  isPageable,
  kitVersion,
  methodIds,
  methodId,
  nsPagerName,
  pagerMethodId,
  pySchemaAliases,
  resourceAliasMaps,
  schemaAliases,
  surfaceNs,
  uniqueParamNames,
  type SurfacePlan,
} from "../src/legacy-emit/plan.js";
import { cliOperationInputs } from "../src/legacy-emit/cli.js";
import { mcpOperationSeeds, mcpServerAuthSchemes } from "../src/legacy-emit/mcp-code.js";
import { goPackageName } from "../src/go/names.js";
import { generateGoKit, goModulePath } from "../src/go/emit.js";
import { buildCliModel } from "../src/cli-kit/model.js";
import { packageNames } from "../src/package-artifacts.js";
import { kitBrand } from "../src/kit-brand.js";
import { buildMcpServerPlan, mcpServerBinName } from "../src/mcp-server.js";
import { jsIdent, pyIdent } from "../src/ident.js";
import { PY_OPERATION_CONTROL_NAMES, TS_OPERATION_CONTROL_NAMES } from "../src/client/targets/registry.js";
import { namingFromLock } from "../src/lockfile.js";
import { fixtureSpecs } from "./fixtures/graph-infra/graphs.js";
import { parseV1 } from "./support/parse-v1/index.js";

const CONFIG: ClientConfig = { identity: {}, mcpMode: "code", defaultNesting: "flat", readOwnerHints: false };

interface Case { id: string; path: string }

/** The planner's own fixtures beside the top-level ones: client-member.yaml wants the TypeScript member `client`. */
const CLIENT_FIXTURES = ["client-member", "widgets", "widgets-added"].map((name) => ({ id: `client/${name}`, path: `test/fixtures/client/${name}.yaml` }));

function cases(): Case[] {
  const fixtures = [...fixtureSpecs().map(({ id, path }) => ({ id, path })), ...CLIENT_FIXTURES];
  const corpus = process.env.LOCKSTEP_CORPUS_SPECS
    ? Object.entries(JSON.parse(readFileSync(process.env.LOCKSTEP_CORPUS_SPECS, "utf8")) as Record<string, string>).map(([id, path]) => ({ id, path }))
    : [];
  return [...fixtures, ...corpus];
}

interface Planned { graph: ApiGraph; model: ClientModel; legacy: ApiIR }

/** The model planned from the lowered graph, and the legacy view the emitters read. Undefined for a document openApi refuses. */
function planned(path: string): Planned | undefined {
  let graph: ApiGraph;
  try {
    graph = openApi(path, { readOwnerHints: false }).graph;
  } catch {
    return undefined;
  }
  return { graph, model: planClient(graph, CONFIG), legacy: toLegacyIr(graph) };
}

function v1Of(path: string): ApiIR | undefined {
  try {
    return parseV1(path, readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Every leaf where two JSON values differ, as "<path>: a ... b ...". */
function jsonDiff(a: unknown, b: unknown, at: string, out: string[]): void {
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) jsonDiff((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${at}.${key}`, out);
    return;
  }
  out.push(`${at}: adapter ${JSON.stringify(a)} old ${JSON.stringify(b)}`);
}

/** SurfacePlan differences, each row named "<spec> <METHOD path#id> <field path>". */
function planDiffs(id: string, adapter: SurfacePlan, old: SurfacePlan): string[] {
  const out: string[] = [];
  jsonDiff(adapter.operations.map((row) => `${row.method} ${row.path} ${row.operationId}`), old.operations.map((row) => `${row.method} ${row.path} ${row.operationId}`), `${id} * order`, out);
  if (out.length) return out;
  adapter.operations.forEach((row, index) => {
    const label = `${id} ${row.method} ${row.path}#${row.operationId}`;
    jsonDiff(row, old.operations[index], label, out);
  });
  jsonDiff(adapter.namespaces, old.namespaces, `${id} * namespaces`, out);
  return out;
}

/** The label of one diff row: everything before ": adapter". */
function labelOf(diff: string): string {
  return diff.slice(0, diff.indexOf(": adapter"));
}

const PAGED_PRESENCE = "the success is a components/responses ref v1 read as body-less (graph delta response-ref-now-typed, test/fixtures/graph-deltas/ably.json); "
  + "the graph reads the array and infers Link-header paging, so the planner names the operation a list. The legacy view keeps v1's reading "
  + "(no pagination), so this is a kit change m1-switch makes, not the flip";
const ALLOF_BODY = "graph delta array-ref-followed and allof-merged-object (test/fixtures/graph-deltas/pagerduty.json): the body is allOf [$ref .../allOf/0, object], "
  + "which v1 read as a union and the graph as one object, so Python takes it field by field; the legacy view carries the same object";
const ALLOF_REQUIRED = "graph delta allof-merged-object (test/fixtures/graph-deltas/box.json): v1 read allOf [X, { required: [...] }] as X and lost the required names; "
  + "the graph merges them, and the legacy view carries them";
const SINGLETON = "graph delta response-ref-now-typed (test/fixtures/graph-deltas/pagerduty.json): the singleton-read kind comes from the referenced response; "
  + "the legacy view carries the same kind, and no name changes";

const PRESENCE = "ably GET /channels/{channel_id}/presence#getPresenceOfChannel";
const PRESENCE_ROWS = ["semantic.ts.method", "semantic.py.method", "cli.command", "mcp.verb", "docs.method"];

/** SurfacePlan rows that differ from the legacy view the emitters read after the flip: kit changes m1-switch makes. */
const MODEL_CHANGES: Readonly<Record<string, string>> = Object.fromEntries(PRESENCE_ROWS.map((row) => [`${PRESENCE}.${row}`, PAGED_PRESENCE] as const));

/** SurfacePlan rows that differ from the frozen v1 IR: the model's changes, and the graph's intended deltas, which the flip already makes. */
const GRAPH_DELTAS: Readonly<Record<string, string>> = {
  ...MODEL_CHANGES,
  "box POST /sign_requests#post_sign_requests.semantic.py.inputs.body.fields.16.required": ALLOF_REQUIRED,
  "box POST /file_requests/{file_request_id}/copy#post_file_requests_id_copy.semantic.py.inputs.body.fields.6.required": ALLOF_REQUIRED,
  ...Object.fromEntries([
    "GET /enrichment/event_enrichments/default#getAccountDefaultEventEnrichment",
    "GET /event_orchestrations/{id}/router#getOrchPathRouter",
    "GET /event_orchestrations/{id}/unrouted#getOrchPathUnrouted",
    "GET /event_orchestrations/services/{service_id}/active#getOrchActiveStatus",
    "GET /event_orchestrations/{id}/cache_variables/{cache_variable_id}/data#getExternalDataCacheVarDataOnGlobalOrch",
    "GET /event_orchestrations/services/{service_id}/cache_variables/{cache_variable_id}/data#getExternalDataCacheVarDataOnServiceOrch",
  ].map((route) => [`pagerduty ${route}.kind`, SINGLETON] as const)),
  ...Object.fromEntries(["/event_orchestrations/{id}/router#updateOrchPathRouter", "/event_orchestrations/{id}/unrouted#updateOrchPathUnrouted", "/event_orchestrations/services/{service_id}#updateOrchPathService"]
    .flatMap((route) => ["kind", "extraBody", "bodySelector", "fields", "name"].map((field) => [`pagerduty PUT ${route}.semantic.py.inputs.body.${field}`, ALLOF_BODY] as const))),
};

const seenDeltas = new Set<string>();
const seenChanges = new Set<string>();
const all = cases();
/** A listed row is checked for staleness only when its spec ran: corpus specs need LOCKSTEP_CORPUS_SPECS. */
const ran = new Set(all.map((entry) => entry.id));

describe("adapterSurfacePlan equals buildSurfacePlan", () => {
  it.each(all.map((entry) => [entry.id, entry.path] as const))("%s", (id, path) => {
    const v1 = v1Of(path);
    const plan = planned(path);
    if (!v1 || !plan) {
      // Both readers refuse the same documents (overlays, lock files, GraphQL).
      expect(Boolean(v1)).toBe(Boolean(plan));
      return;
    }
    const adapter = adapterSurfacePlan(plan.model, plan.graph);
    // Against the legacy view the emitters read after the flip: exact but for the model's listed changes.
    const changes = planDiffs(id, adapter, buildSurfacePlan(plan.legacy));
    for (const diff of changes) seenChanges.add(labelOf(diff));
    expect(changes.filter((diff) => !(labelOf(diff) in MODEL_CHANGES))).toEqual([]);
    // Against the frozen v1 IR: exact but for those and the graph's intended deltas.
    const diffs = planDiffs(id, adapter, buildSurfacePlan(v1));
    for (const diff of diffs) seenDeltas.add(labelOf(diff));
    expect(diffs.filter((diff) => !(labelOf(diff) in GRAPH_DELTAS))).toEqual([]);
  }, 120_000);

  it("every listed difference still occurs", () => {
    const stale = (listed: Readonly<Record<string, string>>, seen: Set<string>): string[] =>
      Object.keys(listed).filter((label) => ran.has(label.split(" ")[0]!) && !seen.has(label));
    expect(stale(MODEL_CHANGES, seenChanges)).toEqual([]);
    expect(stale(GRAPH_DELTAS, seenDeltas)).toEqual([]);
  });
});

/* ------------------------------------------------------------------------
 * Each lookup against the old decider, on the legacy view of the same graph.
 * --------------------------------------------------------------------- */

interface Row { resource: Resource; op: Operation; key: ReturnType<typeof adapterKey> }

function rowsOf(api: ApiIR): Row[] {
  return api.resources.flatMap((resource) => resource.operations.map((op) => ({ resource, op, key: adapterKey(op) })));
}

const PAGED_LOOKUPS = ["ts.method", "python.method", "mcp.classic", "mcp.tool", "go", "cli.command"];
const PRESENCE_KEY = "ably GET /channels/{channel_id}/presence";

/** Lookups that differ from the old decider on the legacy view: the model's one change, as in MODEL_CHANGES. */
const LOOKUP_CHANGES: Readonly<Record<string, string>> = Object.fromEntries(PAGED_LOOKUPS.map((lookup) => [`${PRESENCE_KEY} ${lookup}`, PAGED_PRESENCE] as const));

const UNION_BODY = "the CLI offers flags for a union body read through its first object variant (cli-kit bodyOptions over asObject); the contract passes a union body whole";
const CHILD_FLAG = "a body object with at most 12 fields gets dotted child flags, and the child `rule.id` takes --body-rule-id before the top-level `rule_id`; the contract holds top-level fields only";

/**
 * CLI body flags the model does not hold: cli-kit's bodyOptions keeps deciding body flags (it runs after every
 * parameter, so the parameter flags the adapter gives are exact). Absent in the model, present in the kit.
 */
const CLI_BODY_FLAGS: Readonly<Record<string, string>> = {
  "union-body PUT /restrictions cli.bodyFlags": UNION_BODY,
  "deepgram POST /v1/read cli.bodyFlags": UNION_BODY,
  "pagerduty PUT /event_orchestrations/{id}/cache_variables/{cache_variable_id}/data cli.bodyFlags": UNION_BODY,
  "pagerduty PUT /event_orchestrations/services/{service_id}/cache_variables/{cache_variable_id}/data cli.bodyFlags": UNION_BODY,
  "pagerduty POST /templates/{id}/render cli.bodyFlags": UNION_BODY,
  "pagerduty PUT /rulesets/{id}/rules/{rule_id} cli.bodyFlags": CHILD_FLAG,
  "pagerduty PUT /services/{id}/rules/{rule_id} cli.bodyFlags": CHILD_FLAG,
};

const seenLookups = new Set<string>();

/** Old and new answers per lookup, as "<spec> <key> <lookup>: adapter ... old ...". */
function lookupDiffs(id: string, plan: Planned): string[] {
  const { model, graph, legacy } = plan;
  const out: string[] = [];
  const note = (key: string, lookup: string, adapter: unknown, old: unknown): void => {
    if (JSON.stringify(adapter) !== JSON.stringify(old)) out.push(`${id} ${key} ${lookup}: adapter ${JSON.stringify(adapter)} old ${JSON.stringify(old)}`);
  };
  const rows = rowsOf(legacy);
  // The naming plan every emitter threads (generateSurfaces and buildSurfacePlan read it from the lock; there is none here).
  const naming = namingFromLock(legacy, undefined, undefined);
  for (const [target, lang] of [["ts", "js"], ["python", "py"]] as const) {
    const ids = methodIds(legacy, lang, true, naming);
    const aliases = resourceAliasMaps(legacy, lang, true, ids, naming);
    const raw = adapterMethodIds(model, target);
    const pagers = adapterRawPagers(model, target);
    // pagerMethodId keeps its state per ids map: a fresh map, primary then deprecated per paged operation, as the SDK emitters call it.
    const pagerIds = methodIds(legacy, lang, true, naming);
    const control = lang === "js" ? TS_OPERATION_CONTROL_NAMES : PY_OPERATION_CONTROL_NAMES;
    const nsOf = (resource: Resource, op: Operation): string => surfaceNs(op, lang, naming, resource.name);
    for (const { resource, op, key } of rows) {
      const member = adapterMember(model, key, target);
      note(key, `${target}.methodId`, raw.get(key), methodId(op, lang, true, ids, resource.name));
      note(key, `${target}.namespace`, member.namespace, nsOf(resource, op));
      note(key, `${target}.method`, member.method, aliasName(aliases, resource, op));
      note(key, `${target}.rawPathParams`, adapterRawPathParams(graph, key, target).map((row) => row.name), uniqueParamNames(op.pathParams, lang === "js" ? jsIdent : pyIdent, control));
      note(key, `${target}.rawPagers`, pagers.get(key), isPageable(op, legacy.schemas)
        ? { primary: pagerMethodId(op, lang, true, pagerIds, resource.name, "primary"), deprecated: pagerMethodId(op, lang, true, pagerIds, resource.name, "deprecated") }
        : undefined);
    }
    // nsPagerName: one paged list in a namespace keeps `paginate`; Python has none for a list paged through its body.
    const perNamespace = new Map<string, number>();
    for (const { resource, op } of rows) if (isPageable(op, legacy.schemas)) perNamespace.set(nsOf(resource, op), (perNamespace.get(nsOf(resource, op)) ?? 0) + 1);
    for (const { resource, op, key } of rows) {
      const pageable = isPageable(op, legacy.schemas) && !(lang === "py" && op.pagination?.location === "body");
      const old = pageable ? nsPagerName(lang, aliasName(aliases, resource, op), perNamespace.get(nsOf(resource, op)) === 1) : undefined;
      note(key, `${target}.namespacePager`, adapterNamespacePager(model, key, target), old);
    }
  }
  for (const { op, key } of rows) {
    note(key, "pageable", adapterPageable(model, key), isPageable(op, legacy.schemas));
    const tsFields = adapterFieldNames(model, key, "ts");
    note(key, "ts.pathParams", op.pathParams.map((param) => tsFields.get(`path:${param.name}`)), uniqueParamNames(op.pathParams, jsIdent, TS_OPERATION_CONTROL_NAMES));
  }
  // classicToolName, in the order classic mode's mcp.ts declares the tools.
  const taken = new Set<string>();
  const tsAliases = resourceAliasMaps(legacy, "js", true, methodIds(legacy, "js", true, naming), naming);
  for (const { resource, op, key } of rows) note(key, "mcp.classic", adapterClassicTool(model, key), classicToolName(surfaceNs(op, "js", naming, resource.name), aliasName(tsAliases, resource, op), taken));
  // The MCP server's tools: buildMcpServerPlan rows are in seed order, one per operation.
  const version = kitVersion(legacy);
  const names = packageNames(legacy);
  // The emitters now read the model (m1-switch): their tables must carry the adapter's names.
  const viewNames = legacyNamesOf(legacy, graph, model);
  const server = buildMcpServerPlan(legacy, mcpOperationSeeds(legacy, viewNames), { version, authSchemes: mcpServerAuthSchemes(legacy), bin: mcpServerBinName(names.npmBin) });
  rows.forEach(({ key }, index) => note(key, "mcp.tool", adapterMcpTool(model, key), server.operations[index]?.tool));
  // goMethodNames: the names the generated Go module carries (goSymbolFor is measured apart: it guesses them).
  const goPlan = generateGoKit(legacy, { planned: viewNames, version, product: clientClassName(legacy).replace(/Client$/, "") || legacy.name }).plan;
  const ops = legacy.resources.flatMap((resource) => resource.operations);
  const go = new Map(goPlan.operations.flatMap((row) => (ops[row.index] ? [[ops[row.index]!, `${row.service}.${row.method}`] as const] : [])));
  for (const { op, key } of rows) {
    note(key, "go", adapterGoSymbol(model, key), go.get(op));
    if (go.has(op)) note(key, "go.service", adapterGo(model, key)?.service, go.get(op)!.split(".")[0]);
  }
  // cliNames and FlagNames: the command table the CLI ships.
  const cli = buildCliModel({ api: legacy, bin: names.npmBin, version, operations: cliOperationInputs(legacy, viewNames) });
  rows.forEach(({ key }, index) => {
    const command = cli.commands[index]!;
    const planned = adapterCli(model, key);
    note(key, "cli.command", [planned.group, planned.command], [command.resource, command.name]);
    note(key, "cli.all", planned.all, command.pager !== undefined);
    const plannedFlags = (body: boolean): Record<string, string> => Object.fromEntries([...planned.flags].filter(([field]) => field !== "body" && field.startsWith("body:") === body));
    const shipped = (body: boolean): Record<string, string> => Object.fromEntries(command.options
      .filter((option) => (option.in === "body") === body && !(option.bodyPath && option.bodyPath.length > 1))
      .map((option) => [`${option.in}:${option.wire}`, option.flag] as const));
    note(key, "cli.flags", plannedFlags(false), shipped(false));
    note(key, "cli.bodyFlags", plannedFlags(true), shipped(true));
  });
  // Identity strings that keep today's value: product, packages, bins, classes, version, the Go package and module.
  const identity = adapterIdentity(model);
  note("*", "brand.product", identity.brand.product, kitBrand(legacy).product);
  note("*", "packages", identity.packages, names);
  note("*", "clientClass", [identity.clientClass.ts, identity.clientClass.pythonAsync], [clientClassName(legacy), asyncClientClassName(legacy)]);
  note("*", "version", identity.version, version);
  const goPackage = goPackageName(clientClassName(legacy).replace(/Client$/, "") || legacy.name);
  note("*", "go.package", identity.go.packageName, goPackage);
  note("*", "go.module", identity.go.module, goModulePath(goPackage, undefined, version));
  note("*", "mcp.bin", identity.mcp.bin, server.identity.bin);
  // spellTypes against schemaAliases and pySchemaAliases: every component type name, per SDK.
  for (const [target, aliases] of [["ts", schemaAliases(legacy)], ["python", pySchemaAliases(legacy)]] as const) {
    for (const [name, alias] of aliases) note(`type ${name}`, `${target}.typeName`, model.types.get(componentTypeId(name))?.names[target]?.name, alias);
  }
  return out;
}

describe("each lookup equals the old decider", () => {
  it.each(all.map((entry) => [entry.id, entry.path] as const))("%s", (id, path) => {
    const plan = planned(path);
    if (!plan) return;
    const diffs = lookupDiffs(id, plan);
    for (const diff of diffs) seenLookups.add(labelOf(diff));
    expect(diffs.filter((diff) => !(labelOf(diff) in LOOKUP_CHANGES) && !(labelOf(diff) in CLI_BODY_FLAGS))).toEqual([]);
  }, 120_000);

  it("every listed lookup difference still occurs", () => {
    expect(Object.keys({ ...LOOKUP_CHANGES, ...CLI_BODY_FLAGS }).filter((label) => ran.has(label.split(" ")[0]!) && !seenLookups.has(label))).toEqual([]);
  });
});

/* ------------------------------------------------------------------------
 * Identity: one credential name, one env prefix.
 * --------------------------------------------------------------------- */

describe("identity through the adapter", () => {
  it.each(all.map((entry) => [entry.id, entry.path] as const))("%s: every surface reads one credential name and one base URL name", (_id, path) => {
    const plan = planned(path);
    if (!plan) return;
    const identity = adapterIdentity(plan.model);
    const credential = new Set([identity.brand.apiKeyEnv, identity.ts.tokenEnv, identity.python.tokenEnv, identity.go.tokenEnv, identity.cli.env.apiKey, identity.mcp.tokenEnv]);
    const baseUrl = new Set([identity.brand.baseUrlEnv, identity.ts.baseUrlEnv, identity.python.baseUrlEnv, identity.go.baseUrlEnv, identity.cli.env.baseUrl, identity.mcp.baseUrlEnv]);
    expect([...credential]).toEqual([plan.model.identity.credentialEnv]);
    expect([...baseUrl]).toEqual([plan.model.identity.baseUrlEnv]);
    expect(plan.model.identity.credentialEnv).toBe(`${plan.model.identity.envPrefix}_API_KEY`);
    expect(identity.python.logEnv).toBe(`${plan.model.identity.envPrefix}_LOG`);
  });
});

describe("the TypeScript resource classes own the member `client`", () => {
  it("an operation that wants it steps to its fallback on TypeScript and keeps it on Python, as resourceAliasMaps does", () => {
    const plan = planned("test/fixtures/client/client-member.yaml")!;
    const key = "GET /widgets/{id}/client";
    expect(plan.model.operations.get(key as never)!.canonical.full).toBe("widgets.client");
    expect(adapterMember(plan.model, key as never, "ts")).toEqual({ namespace: "widgets", method: "clientWidget", path: ["widgets", "clientWidget"] });
    expect(adapterMember(plan.model, key as never, "python")).toEqual({ namespace: "widgets", method: "client", path: ["widgets", "client"] });
    // The old decider says the same (the lookup test above compares every operation; this one names the case).
    const naming = namingFromLock(plan.legacy, undefined, undefined);
    const [row] = rowsOf(plan.legacy).filter((entry) => entry.key === key);
    const aliases = resourceAliasMaps(plan.legacy, "js", true, methodIds(plan.legacy, "js", true, naming), naming);
    expect(aliasName(aliases, row!.resource, row!.op)).toBe("clientWidget");
  });
});

/* ------------------------------------------------------------------------
 * A lock: pins win in the projection too.
 * --------------------------------------------------------------------- */

describe("pins in a LockV2 reach the SurfacePlan", () => {
  it("ts and python pins replace the planned method names and leave the rest as planned", () => {
    const path = "examples/harbor/openapi.yaml";
    const plan = planned(path)!;
    const [first, second] = [...plan.model.operations.values()];
    const units: Record<string, LockUnitV2> = {};
    const keys = operationUnitKeys(plan.graph);
    for (const [contract, ts, python] of [[first!, "fetchEverything", "fetch_everything"], [second!, "makeOne", "make_one"]] as const) {
      const key = keys.get(contract.key)!;
      units[key] = {
        kind: "operation",
        key,
        contract: "" as Digest,
        symbols: {
          ts: { name: ts, path: [contract.names.ts!.path[0]!, ts] },
          python: { name: python, path: [contract.names.python!.path[0]!, python] },
        },
        route: contract.key,
        polishVersion: "",
        modelId: "",
        promptHash: "",
      };
    }
    const lock: LockV2 = { ...emptyLock(), graph: plan.model.graph, units };
    const pinned = planClient(plan.graph, CONFIG, lock);
    const projected = adapterSurfacePlan(pinned, plan.graph);
    const unpinned = adapterSurfacePlan(plan.model, plan.graph);
    const row = (surface: SurfacePlan, key: string) => surface.operations[[...pinned.operations.keys()].indexOf(key as never)]!;
    expect(row(projected, first!.key).semantic.ts.method).toBe("fetchEverything");
    expect(row(projected, first!.key).semantic.py.method).toBe("fetch_everything");
    expect(row(projected, second!.key).semantic.ts.method).toBe("makeOne");
    expect(row(projected, second!.key).semantic.py.method).toBe("make_one");
    expect(adapterMember(pinned, first!.key, "ts")).toEqual({ namespace: first!.names.ts!.path[0], method: "fetchEverything", path: [first!.names.ts!.path[0], "fetchEverything"] });
    // Every other operation, and the raw ids, are as planned without the lock.
    const others = (surface: SurfacePlan) => surface.operations.filter((_entry, at) => at > 1).map((entry) => [entry.semantic.ts.method, entry.semantic.py.method]);
    expect([...pinned.operations.keys()].slice(0, 2)).toEqual([first!.key, second!.key]);
    expect(others(projected)).toEqual(others(unpinned));
    expect(projected.operations.map((entry) => entry.raw)).toEqual(unpinned.operations.map((entry) => entry.raw));
  });
});
