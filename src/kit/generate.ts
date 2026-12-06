/**
 * generateKit (design-pr3 3.12 and 4.18, M2.3): one pure generation. The
 * model is planned once from the graph, the generation inputs and the lock;
 * the lock this generation writes is lockFrom of that model; the emitter
 * groups (src/legacy-emit/kit.ts) render each when first reached, in the
 * kit's fixed order, and bind() checks the emitters wrote the planned names
 * before the manifests are rendered.
 *
 * generateKit is pure: no file read or write, no environment, no clock, no
 * module state. Everything it reads is in its arguments, which is why the
 * caller hands it the legacy view it already loaded (the view keeps the
 * loaded document the loss pass and the example projections read). writeKit and applyKit are the writers.
 *
 * The kit-root lockstep.yaml is the user's file once it exists: it is output
 * only when the inputs say the kit dir has none, and writeKit never writes over
 * one. A file with ownership "user" (a hooks stub) is handled the same way. CHANGELOG.md and MIGRATION.md are rendered from the release state the
 * inputs carry (src/kit/release.ts renderChangelog and renderMigration, called
 * by the docs group); a fresh kit's state gets its first-release entry here
 * (docsRelease). generateKit never reads either file. `--previous` is retired (design-pr8 4.3):
 * `lockstep bump --write` records a release, and this renders it.
 */
import { createHash } from "node:crypto";
import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { lockFrom, type LockV2 } from "../lock/v2.js";
import { planClient } from "../client/plan.js";
import type { ClientModel } from "../client/model.js";
import { ledgerRowLine, strictFailures, type LedgerRow } from "../client/ledger.js";
import { indexGraph } from "../graph/index.js";
import { graphOfView, legacyOrigin, toLegacyIr } from "../graph/legacy.js";
import type { ApiGraph } from "../graph/types.js";
import type { ApiIR } from "../ir.js";
import type { Digest } from "../source/document.js";
import { atomicWriteGenerated, ensureSafeDirectory, readRegularFileWithin } from "../safe-write.js";
import { legacyNamesOf } from "../legacy-emit/adapter.js";
import { kitGroups } from "../legacy-emit/kit.js";
import type { GenerateOptions } from "../legacy-emit/plan.js";
import { hygieneFiles } from "./hygiene.js";
import { PROJECT_FILE, viewInputs, type GenerationInputs } from "./inputs.js";
import { parseChangelog, withEntry, type ReleaseEntry, type ReleaseState } from "./release.js";
import { ARTIFACT_MANIFEST_FILE, readArtifactManifest, renderArtifactManifest } from "./manifest.js";
import { MCP_CLASSIC_MAX } from "./options.js";
import { treeOfFiles } from "./tree.js";
import { LAYOUT } from "../surfaces/layout.js";

export interface KitFile {
  readonly path: string;
  text(): string;
  /**
   * "user": the file is the user's once it exists (a hooks stub). writeKit writes it only when absent and the
   * artifact manifest does not list it, the way lockstep.yaml is handled.
   */
  readonly ownership?: "user";
  /**
   * Begins the work text() does (a compile on generate's transpile workers, src/ts-transpile.ts) without waiting
   * for it, so the work overlaps what renders before text() is read. text() is the same with or without it.
   */
  readonly start?: () => void;
}

export interface GeneratedKit {
  readonly model: ClientModel;
  readonly lock: LockV2;
  readonly graphDigest: Digest;
  /** Things the operator should know about the kit (the MCP server plan's notices). */
  readonly notices: readonly string[];
  /** The capability ledger: what each target keeps, degrades or omits (design-pr3 4.15). */
  readonly ledger: readonly LedgerRow[];
  /**
   * Lazy, in a fixed order: source copy, graph, lock, SDKs, CLI, MCP, docs, manifests last. Each emitter group
   * renders when first reached. `rendered` is called with a group's name once its last file was taken, before the
   * next group renders.
   */
  files(rendered?: (group: string) => void): Iterable<KitFile>;
}

/** `generate --strict` on a kit in which a target omits something the spec declares. Nothing is written. */
export class StrictError extends Error {
  readonly rows: readonly LedgerRow[];
  constructor(rows: readonly LedgerRow[]) {
    super(`generate --strict: ${rows.length} ledger row${rows.length === 1 ? "" : "s"} omitted; nothing written\n${rows.map((row) => `  ${ledgerRowLine(row)}`).join("\n")}`);
    this.name = "StrictError";
    this.rows = rows;
  }
}

/** What the caller already loaded: the legacy view of the spec, and of `--previous`. */
export interface LoadedViews {
  /**
   * The legacy view the emitters read, built from `graph` (legacyApi or parseApiSource). When it holds the
   * loaded document, the loss pass and the example projections read it and nothing is loaded again. Absent:
   * toLegacyIr(graph) with no document.
   */
  readonly view?: ApiIR;
  /** Not read: the `--previous` changelog path is retired (design-pr8 4.3). */
  readonly previous?: ApiIR;
  /**
   * planClient(graph, inputs.client, inputs.lock), when the caller already planned it (the ChangeSet plans each side
   * for its CLI and MCP ledgers). planClient is pure, so the kit is the same; absent: planned here.
   */
  readonly model?: ClientModel;
}

/** The emitters' settings, from the generation inputs. */
function emitterOptions(inputs: GenerationInputs): GenerateOptions {
  const identity = inputs.client.identity;
  // An explicit version (a version flag, release.json) is the kit's version on every surface, the release
  // workflow's included.
  const publish = identity.version ? { ...identity.publish, version: identity.version } : identity.publish;
  const errors = inputs.options.errorNames;
  return {
    ...(publish ? { publish } : {}),
    pythonLie: inputs.options.pythonLie,
    sanitizeIds: inputs.options.sanitizeIds,
    pythonFloor: inputs.options.pythonFloor,
    ...(inputs.spec.text ? { specText: inputs.spec.text } : {}),
    ...(errors ? { naming: { errors: { ...errors } } } : {}),
    style: inputs.options.style,
    mcpMode: inputs.client.mcpMode,
    ...(inputs.options.mcpServer ? { mcpServer: inputs.options.mcpServer } : {}),
    registries: inputs.options.registries,
    ...(inputs.pins.lockstepAction ? { lockstepAction: inputs.pins.lockstepAction } : {}),
  };
}

/**
 * Pure: no file read or write, no environment, no clock, no module state. Throws BindError (when the kit's
 * files are read) and StrictError when inputs.options.strict and the ledger has omitted rows.
 */
export function generateKit(graph: ApiGraph, inputs: GenerationInputs, loaded: LoadedViews = {}): GeneratedKit {
  const view = loaded.view ?? toLegacyIr(graph);
  const origin = loaded.view ? legacyOrigin(loaded.view) : undefined;
  if (origin && origin.graph !== graph) throw new Error("generateKit: the view was built from another graph");
  const model = loaded.model ?? planClient(graph, inputs.client, inputs.lock);
  if (inputs.options.strict) {
    const omitted = strictFailures(model.ledger);
    if (omitted.length) throw new StrictError(omitted);
  }
  const index = indexGraph(graph);
  const lock = lockFrom(model, index, inputs.lock);
  const sanitize = inputs.options.sanitizeIds;
  const planned = legacyNamesOf(view, graph, model, sanitize);
  const release = docsRelease(view, inputs.release, model.identity.version);
  const { groups, notices } = kitGroups({
    view,
    graph,
    planned,
    lock,
    options: emitterOptions(inputs),
    mcpMode: inputs.client.mcpMode,
    release,
    writeProjectFile: inputs.options.writeProjectFile,
    ...(inputs.options.projectFileText !== undefined ? { projectFileText: inputs.options.projectFileText } : {}),
    generator: inputs.generator,
    index,
    inputs,
  }, MCP_CLASSIC_MAX);
  return {
    model,
    lock,
    graphDigest: model.graph,
    get notices() {
      return notices();
    },
    ledger: model.ledger,
    files: function* (rendered?: (group: string) => void): Iterable<KitFile> {
      const seen = new Map<string, string>();
      // A user-owned file (a hooks stub, design-pr6) is the user's once it exists, so the record does not list it.
      const unrecorded = new Set<string>();
      let recorded = false;
      for (const emitter of groups) {
        const owned = new Set(emitter.userOwned?.() ?? []);
        for (const [path, text] of Object.entries(emitter.files())) {
          if (seen.has(path)) throw new Error(`generateKit: ${path} is written by two emitter groups (${emitter.name} is the second)`);
          if (recorded) throw new Error(`generateKit: ${path} comes after ${ARTIFACT_MANIFEST_FILE}, which records every file before it`);
          if (path === ARTIFACT_MANIFEST_FILE) {
            // The hygiene files (design-pr8 2.12) read what the emitters declared, so they come last, before the record.
            for (const [extra, body] of Object.entries(hygieneFiles(model, inputs, Object.fromEntries(seen)))) {
              if (seen.has(extra)) continue;
              seen.set(extra, body);
              yield { path: extra, text: () => body };
            }
            // The record (design-pr8 2.8): rendered here over every file before it. The emitter group only names its place.
            const record = renderArtifactManifest({ files: [...seen].filter(([file]) => !unrecorded.has(file)).map(([file, body]) => ({ path: file, text: body })), graph: model.graph }, inputs);
            recorded = true;
            seen.set(path, record);
            yield { path, text: () => record };
            continue;
          }
          seen.set(path, text);
          if (owned.has(path)) unrecorded.add(path);
          yield owned.has(path) ? { path, text: () => text, ownership: "user" } : { path, text: () => text };
        }
        rendered?.(emitter.name);
      }
    },
  };
}

/** The first-release entry a fresh kit's CHANGELOG.md gets (it was renderInitialChangelogEntry in the retired src/kit-changelog.ts). */
export function initialReleaseEntry(api: ApiIR, version: string): ReleaseEntry {
  const operations = api.resources.flatMap((resource) => resource.operations).length;
  return parseChangelog(`## [${version}]\n\nFirst release of the ${api.name} SDKs, built from ${api.name} ${api.version}: ${operations} operations across ${api.resources.length} resources.\n`).entries[0]!;
}

/** The release state the docs render: a kit with no history at all (no entry, no changelog title) gets its first-release entry. */
export function docsRelease(api: ApiIR, release: ReleaseState, version: string): ReleaseState {
  const fresh = !release.entries.length && release.preamble === undefined;
  return fresh ? withEntry(release, initialReleaseEntry(api, version)) : release;
}

/**
 * The kit of a view the caller already holds, in memory, with the inputs of no kit folder and no project file
 * (viewInputs): the in-memory regenerations of check, audit, the docs run and the other harnesses.
 */
export function viewKitFiles(view: ApiIR, invocation: Parameters<typeof viewInputs>[0] = {}): Record<string, string> {
  return kitFiles(generateKit(graphOfView(view), viewInputs(invocation), { view }));
}

/** For callers that need the whole kit in memory (verify, tests). */
export function kitFiles(kit: GeneratedKit): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of kit.files()) out[file.path] = file.text();
  return out;
}

/**
 * Files earlier kits wrote and no generation writes now: ir.json and ir.skipped.txt, which graph.ndjson replaced
 * (design-pr3 G4.8), and the CLI module, MCP server and code-mode module, their compiled dist files and the v1
 * surface manifest, which the agent surfaces replaced (PR 7).
 */
const RETIRED_FILES: ReadonlySet<string> = new Set(["ir.json", "ir.skipped.txt", LAYOUT.cli.legacyModule, LAYOUT.mcp.legacyServer, LAYOUT.mcp.legacyCodeMode, "surface-manifest.json"]);
const RETIRED_DIST = /^dist\/(cli|mcp|mcp-server)\.(mjs|cjs|js|d\.mts|d\.cts|d\.ts)(\.map)?$/;

/** True for a path an earlier kit wrote that no generation writes now. */
export function isRetiredKitFile(path: string): boolean {
  return RETIRED_FILES.has(path) || RETIRED_DIST.test(path);
}

/** The retired files `outDir` holds as regular files, sorted. */
export function retiredKitFilesIn(outDir: string): string[] {
  const found: string[] = [];
  for (const [dir, prefix] of [[outDir, ""], [join(outDir, "dist"), "dist/"]] as const) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) if (entry.isFile() && isRetiredKitFile(`${prefix}${entry.name}`)) found.push(`${prefix}${entry.name}`);
  }
  return found.sort();
}

/**
 * Writes the kit. Every group renders first, bind and the manifests included, so a generation that fails (a
 * BindError, a StrictError, an emitter that throws or runs out of memory) leaves the folder exactly as it was:
 * no half-written kit, no migrated lock beside old SDK files. Then each file is compared with what the folder
 * holds, and a file whose bytes are already there is not written again, so a second generate of an unchanged
 * kit writes nothing. Never writes lockstep.yaml when it exists. A retired file (isRetiredKitFile) this generation
 * does not write is removed when the folder's artifact-manifest.json says Lockstep wrote it with these exact bytes,
 * so an upgraded kit does not keep, or ship in dist/, a stale IR or the CLI and MCP modules PR 7 replaced. One whose
 * bytes changed since, or that no record names, is left and returned as `leftover`. Returns the paths written,
 * left, removed and left over.
 */
export function writeKit(kit: GeneratedKit, outDir: string, hooks: WriteKitHooks = {}): { written: string[]; skipped: string[]; removed: string[]; leftover: string[] } {
  const files: Record<string, string> = {};
  const userOwned = new Set<string>();
  const rendered = new Map<string, RenderedKitFile>();
  const afterGroup = hooks.afterGroup;
  for (const file of kit.files(afterGroup ? (group) => afterGroup(group, rendered) : undefined)) {
    files[file.path] = file.text();
    if (file.ownership === "user") userOwned.add(file.path);
    if (afterGroup) rendered.set(file.path, { text: files[file.path]!, userOwned: file.ownership === "user" });
  }
  ensureSafeDirectory(outDir);
  const present = retiredKitFilesIn(outDir).filter((path) => files[path] === undefined);
  const retired = unchangedSinceGenerated(outDir, present);
  const leftover = present.filter((path) => !retired.includes(path));
  const written: string[] = [];
  const skipped: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    let existing: Buffer | undefined;
    try {
      existing = readRegularFileWithin(outDir, path, "generated file");
    } catch {
      // Absent, or not a regular file: atomicWriteGenerated decides whether it may be replaced.
      existing = undefined;
    }
    if (keptWhenPresent(path, userOwned.has(path)) && existing !== undefined) {
      skipped.push(path);
      continue;
    }
    if (existing !== undefined && existing.equals(Buffer.from(text, "utf8"))) {
      skipped.push(path);
      continue;
    }
    atomicWriteGenerated(outDir, path, text);
    written.push(path);
  }
  for (const path of retired) unlinkSync(join(outDir, path));
  return { written, skipped, removed: retired, leftover };
}

/** A kit file as rendered, before writeKit writes anything. */
export interface RenderedKitFile {
  readonly text: string;
  readonly userOwned: boolean;
}

export interface WriteKitHooks {
  /**
   * Called each time an emitter group has rendered, before anything is written, with every file rendered so far.
   * generate starts kit gates here on what the folder will hold (src/emit/early-gates.ts).
   */
  afterGroup?(group: string, rendered: ReadonlyMap<string, RenderedKitFile>): void;
}

/** writeKit never replaces an existing lockstep.yaml or user-owned file. */
function keptWhenPresent(path: string, userOwned: boolean): boolean {
  return path === PROJECT_FILE || userOwned;
}

/**
 * The text `path` holds once writeKit is done with `outDir`: the file's existing bytes when writeKit keeps them,
 * else the rendered text.
 */
export function textAfterWrite(outDir: string, path: string, file: RenderedKitFile): string {
  if (keptWhenPresent(path, file.userOwned)) {
    try {
      return readRegularFileWithin(outDir, path, "generated file").toString("utf8");
    } catch {
      // Absent: writeKit writes the rendered text.
    }
  }
  return file.text;
}

/** The `paths` the folder's own artifact-manifest.json lists with the bytes they still have. */
function unchangedSinceGenerated(outDir: string, paths: readonly string[]): string[] {
  if (!paths.length) return [];
  let text: string;
  try {
    text = readRegularFileWithin(outDir, ARTIFACT_MANIFEST_FILE, "artifact manifest").toString("utf8");
  } catch {
    return [];
  }
  const read = readArtifactManifest(treeOfFiles({ [ARTIFACT_MANIFEST_FILE]: text }));
  if (!read.ok) return [];
  const manifest = read.manifest;
  return paths.filter((path) => {
    const entry = manifest.files.find((row) => row.path === path);
    if (!entry) return false;
    try {
      const bytes = readRegularFileWithin(outDir, path, "retired file");
      return bytes.length === entry.bytes && createHash("sha256").update(bytes).digest("hex") === entry.sha256;
    } catch {
      return false;
    }
  });
}
