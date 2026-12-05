/**
 * The model as the kit's two surface files (design-pr3 3.13, M2.4, client half):
 * surface-manifest.v2.json, the binding a wirekit host needs to call each
 * operation on each surface, and surface-contract.json, the public surface as
 * data for diff, bump and the black-box audit.
 *
 * The kernel (src/surface/manifest.ts) takes the manifest's contents as plain
 * data and only validates and sorts them (design-pr3 3.13); this module builds
 * that data from the model. Every row is keyed by the full operation key, so
 * twin operations on one route keep their own command and tool.
 *
 * Pure: no file read, no environment.
 */
import type { EmittedSymbol, EmittedSymbols } from "./bind.js";
import type { ClientModel, KitIdentity, OperationContract, ResponseShape, Safety, WireField } from "./model.js";
import type { JsonValue } from "../source/json.js";
import { TARGETS, type TargetId } from "./targets/registry.js";
import { indexGraph } from "../graph/index.js";
import type { ApiGraph, GraphIndex, OperationNode, TypeId, Use } from "../graph/types.js";
import { declaredPathWires, sentMedia } from "../graph/resolve.js";
import type { OperationKey } from "../match/key.js";
import { buildSurfaceManifest, SURFACE_NAMES, type SurfaceManifestV2, type SurfaceName, type SurfaceOperationV2 } from "../surface/manifest.js";
import type { KwField, OpBinding } from "../wirekit/protocol.js";
import type { Digest } from "../source/document.js";

type GoBinding = Extract<OpBinding, { kind: "go" }>;

/**
 * Go-only call details the Go emitter decides and the model does not hold (a
 * field one target needs alone stays in that target's emitter, risk 7): the
 * body's Go type, the params struct, and the path argument scalars when the
 * emitter read them differently. Absent, the Go row names the service, the
 * method, the path arguments as the graph types them, and the pager.
 */
export interface SurfaceBindingExtras {
  go?: ReadonlyMap<OperationKey, Partial<Pick<GoBinding, "pathArgs" | "body" | "params">>>;
  /**
   * The renderer that wrote the kit's MCP server (src/surfaces/registry.ts). "contract": every operation is bound
   * as its own tool, by the name the model planned (OperationContract.mcp.tool). Absent or "legacy": the tool the
   * legacy server reported, else the code-mode call.
   */
  mcpRenderer?: "legacy" | "contract";
}

/** Where a kit puts its package entry points (the emitters' layout). */
const TS_ENTRY = "dist/sdk/index.mjs";
const PY_IMPORT_ROOT = "src";
const GO_DIR = "go";
const GO_CONSTRUCTOR = "NewClient";

/** The Go scalar of a path argument: a scalar or enum keeps its kind, anything else is taken as a string segment. */
function goScalarOf(use: Use, index: GraphIndex): GoBinding["pathArgs"][number]["scalar"] {
  const resolved = index.resolve(use);
  const shape = resolved.decl?.shape;
  const kind = resolved.scalar?.kind ?? (shape?.kind === "scalar" ? shape.scalar.kind : shape?.kind === "enum" ? shape.base : undefined);
  if (kind === "integer") return "int64";
  if (kind === "number") return "float64";
  if (kind === "boolean") return "bool";
  return "string";
}

function kwOf(fields: readonly WireField[], target: "python"): KwField[] {
  return fields.flatMap((field) => {
    const name = field.symbols[target]?.name;
    return name ? [{ wire: field.wire, name }] : [];
  });
}

/** What one collector reported per operation, by target. A target nobody reported for is read from the model. */
function reportedBy(emitted: readonly EmittedSymbols[]): Map<TargetId, Map<OperationKey, EmittedSymbol>> {
  const out = new Map<TargetId, Map<OperationKey, EmittedSymbol>>();
  for (const set of emitted) {
    const rows = out.get(set.target) ?? new Map<OperationKey, EmittedSymbol>();
    for (const row of set.operations) rows.set(row.key, row);
    out.set(set.target, rows);
  }
  return out;
}

function surfaceRow(
  contract: OperationContract,
  node: OperationNode,
  index: GraphIndex,
  account: Map<TargetId, Map<OperationKey, EmittedSymbol>>,
  extras: SurfaceBindingExtras | undefined,
): SurfaceOperationV2 {
  const boundPathOf = (target: TargetId): readonly string[] | undefined => {
    const reported = account.get(target);
    return reported ? reported.get(contract.key)?.path : contract.names[target]?.path;
  };
  // A binding the emitter reported (EmittedSymbol.binding, A10) outranks the one derived below.
  const reportedBinding = <K extends "ts" | "python" | "go">(target: K): Extract<OpBinding, { kind: K }> | undefined => {
    const binding = account.get(target)?.get(contract.key)?.binding;
    return binding?.kind === target ? (binding as Extract<OpBinding, { kind: K }>) : undefined;
  };
  const boundPagerOf = (target: TargetId): readonly string[] | undefined => {
    const reported = account.get(target);
    return reported ? reported.get(contract.key)?.pager : contract.page?.symbols[target]?.path;
  };
  const byWire = new Map(contract.fields.filter((field) => field.in === "path").map((field) => [field.wire, field] as const));
  const declared = declaredPathWires(node);
  const fieldsIn = (location: WireField["in"]): WireField[] => contract.fields.filter((field) => field.in === location);
  const sendsBody = sentMedia(node.body) !== undefined;

  const ts = boundPathOf("ts");
  const python = boundPathOf("python");
  const go = boundPathOf("go");
  const cli = boundPathOf("cli");
  const mcp = boundPathOf("mcp");
  const docs = boundPathOf("docs");

  const pythonPager = boundPagerOf("python");
  const pageInBody = contract.page !== undefined && "in" in contract.page.scheme && contract.page.scheme.in.in === "body";
  const pythonBody = contract.body
    ? contract.body.mode === "fields"
      ? { mode: "fields" as const, fields: kwOf(fieldsIn("body").filter((field) => field.id !== "body"), "python") }
      : { mode: "value" as const, name: "body" }
    : undefined;
  const goExtra = extras?.go?.get(contract.key);
  const goPager = boundPagerOf("go")?.at(-1);
  // The CLI's positionals and flags are the contract's (OperationContract.cli), so a field the CLI takes as a flag
  // in place of a positional (a context parameter, stage c1) moves in the binding too. The body travels through
  // the body flag, never field by field.
  const fieldById = new Map(contract.fields.map((field) => [field.id, field] as const));
  const flags: Record<string, string> = {};
  for (const id of contract.cli.flags) {
    const field = fieldById.get(id);
    if (!field || field.in === "body") continue;
    const flag = field.symbols.cli?.name;
    // Keyed by wire name, as the CLI host reads it; a wire name used twice keeps the first.
    if (flag && !(field.wire in flags)) flags[field.wire] = `--${flag}`;
  }
  const positionals = contract.cli.subject.flatMap((id) => {
    const field = fieldById.get(id);
    return field ? [field.wire] : [];
  });

  return {
    key: contract.key,
    operationId: contract.operationId ?? contract.key,
    kind: contract.kind,
    pageable: contract.page !== undefined,
    streaming: node.stream !== undefined,
    safe: node.retry.safe,
    ...(ts
      ? {
        ts: reportedBinding("ts") ?? {
          kind: "ts" as const,
          path: [...ts],
          args: [
            ...declared.map((wire) => ({ slot: "path" as const, name: wire })),
            ...(sendsBody ? [{ slot: "body" as const }] : []),
            ...(fieldsIn("query").length ? [{ slot: "query" as const }] : []),
            ...(fieldsIn("header").length ? [{ slot: "headers" as const }] : []),
            ...(fieldsIn("cookie").length ? [{ slot: "cookies" as const }] : []),
          ],
        },
      }
      : {}),
    ...(python
      ? {
        python: reportedBinding("python") ?? {
          kind: "python" as const,
          path: [...python],
          asyncPath: [...python],
          kwargs: {
            path: declared.flatMap((wire) => kwOf(byWire.has(wire) ? [byWire.get(wire)!] : [], "python")),
            query: kwOf(fieldsIn("query"), "python"),
            headers: kwOf(fieldsIn("header"), "python"),
            cookies: kwOf(fieldsIn("cookie"), "python"),
            ...(pythonBody ? { body: pythonBody } : {}),
          },
          // paginate() takes the query as one dict; a list paged through its body has no query dict to hand over.
          ...(pythonPager && !pageInBody ? { pager: { path: [...pythonPager], asyncPath: [...pythonPager], queryArg: "query" } } : {}),
        },
      }
      : {}),
    ...(go
      ? {
        go: reportedBinding("go") ?? {
          kind: "go" as const,
          service: go[0]!,
          method: go.at(-1)!,
          pathArgs: goExtra?.pathArgs ?? declared.flatMap((wire) => (byWire.has(wire) ? [{ wire, scalar: goScalarOf(byWire.get(wire)!.type, index) }] : [])),
          ...(goExtra?.body ? { body: goExtra.body } : {}),
          ...(goExtra?.params ? { params: goExtra.params } : {}),
          ...(goPager ? { pager: goPager } : {}),
        },
      }
      : {}),
    ...(cli
      ? {
        cli: {
          kind: "cli" as const,
          argv: [...cli],
          // The contract's subject: today the path parameters, in URL order.
          positionals,
          flags,
          ...(sendsBody ? { bodyFlag: "--data" } : {}),
        },
      }
      : {}),
    mcp: extras?.mcpRenderer === "contract"
      ? { kind: "mcp", mode: "tool", tool: contract.mcp.tool }
      : mcp?.length
        ? { kind: "mcp", mode: "tool", tool: mcp.at(-1)! }
        : { kind: "mcp", mode: "code", call: [...(ts ?? [])] },
    ...(docs && docs.length >= 2 ? { docs: { resource: docs[0]!, method: docs.at(-1)! } } : {}),
  };
}

/**
 * Fills PR 1's SurfaceManifestV2 from the model and the emitted symbols. Same
 * shape, the same schema string. One env name per surface pair, the one the
 * identity decided, which is what the credential.env fact reads. A target a
 * collector reported for is bound to what it reported (an operation it did not
 * report has no row on that surface); any other target to the model's names,
 * which bind() checks the emitters wrote.
 */
export function surfaceManifestOf(model: ClientModel, graph: ApiGraph, emitted: readonly EmittedSymbols[], extras?: SurfaceBindingExtras): SurfaceManifestV2 {
  const index = indexGraph(graph);
  const account = reportedBy(emitted);
  const identity = model.identity;
  const env: SurfaceManifestV2["env"] = {};
  for (const surface of SURFACE_NAMES) env[surface as SurfaceName] = { credential: identity.credentialEnv, baseUrl: identity.baseUrlEnv };
  // The kernel validates the rows (a key named twice or a row without an id throws) and puts them in key order.
  return buildSurfaceManifest({
    api: { name: graph.api.title, version: graph.api.version, baseUrl: graph.api.baseUrl },
    env,
    packages: {
      ts: { name: identity.packages.npm, entry: TS_ENTRY, clientExport: identity.clientClass.ts },
      python: { name: identity.packages.pypi, importRoot: PY_IMPORT_ROOT, module: identity.packages.pyImport, clientClass: identity.clientClass.python, asyncClientClass: identity.clientClass.pythonAsync },
      go: { module: identity.packages.goModule, dir: GO_DIR, pkg: identity.packages.goPackage, constructor: GO_CONSTRUCTOR },
      cli: { bin: identity.bins.cli, entry: `bin/${identity.bins.cli}.mjs` },
      mcp: { bin: identity.bins.mcp, entry: `bin/${identity.bins.mcp}.mjs`, mode: model.style.mcpMode },
    },
    operations: [...model.operations.values()].map((contract) => surfaceRow(contract, index.op(contract.key), index, account, extras)),
  });
}

/* ------------------------------------------------------------------------
 * surface-contract.json.
 * --------------------------------------------------------------------- */

export const SURFACE_CONTRACT_FILE = "surface-contract.json";

/** One CLI command as the surface contract records it (design-pr7 4.8): what a script that calls it depends on. */
export interface CliCommandContract {
  key: OperationKey;
  path: string[];
  aliases: string[][];
  positionals: Array<{ field: string; name: string }>;
  flags: Array<{ field: string; flag: string; type: string; required: boolean; repeat: boolean; enum?: Array<string | number>; default?: JsonValue }>;
  output: "list" | "object" | "stream" | "empty" | "bytes";
  safety: Safety["class"];
  paged: boolean;
  deprecated: boolean;
}
/** The CLI section of surface-contract.json. Filled by the CLI contract renderer (src/surfaces/cli/contract.ts). */
export interface CliContractSection {
  commands: CliCommandContract[];
  globalFlags: Array<{ flag: string; short?: string; type: "boolean" | "value" }>;
  exitCodes: Array<{ code: number; name: string; meaning: string }>;
  env: Array<{ name: string; purpose: "credential" | "base-url" | "profile" | "config-dir" | "debug" | "context" }>;
  envelopes: { list: readonly ["data", "next"]; error: readonly string[] };
}
/** One MCP tool as the surface contract records it (design-pr7 4.8). */
export interface McpToolContract {
  key: OperationKey;
  tool: string;
  title: string;
  aliases: string[];
  toolset: string;
  access: Safety["class"];
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  required: string[];
  properties: string[];
  /** Of the runtime input schema. */
  inputSchema: Digest;
  outputContract: "verified" | "unverified" | "contradicted";
  deprecated: boolean;
}
/** The MCP section of surface-contract.json. Filled by the MCP contract renderer (src/surfaces/mcp/contract.ts). */
export interface McpContractSection {
  tools: McpToolContract[];
  metaTools: string[];
  mode: "tools" | "search";
  protocols: string[];
  env: Array<{ name: string; purpose: string }>;
}
/** The two sections a contract renderer fills; a surface on its legacy renderer leaves its section empty. */
export interface SurfaceContractSections { cli?: CliContractSection; mcp?: McpContractSection }

export interface SurfaceContractV2 {
  schema: "lockstep.surface-contract/v2";
  graph: Digest;
  identity: Pick<KitIdentity, "slug" | "envPrefix" | "credentialEnv" | "baseUrlEnv" | "packages" | "bins" | "version">;
  operations: Array<{
    key: OperationKey;
    operationId?: string;
    canonical: string;
    names: Partial<Record<TargetId, { name: string; path: string[] }>>;
    fields: Array<{ id: string; in: WireField["in"]; wire: string; required: boolean; names: Partial<Record<TargetId, string>> }>;
    response: ResponseShape["kind"];
    paged: boolean;
    deprecated: boolean;
  }>;
  types: Array<{ id: TypeId; names: Partial<Record<TargetId, string>> }>;
  cli: { commands: never[]; exitCodes: never[]; env: never[] } | CliContractSection;
  mcp: { tools: never[] } | McpContractSection;
}

/**
 * The public surface as data, for diff and bump (PR 8) and the black-box audit (PR 9). The CLI and MCP sections
 * are the contract renderers' (`sections`); without them they stay empty, today's bytes.
 */
export function surfaceContractOf(model: ClientModel, sections: SurfaceContractSections = {}): SurfaceContractV2 {
  const identity = model.identity;
  return {
    schema: "lockstep.surface-contract/v2",
    graph: model.graph,
    identity: {
      slug: identity.slug,
      envPrefix: identity.envPrefix,
      credentialEnv: identity.credentialEnv,
      baseUrlEnv: identity.baseUrlEnv,
      packages: { ...identity.packages },
      bins: { ...identity.bins },
      version: identity.version,
    },
    operations: [...model.operations.values()].map((contract) => {
      const names: Partial<Record<TargetId, { name: string; path: string[] }>> = {};
      for (const target of TARGETS) {
        const symbol = contract.names[target];
        if (symbol) names[target] = { name: symbol.name, path: [...symbol.path] };
      }
      return {
        key: contract.key,
        ...(contract.operationId !== undefined ? { operationId: contract.operationId } : {}),
        canonical: contract.canonical.full,
        names,
        fields: contract.fields.map((field) => {
          const spelled: Partial<Record<TargetId, string>> = {};
          for (const target of TARGETS) {
            const symbol = field.symbols[target];
            if (symbol) spelled[target] = symbol.name;
          }
          return { id: field.id, in: field.in, wire: field.wire, required: field.required, names: spelled };
        }),
        response: contract.response.kind,
        paged: contract.page !== undefined,
        deprecated: contract.deprecation !== undefined,
      };
    }),
    types: [...model.types.values()].map((type) => {
      const spelled: Partial<Record<TargetId, string>> = {};
      for (const target of TARGETS) {
        const symbol = type.names[target];
        if (symbol) spelled[target] = symbol.name;
      }
      return { id: type.id, names: spelled };
    }),
    cli: sections.cli ?? { commands: [], exitCodes: [], env: [] },
    mcp: sections.mcp ?? { tools: [] },
  };
}
