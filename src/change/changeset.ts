/**
 * The one ChangeSet (design-pr8 2.5, 2.6, 3.1): the wire ledger, the surface ledgers, the file deltas, the
 * decisions on two axes and the findings, built from the two sides' generation inputs. Every command that
 * talks about a spec change (diff, pr-check, bump, regenerate) builds one and hands it to a renderer; no
 * renderer computes anything.
 *
 * What runs here before the language lanes land (design-pr8 4.3, interim): the wire ledger (oasdiff, or the
 * native graph differ with the reduced-coverage banner), causes with approvals, the CLI and MCP ledgers from
 * the client model, file deltas from the two kits, and wire-axis-only decisions for the SDK packages, marked
 * unproven "surface ledger not built yet". EXTRACTORS and PROBES are the seams the S1 stage fills; while they
 * are empty the SDK packages take the interim path.
 *
 * Kits are generated only when something reads them: file deltas were asked for (--files, pr-check, bump), an
 * extractor needs the emitted code, or the wire and surface ledgers are both empty and "No API change" has to
 * be proven against the generated files (decision 7).
 */
import { basename } from "node:path";
import { kitIdentity } from "../client/identity.js";
import { surfaceContractOf, type SurfaceContractV2 } from "../client/manifest.js";
import type { ClientModel, KitIdentity } from "../client/model.js";
import { planClient } from "../client/plan.js";
import type { Evidence, Finding } from "../findings/types.js";
import { makeFinding } from "../findings/fingerprint.js";
import { graphDigest } from "../graph/hash.js";
import { openApi } from "../graph/lower.js";
import type { ApiGraph, GraphIndex } from "../graph/types.js";
import { isGraphqlSource } from "../graphql.js";
import type { GenerationInputs } from "../kit/inputs.js";
import { projectLoadOptions } from "../project.js";
import { LAYOUT } from "../surfaces/layout.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { Dialect, Digest, SourceDocument } from "../source/document.js";
import type { JsonPointer } from "../source/pointers.js";
import type { Baseline } from "../suppress/baseline.js";
import { applyApprovals } from "./approvals.js";
import { decideApi, decideKit, decidePackage, verdictOf } from "./decide.js";
import { joinCauses, silentWire } from "./join.js";
import {
  CHANGESET_FORMAT,
  type ChangeSet,
  type FileDelta,
  type PackageKey,
  type PackageRef,
  type ReleasePolicy,
  type SemverDecision,
  type SpecSide,
  type SurfaceChange,
  type SurfaceSnapshot,
  type SurfaceTarget,
  type WireChange,
  type WitnessRun,
} from "./model.js";
import { causeSentence, plain, surfaceSentence } from "./render/sentences.js";
import { diffSurface } from "./surface/diff.js";
import { cliSnapshot, mcpSnapshot } from "./surface/from-model.js";
import { compareText } from "./surface/snapshot.js";
import type { KitTree } from "./surface/index.js";
import { treeOfFiles } from "./surface/index.js";
import { EngineRefused, native, resolveEngine, type EngineOptions, type ResolvedEngine } from "./wire/engine.js";
import { causeFindingKey, groupCauses } from "./wire/group.js";
import { nativeWire } from "./wire/native.js";
import { externalRefs, oasdiffInput, onlyLocalRefsInText, runOasdiff, type OasdiffRow } from "./wire/oasdiff.js";
import { lineOf, parseWithLines, primeLines, resolveRows, warmLines } from "./wire/resolve.js";

export type { EngineOptions };

/* ------------------------------------------------------------------------
 * The seams the language lanes fill (stage S1 core).
 * --------------------------------------------------------------------- */

/** Reads one SDK package's public surface from its emitted code, labeled with the model's ids. */
export interface SurfaceExtractor {
  extract(tree: KitTree, pkg: PackageRef, model: ClientModel, index: GraphIndex): SurfaceSnapshot;
}

/** Runs one language's witness program against the base and head kits. */
export interface WitnessProbe {
  run(base: { tree: KitTree; snapshot: SurfaceSnapshot }, head: { tree: KitTree; snapshot: SurfaceSnapshot }, runtime: RuntimeContext): Promise<WitnessRun>;
}

export type SdkTarget = Extract<SurfaceTarget, "ts" | "python" | "go">;

/** Empty until stage S1 core: an SDK package with no extractor gets the wire-axis-only decision. */
export const EXTRACTORS: Partial<Record<SdkTarget, SurfaceExtractor>> = {};
/** Empty until stage S1 core: with no probe, a package's levels rest on its rules alone. */
export const PROBES: Partial<Record<SdkTarget, WitnessProbe>> = {};

export const ALL_TARGETS: readonly SurfaceTarget[] = ["ts", "python", "go", "cli", "mcp"];
const SDK_TARGETS: ReadonlySet<SurfaceTarget> = new Set<SurfaceTarget>(["ts", "python", "go"]);
const NO_LEDGER = "surface ledger not built yet";

/* ------------------------------------------------------------------------
 * Input.
 * --------------------------------------------------------------------- */

export interface ChangeInput {
  /** Both sides resolved by resolveInputs (or inputsOf). base.previousSpec is ignored. */
  base: GenerationInputs;
  head: GenerationInputs;
  policy: ReleasePolicy;
  baseline?: Baseline;
  approval?: { label: boolean; flag: boolean };
  /** Which package ledgers to compute. Default: every target. */
  targets?: readonly SurfaceTarget[];
  /** "skip": rule-only levels, marked unproven. Default "run". */
  witness?: "run" | "skip";
  /** The version the head kit declares (release.json), for the missing-version-bump check. */
  proposed?: string;
  /** What each side is called in the output ("main (abc1234)", the path the user typed). Default: the spec input. */
  labels?: { base?: string; head?: string };
  /** The commit each side was read at, when it came from git. */
  commits?: { base?: string; head?: string };
  /** The version the change is decided from. Default: the base side's release state. */
  from?: string;
  /** Generate both kits and list their file deltas even when a ledger is not empty (diff --files, pr-check, bump). */
  files?: boolean;
  /** false: wire rows keep their pointer but get no file or line (a caller that prints no line). Default true. */
  lines?: boolean;
  /** The remote $ref documents --fetch-refs read before the run. Both sides inline from them; without them a remote $ref stays unresolved. */
  remote?: RemoteDocs;
}

/** What fetchRemoteRefs read, in the shape loadApi takes. */
export interface RemoteDocs {
  remoteDocs: Record<string, unknown>;
  remoteRedirects: Record<string, string>;
}

/**
 * One side, loaded once: the document, its graph and index. The client model is planned on first read only
 * (about 110 ms on a 1 MB spec): the CLI and MCP ledgers, an extractor and the kit read it; a run whose targets
 * are SDK packages only and that generates no kit never plans.
 */
interface Side {
  inputs: GenerationInputs;
  doc: SourceDocument;
  graph: ApiGraph;
  index: GraphIndex;
  readonly model: ClientModel;
  /** The package names and version, without planning (the model carries the same kitIdentity). */
  readonly identity: KitIdentity;
  /** graphDigest(graph): the model's when it is planned, else hashed once on its own. */
  readonly digest: Digest;
}

const sides = new WeakMap<GenerationInputs, Side>();

/** One side, loaded once per inputs object: buildChangeSet and observe read the same graph. */
function loadSide(inputs: GenerationInputs, withLines = false, remote?: RemoteDocs): Side {
  const known = sides.get(inputs);
  if (known) return known;
  const graphqlName = isGraphqlSource(inputs.spec.input) ? inputs.project?.name : undefined;
  // When rows will be located, one YAML parse gives both the tree the loader reads and the line table.
  const lines = withLines && !graphqlName && !isGraphqlSource(inputs.spec.input) ? parseWithLines(inputs.spec.text) : undefined;
  const { doc, graph, index } = openApi(inputs.spec.input, { text: inputs.spec.text, ...(lines ? { parsed: lines.root } : {}), ...projectLoadOptions(inputs.project), ...(graphqlName ? { graphqlName } : {}), ...(remote ?? {}) });
  if (lines) primeLines(doc, lines);
  let model: ClientModel | undefined;
  let identity: KitIdentity | undefined;
  let digest: Digest | undefined;
  const side: Side = {
    inputs,
    doc,
    graph,
    index,
    get model() {
      return (model ??= planClient(graph, inputs.client, inputs.lock));
    },
    get identity() {
      return model?.identity ?? (identity ??= kitIdentity(graph, inputs.client.identity));
    },
    get digest() {
      // The model already carries graphDigest(graph): hashing the graph again costs as much as a parse on a large spec.
      return model?.graph ?? (digest ??= graphDigest(graph));
    },
  };
  sides.set(inputs, side);
  return side;
}

/** The document, graph and client model of one side's spec, as buildChangeSet loaded them (diff --observe, bump --write's migration notes). */
export function loadedSpec(inputs: GenerationInputs): { doc: SourceDocument; graph: ApiGraph; model: ClientModel } {
  const side = loadSide(inputs);
  return { doc: side.doc, graph: side.graph, model: side.model };
}

/** Kit generation loads every emitter; most diffs never need it, so it is imported on first use. */
async function kitOf(side: Side): Promise<Record<string, string>> {
  const [{ toLegacyIr }, { generateKit, kitFiles }] = await Promise.all([import("../graph/legacy.js"), import("../kit/generate.js")]);
  const view = toLegacyIr(side.graph, side.doc.dialect === "graphql" ? {} : { doc: side.doc });
  return kitFiles(generateKit(side.graph, side.inputs, { view, model: side.model }));
}

/* ------------------------------------------------------------------------
 * Packages and files.
 * --------------------------------------------------------------------- */

function packagesOf(ids: KitIdentity, version: string, targets: readonly SurfaceTarget[]): Map<SurfaceTarget, PackageRef> {
  const names: Record<SurfaceTarget, string> = {
    ts: ids.packages.npm,
    python: ids.packages.pypi,
    go: ids.packages.goModule,
    cli: ids.bins.cli,
    mcp: ids.bins.mcp,
  };
  const out = new Map<SurfaceTarget, PackageRef>();
  for (const target of targets) out.set(target, { key: `${target}:${names[target]}`, target, name: names[target], version });
  return out;
}

type FileOwner = SurfaceTarget | "docs" | "release";

/**
 * Which deliverable a generated file belongs to (the kit layout; moved from github/kit.ts surfaceOfFile). PR 7 moved
 * the CLI and the MCP server under agent/ (src/surfaces/layout.ts); the older rows stay so a sync that deletes an old
 * kit's cli.ts or mcp-server.ts still files it under its surface. The kit runtime and table under agent/ serve both;
 * they are filed under the CLI, all but the MCP package the runtime vendors.
 */
export function ownerOfFile(file: string): FileOwner {
  if (file === "sdk.go" || file.startsWith("go/")) return "go";
  if (file === LAYOUT.mcp.entry || file.startsWith(`${LAYOUT.mcp.dir}/`) || file.startsWith(`${LAYOUT.mcp.vendor}/`)) return "mcp";
  if (file === "mcp.ts" || file.startsWith("dist/mcp.") || file === "mcp-server.ts" || file.startsWith("dist/mcp-server.") || file === "MCP.md" || /^bin\/.*-mcp\.mjs$/.test(file)) return "mcp";
  if (file === LAYOUT.cli.surface || file.startsWith(`${LAYOUT.agent.dir}/`)) return "cli";
  if (file === "cli.ts" || file.startsWith("dist/cli.") || file.startsWith("bin/") || file === "CLI.md") return "cli";
  if (file === "README.md" || file === "AGENTS.md" || file === "MAINTAINING.md" || file === "MIGRATION.md" || file === "api.md" || file.startsWith("llms") || file.startsWith("reference/") || file.startsWith("skills/") || file.startsWith("quickstart")) return "docs";
  if (file === "sdk.py" || file === "adapter.py" || file === "webhooks.py" || file === "pyproject.toml" || file.startsWith("src/") || /^tests\/.*\.py$/.test(file)) return "python";
  if (file === "sdk.ts" || file === "adapter.ts" || file === "webhooks.ts" || file === "tsconfig.json" || file === "package.json" || file.startsWith("sdk/") || file.startsWith("dist/sdk") || /^tests\/.*\.mjs$/.test(file)) return "ts";
  return "release";
}

/** Lines added and removed, as multisets (moved from github/sdk-impact.ts). */
function lineDelta(before: string | undefined, after: string | undefined): { added: number; removed: number } {
  const left = new Map<string, number>();
  for (const line of (before ?? "").split("\n")) left.set(line, (left.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of (after ?? "").split("\n")) {
    const count = left.get(line) ?? 0;
    if (count > 0) left.set(line, count - 1);
    else added += 1;
  }
  let removed = 0;
  for (const count of left.values()) removed += count;
  return { added, removed };
}

/** Every file that differs between two kits, sorted (moved from github/sdk-impact.ts diffFiles). */
export function diffKitFiles(before: KitTree, after: KitTree): Array<FileDelta & { owner: FileOwner }> {
  const out: Array<FileDelta & { owner: FileOwner }> = [];
  for (const path of [...new Set([...before.list(), ...after.list()])].sort(compareText)) {
    const a = before.read(path);
    const b = after.read(path);
    if (a === b) continue;
    out.push({ path, status: a === undefined ? "added" : b === undefined ? "removed" : "changed", ...lineDelta(a, b), owner: ownerOfFile(path) });
  }
  return out;
}

/* ------------------------------------------------------------------------
 * Build.
 * --------------------------------------------------------------------- */

function sideOf(side: Side, label: string | undefined, commit: string | undefined): SpecSide {
  return { label: label ?? side.inputs.spec.input, digest: side.inputs.spec.digest, graph: side.digest, ...(commit ? { commit } : {}) };
}


/** The engine, and the oasdiff run already started on the two texts (it needs no graph, so it runs while the graphs load). */
interface StartedWire {
  engine: ResolvedEngine;
  rows?: Promise<OasdiffRow[]>;
}

async function startWire(base: GenerationInputs, head: GenerationInputs, runtime: RuntimeContext, options: EngineOptions, dialect?: Dialect, texts?: { base: string; head: string }): Promise<StartedWire> {
  const engine = await resolveEngine(runtime, { ...options, ...(dialect ? { dialect } : {}) });
  if (engine.kind !== "oasdiff") return { engine };
  const baseText = texts?.base ?? base.spec.text;
  const headText = texts?.head ?? head.spec.text;
  const rows = runOasdiff(engine, { text: baseText, name: basename(base.spec.input) || "base.yaml" }, { text: headText, name: basename(head.spec.input) || "head.yaml" }, runtime);
  // Handled when awaited; a run whose result is dropped (another dialect) must not end the process.
  rows.catch(() => undefined);
  return { engine, rows };
}

/** Only an OpenAPI 3 pair can start oasdiff before the documents are loaded; anything else waits for the dialect. */
function looksOpenApi3(inputs: GenerationInputs): boolean {
  return !isGraphqlSource(inputs.spec.input) && /^\s*["']?openapi["']?\s*:\s*["']?3\./m.test(inputs.spec.text) && onlyLocalRefsInText(inputs.spec.text);
}

/** The wire engine for a pair that could not start early: what oasdiff may read of each side (see oasdiffInput), or the native differ. */
async function startChecked(base: Side, head: Side, runtime: RuntimeContext, options: EngineOptions, dialect: Dialect): Promise<StartedWire> {
  if (options.engine === "native" || !dialect.startsWith("openapi3")) return startWire(base.inputs, head.inputs, runtime, options, dialect);
  const baseIn = oasdiffInput(base.doc);
  const headIn = oasdiffInput(head.doc);
  const refused = "refused" in baseIn ? baseIn.refused : "refused" in headIn ? headIn.refused : undefined;
  if (refused !== undefined) {
    if (options.engine === "oasdiff") throw new EngineRefused("refs", refused);
    return { engine: native("external-refs", refused) };
  }
  return startWire(base.inputs, head.inputs, runtime, options, dialect, { base: (baseIn as { text: string }).text, head: (headIn as { text: string }).text });
}

/** The head-file line of the deepest node on a base pointer that the head document still holds. */
function nearestHeadLine(head: SourceDocument, pointer: JsonPointer): number | undefined {
  let current: string = pointer;
  while (current.length > 1) {
    if (head.get(current) !== undefined) return lineOf(head, current as JsonPointer).line;
    current = current.slice(0, current.lastIndexOf("/"));
  }
  return undefined;
}

async function wireLedger(base: Side, head: Side, runtime: RuntimeContext, options: EngineOptions, early: Promise<StartedWire> | undefined, withLines: boolean): Promise<{ engine: ChangeSet["engine"]; wire: WireChange[]; notes: string[] }> {
  // Either side outside OpenAPI 3 sends the pair to the native differ.
  const dialect = base.doc.dialect.startsWith("openapi3") ? head.doc.dialect : base.doc.dialect;
  const started = early && dialect.startsWith("openapi3") ? await early : await startChecked(base, head, runtime, options, dialect);
  const notes: string[] = [];
  let wire: WireChange[] = [];
  if (started.rows) {
    // The line tables are parsed while the oasdiff child still runs, so resolveRows only reads them.
    if (withLines) {
      warmLines(base.doc);
      warmLines(head.doc);
    }
    const resolved = resolveRows(await started.rows, { base: base.index, head: head.index, baseDoc: base.doc, headDoc: head.doc, lines: withLines });
    if (resolved.unparsed) notes.push(`${resolved.unparsed} wire row(s) kept without arguments: their text did not match the pinned rule table`);
    if (resolved.unjoined) notes.push(`${resolved.unjoined} wire row(s) name an operation the graph does not hold`);
    wire = resolved.changes;
  }
  const located = (row: WireChange): WireChange => {
    let at = row.at;
    if (!at || !withLines) return row;
    if (at.line === undefined && at.file === undefined) at = { ...at, ...lineOf(at.side === "base" ? base.doc : head.doc, at.pointer) };
    if (at.side === "base" && at.headLine === undefined) {
      const headLine = nearestHeadLine(head.doc, at.pointer);
      if (headLine !== undefined) at = { ...at, headLine };
    }
    return at === row.at ? row : { ...row, at };
  };
  wire = wire.map(located);
  // Native rows carry a side and a pointer; give them the file and line oasdiff rows get, so an annotation
  // lands on the spec line that caused it whichever engine ran.
  for (const row of nativeWire(base.index, head.index, started.engine.kind === "oasdiff" ? "always" : "all")) wire.push(located(row));
  return { engine: started.engine.info, wire, notes };
}

function evidenceOf(set: Pick<ChangeSet, "wire">, rows: readonly number[]): Evidence[] {
  const at = rows.map((index) => set.wire[index]?.at).find((value) => value !== undefined);
  return [{ class: "declared", source: "spec", ...(at?.file ? { file: at.file } : {}), ...(at?.line ? { line: at.line } : {}), ...(at ? { anchor: at.pointer } : {}) }];
}

/** Every cause and every surface change as a kernel Finding, with the fingerprints the ledgers already carry. */
export function changeSetFindings(set: Omit<ChangeSet, "findings">): Finding[] {
  const out: Finding[] = [];
  for (const cause of set.causes) {
    const source = set.wire[cause.rows[0] ?? -1]?.source;
    out.push(makeFinding({
      ...causeFindingKey(cause),
      tool: "diff",
      claim: plain(causeSentence(cause, set.wire)),
      evidence: evidenceOf(set, cause.rows),
      severity: cause.severity,
      confidence: source === "native" ? "high" : "certain",
    }));
  }
  for (const [key, changes] of Object.entries(set.surface) as Array<[PackageKey, readonly SurfaceChange[]]>) {
    for (const change of changes) {
      const made = makeFinding({
        code: "LS-CHANGE-SURFACE",
        tool: "diff",
        kind: change.rule,
        claim: plain(surfaceSentence(change)),
        blame: change.causes.length ? "spec" : "lockstep",
        subject: key,
        ...(change.operation ? { operationKey: change.operation } : {}),
        evidence: [{ class: "declared", source: key, anchor: change.symbol }],
        severity: change.compat === "breaking" ? "high" : change.compat === "behavioral" ? "medium" : "info",
        confidence: change.evidence === "witness-confirmed" ? "certain" : "high",
        anchors: [change.symbol, change.change],
      });
      // The surface stage keys a change by more than this module can see (a member value); its fingerprint wins.
      out.push(made.fingerprint === change.finding ? made : { ...made, fingerprint: change.finding });
    }
  }
  return out;
}

function emptyRecord<T>(keys: readonly PackageKey[], value: () => T): Record<PackageKey, T> {
  const out = {} as Record<PackageKey, T>;
  for (const key of keys) out[key] = value();
  return out;
}

/** $refs still pointing outside each side's bundled document (the loader did not read them), sorted, once each. */
function unreadRefs(base: Side, head: Side): string[] {
  const text = (json: string): string => {
    const value: unknown = JSON.parse(json);
    return typeof value === "string" ? value : json;
  };
  return [...new Set([...externalRefs(base.doc.root, 50), ...externalRefs(head.doc.root, 50)].map(text))].sort(compareText);
}

/** The ChangeSet of one spec change. Throws EngineRefused and EngineFailed (the caller exits 2). */
export async function buildChangeSet(input: ChangeInput, runtime: RuntimeContext, options: EngineOptions = {}): Promise<ChangeSet> {
  // oasdiff reads the texts only: start it first, so the child runs while the graphs and models are built.
  const early = looksOpenApi3(input.base) && looksOpenApi3(input.head) ? startWire(input.base, input.head, runtime, options) : undefined;
  early?.catch(() => undefined);
  if (early) await new Promise((resolve) => setImmediate(resolve));
  const base = loadSide(input.base, input.lines !== false, input.remote);
  const head = loadSide(input.head, input.lines !== false, input.remote);
  const policy = input.policy;
  const today = runtime.now().toISOString().slice(0, 10);
  const from = input.from ?? input.base.release.version;
  const targets = input.targets ?? ALL_TARGETS;

  const { engine, wire, notes } = await wireLedger(base, head, runtime, options, early, input.lines !== false);
  const causes = applyApprovals(groupCauses(wire, { base: base.index, head: head.index }), input.baseline, input.approval, today);

  const packages = packagesOf(head.identity, from, targets);
  const keys = [...packages.values()].map((pkg) => pkg.key);
  const surface = emptyRecord<readonly SurfaceChange[]>(keys, () => []);
  const snapshots: Record<PackageKey, ChangeSet["snapshots"][PackageKey]> = {};
  const baseSnapshots: Record<PackageKey, SurfaceSnapshot> = {};
  const silent = emptyRecord<readonly string[]>(keys, () => []);
  const unexplained = emptyRecord<readonly string[]>(keys, () => []);
  const witness: Record<PackageKey, ChangeSet["witness"][PackageKey]> = {};
  const ledger = new Map<PackageKey, "built" | "missing">();

  // The CLI and MCP ledgers come from the model (planned here, on first read); contracts are read once per side.
  let contracts: { base: SurfaceContractV2 | undefined; head: SurfaceContractV2 | undefined } | undefined;
  for (const [target, pkg] of packages) {
    if (target !== "cli" && target !== "mcp") continue;
    contracts ??= { base: surfaceContractOf(base.model), head: surfaceContractOf(head.model) };
    const { base: baseContract, head: headContract } = contracts;
    const snap = target === "cli" ? cliSnapshot : mcpSnapshot;
    const before = snap(base.model, base.index, baseContract);
    const after = snap(head.model, head.index, headContract);
    const changes = joinCauses(diffSurface(before, after, { mode: policy.mode, overrides: policy.rules }), causes, { base: before, head: after }, { base: base.index, head: head.index })
      .map((change) => ({ ...change, package: pkg.key }));
    surface[pkg.key] = changes;
    silent[pkg.key] = silentWire(causes, changes, after);
    unexplained[pkg.key] = changes.filter((change) => !change.causes.length).map((change) => change.finding);
    snapshots[pkg.key] = { base: before.digest, head: after.digest, basis: after.basis, unlabeled: after.unlabeled };
    baseSnapshots[pkg.key] = before;
    ledger.set(pkg.key, "built");
  }

  const sdkPackages = [...packages].filter(([target]) => SDK_TARGETS.has(target));
  const extractors = sdkPackages.some(([target]) => EXTRACTORS[target as SdkTarget] !== undefined);
  const ledgersEmpty = causes.length === 0 && Object.values(surface).every((list) => list.length === 0);
  const needKits = input.files === true || extractors || ledgersEmpty;

  const files: Record<PackageKey | "docs" | "release", readonly FileDelta[]> = { ...emptyRecord<readonly FileDelta[]>(keys, () => []), docs: [], release: [] };
  if (needKits) {
    const baseTree = treeOfFiles(await kitOf(base));
    const headTree = treeOfFiles(await kitOf(head));
    const byOwner = new Map<FileOwner, FileDelta[]>();
    for (const { owner, ...delta } of diffKitFiles(baseTree, headTree)) {
      const list = byOwner.get(owner) ?? [];
      list.push(delta);
      byOwner.set(owner, list);
    }
    for (const [owner, list] of byOwner) {
      const pkg = owner === "docs" || owner === "release" ? undefined : packages.get(owner);
      if (owner === "docs" || owner === "release") files[owner] = list;
      else if (pkg) files[pkg.key] = list;
      else files.release = [...(files.release ?? []), ...list];
    }
    for (const [target, pkg] of sdkPackages) {
      const extractor = EXTRACTORS[target as SdkTarget];
      if (!extractor) continue;
      const before = extractor.extract(baseTree, pkg, base.model, base.index);
      const after = extractor.extract(headTree, pkg, head.model, head.index);
      const changes = joinCauses(diffSurface(before, after, { mode: policy.mode, overrides: policy.rules }), causes, { base: before, head: after }, { base: base.index, head: head.index });
      surface[pkg.key] = changes;
      silent[pkg.key] = silentWire(causes, changes, after);
      unexplained[pkg.key] = changes.filter((change) => !change.causes.length).map((change) => change.finding);
      snapshots[pkg.key] = { base: before.digest, head: after.digest, basis: after.basis, unlabeled: after.unlabeled };
      baseSnapshots[pkg.key] = before;
      ledger.set(pkg.key, "built");
    }
  } else {
    notes.push("generated files were not compared (the API changed; pass --files to list the file deltas)");
  }

  for (const [target, pkg] of sdkPackages) {
    if (ledger.get(pkg.key) === "built") continue;
    ledger.set(pkg.key, "missing");
    witness[pkg.key] = { ran: false, skipped: `${NO_LEDGER}: the ${target} extractor and witness land with the language lanes`, lines: 0, ms: 0, toolchain: "none", invalid: 0, failed: 0 };
  }

  const decisionList: SemverDecision[] = [];
  const decisions: Record<PackageKey, SemverDecision> = {};
  for (const [, pkg] of packages) {
    const decision = decidePackage(pkg, surface[pkg.key] ?? [], silent[pkg.key] ?? [], files[pkg.key] ?? [], causes, policy, {
      ...(pkg.target === "go" ? { goModule: head.identity.packages.goModule } : {}),
      surfaceLedger: ledger.get(pkg.key) ?? "missing",
    });
    decisions[pkg.key] = decision;
    decisionList.push(decision);
  }
  const api = decideApi(causes, decisionList, baseSnapshots);
  const kit = decideKit(decisionList, from, input.proposed, policy);
  const unread = unreadRefs(base, head);
  const partial = { causes, surface, decisions, files, api, kit, engine, ...(unread.length ? { unread } : {}) };
  const verdict = verdictOf(partial, policy);
  if (sdkPackages.some(([, pkg]) => ledger.get(pkg.key) === "missing")) {
    notes.push(`SDK package levels come from the wire changes alone (${NO_LEDGER}); they are marked unproven`);
  }
  const set: Omit<ChangeSet, "findings"> = {
    format: CHANGESET_FORMAT,
    base: sideOf(base, input.labels?.base, input.commits?.base),
    head: sideOf(head, input.labels?.head, input.commits?.head),
    engine,
    wire,
    causes,
    surface,
    decisions,
    silentWire: silent,
    unexplained,
    files,
    snapshots,
    witness,
    api,
    kit,
    verdict,
    notes,
    ...(unread.length ? { unread } : {}),
  };
  return { ...set, findings: changeSetFindings(set) };
}

/* ------------------------------------------------------------------------
 * JSON.
 * --------------------------------------------------------------------- */

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort(compareText)) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) out[key] = sortKeys(item);
    }
    return out;
  }
  return value;
}

/** Sorted keys, 2 spaces, a trailing newline: byte-stable for the same set. Extra top-level fields (observe) pass through. */
export function changeSetJson<T extends ChangeSet>(set: T): string {
  return `${JSON.stringify(sortKeys(set), null, 2)}\n`;
}

const ARRAYS = ["wire", "causes", "findings", "notes"] as const;
const RECORDS = ["surface", "decisions", "silentWire", "unexplained", "files", "snapshots", "witness", "api", "kit", "verdict", "engine", "base", "head"] as const;

/** A ChangeSet read back from its JSON. Throws on another format or a missing part. */
export function parseChangeSet(text: string): ChangeSet {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not a ChangeSet: the JSON is not an object");
  const doc = value as Record<string, unknown>;
  if (doc.format !== CHANGESET_FORMAT) throw new Error(`not a ChangeSet of format ${CHANGESET_FORMAT}: format is ${JSON.stringify(doc.format)}`);
  for (const key of ARRAYS) if (!Array.isArray(doc[key])) throw new Error(`ChangeSet.${key} is not an array`);
  for (const key of RECORDS) if (!doc[key] || typeof doc[key] !== "object" || Array.isArray(doc[key])) throw new Error(`ChangeSet.${key} is not an object`);
  return doc as unknown as ChangeSet;
}
