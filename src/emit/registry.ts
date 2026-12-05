/**
 * The SDK pack registry (design-pr6 4.5, A6).
 *
 * kitGroups (src/legacy-emit/kit.ts) reaches the three SDK packs only through
 * sdkGroups. Each group builds the EmitContext once and calls its pack's emit
 * when first reached.
 */
import type { EmittedSymbols } from "../client/bind.js";
import type { ClientModel } from "../client/model.js";
import type { ApiGraph, GraphIndex } from "../graph/types.js";
import type { KitFile } from "../kit/generate.js";
import type { GenerationInputs } from "../kit/inputs.js";
import { packageNamesOf } from "../package-artifacts.js";
import { kitConstants, SDK_TARGETS, type SdkTarget } from "./contract.js";
import { descriptorsOf } from "./descriptor.js";
import type { EmitContext, EmitStats, LanguagePack } from "./pack.js";
import { planTypes } from "./types.js";
import { pyIdentifier } from "./python/typing.js";
import { words } from "../client/names/words.js";
import type { RuntimeStampEntry } from "./vendor.js";
import { goPack } from "./go/index.js";
import { pythonPack } from "./python/index.js";
import { tsPack } from "./ts/index.js";

export interface PackRegistry {
  readonly packs: readonly LanguagePack[];
  packOf(id: string): LanguagePack | undefined;
}

/** A registry over the given packs. The product registry is PACKS; a test builds its own (test/pack-stub.test.ts). */
export function packRegistry(packs: readonly LanguagePack[]): PackRegistry {
  const byId = new Map<string, LanguagePack>();
  for (const pack of packs) {
    if (byId.has(pack.id)) throw new Error(`pack registry: two packs have the id ${pack.id}`);
    byId.set(pack.id, pack);
  }
  return { packs: Object.freeze([...packs]), packOf: (id) => byId.get(id) };
}

const REGISTRY = packRegistry([tsPack, pythonPack, goPack]);
/** ts, python, go. */
export const PACKS: readonly LanguagePack[] = REGISTRY.packs;
export function packOf(id: string): LanguagePack | undefined {
  return REGISTRY.packOf(id);
}

/** Where each language's type modules go (planTypes layout). */
function modelLayout(model: ClientModel, target: SdkTarget): { modelsRoot: string; maxLinesPerModule: number; segment?: (raw: string) => string } {
  switch (target) {
    case "ts": return { modelsRoot: "sdk/models", maxLinesPerModule: 50_000 };
    // A Python module path is an import path: a resource key that is not an identifier ("issue-priority-values",
    // a keyword) is written as its snake_case words, the rule the Go models use for file names.
    case "python": return { modelsRoot: `${packageNamesOf(model.identity).pythonPath}/types`, maxLinesPerModule: 5_000, segment: pyModuleSegment };
    case "go": return { modelsRoot: "go/models", maxLinesPerModule: 50_000 };
  }
}

function pyModuleSegment(raw: string): string {
  if (pyIdentifier(raw)) return raw;
  const snaked = words(raw).join("_") || "shared";
  const lead = snaked[0]! >= "0" && snaked[0]! <= "9" ? `m_${snaked}` : snaked;
  return pyIdentifier(lead) ? lead : `${lead}_`;
}

/** The one EmitContext of a target: constants, descriptors and the type plan computed once. */
export function emitContextOf(model: ClientModel, graph: ApiGraph, index: GraphIndex, inputs: GenerationInputs, target: SdkTarget): EmitContext {
  const runtime = inputs.runtimes.packs[target];
  const contract = inputs.runtimes.contract;
  return {
    model,
    graph,
    index,
    inputs,
    contract,
    runtime,
    constants: kitConstants(model, contract, target, runtime.version),
    descriptors: descriptorsOf(model, graph, target),
    types: planTypes(model, graph, index, target, modelLayout(model, target)),
  };
}

/** What one SDK group hands kitGroups. */
export interface SdkGroupRun {
  /** The group's files, as kitGroups' groups hold them. */
  readonly files: Readonly<Record<string, string>>;
  /** Paths of `files` with ownership "user". */
  readonly userOwned: readonly string[];
  /** The pack's account of what it wrote, for bind. */
  readonly emitted: readonly EmittedSymbols[];
  /** The package files the packages group takes in place of its own rendering for this language. */
  readonly packageFiles?: Readonly<Record<string, string>>;
  readonly stamp: RuntimeStampEntry;
  readonly stats: EmitStats;
  /** The pack's section of the kit's api.md. */
  readonly apiMd?: string;
}
export interface SdkGroup {
  readonly target: SdkTarget;
  run(): SdkGroupRun;
}

function memo<T>(render: () => T): () => T {
  let value: { v: T } | undefined;
  return () => (value ??= { v: render() }).v;
}

/**
 * The files' texts, in order: a file with a start hook is started now and read on the first call; every other
 * file is read now, so no closure of the pack's is kept for later.
 */
function deferredTexts(files: readonly KitFile[]): () => Readonly<Record<string, string>> {
  const entries = files.map((file): readonly [string, string | KitFile] => {
    if (!file.start) return [file.path, file.text()];
    file.start();
    return [file.path, file];
  });
  return memo(() => Object.fromEntries(entries.map(([path, entry]) => [path, typeof entry === "string" ? entry : entry.text()] as const)));
}

function nativeRun(pack: LanguagePack, ctx: EmitContext): SdkGroupRun {
  const result = pack.emit(ctx);
  const files: Record<string, string> = {};
  const userOwned: string[] = [];
  for (const file of result.files) {
    if (file.path in files) throw new Error(`${pack.id} pack wrote ${file.path} twice`);
    files[file.path] = file.text();
    if (file.ownership === "user") userOwned.push(file.path);
  }
  // A package file whose work can start (the TypeScript SDK's compile, on generate's transpile workers) starts now
  // and is read when the packages group first asks, so the compile overlaps the groups rendered in between.
  const packageFiles = result.packageFiles ? deferredTexts(result.packageFiles) : undefined;
  // The texts and the pack's account, not the EmitResult: its files' text closures hold the pack's emitter
  // state, which on Stripe was about 180 MB the kit kept to the end of generation. apiMd may be a getter.
  const apiMd = result.apiMd;
  const run: SdkGroupRun = {
    files,
    userOwned,
    emitted: [result.emitted],
    stamp: result.stamp,
    stats: result.stats,
    ...(apiMd !== undefined ? { apiMd } : {}),
  };
  // A getter defined on the object, not spread into it: a spread reads it, which would wait for the compile now.
  if (packageFiles) Object.defineProperty(run, "packageFiles", { get: packageFiles, enumerable: true });
  return run;
}

/**
 * The SDK groups generateKit renders (A6), in target order. Each group renders when first reached and keeps its
 * result. `registry` lets a test put a pack of its own in place of the product's.
 */
export function sdkGroups(
  model: ClientModel,
  graph: ApiGraph,
  index: GraphIndex,
  inputs: GenerationInputs,
  options: { registry?: PackRegistry } = {},
): readonly SdkGroup[] {
  const registry = options.registry ?? REGISTRY;
  return SDK_TARGETS.map((target): SdkGroup => {
    const pack = registry.packOf(target);
    if (!pack) throw new Error(`sdkGroups: no pack is registered for ${target}`);
    return { target, run: memo(() => nativeRun(pack, emitContextOf(model, graph, index, inputs, target))) };
  });
}

/**
 * The two notices `generate` prints for the SDKs (design-pr6 section 12, D1 and D9).
 * D1: operations declare an idempotency header and the kit mints no key (the default `never`).
 * D9: the spec declares no scheme a client can send, so the SDKs send the fallback credential when it is set.
 * `configHeader`: the project file named the idempotency header itself, so the spec did not declare it.
 */
export function sdkNotices(model: ClientModel, configHeader?: string): string[] {
  const notices: string[] = [];
  const contracts = [...model.operations.values()];
  const unminted = contracts.filter((contract) => contract.idempotency.header !== undefined && contract.idempotency.mint === "never");
  if (unminted.length > 0 && configHeader === undefined) {
    const header = unminted[0]!.idempotency.header!;
    notices.push(`sdk: ${unminted.length} operation${unminted.length === 1 ? "" : "s"} declare${unminted.length === 1 ? "s" : ""} ${header}; the SDKs send it only when the caller passes a key. Set idempotency.mint: when-declared in lockstep.yaml to mint one per call.`);
  }
  const fallback = contracts.map((contract) => contract.auth.fallback).find((found) => found?.source === "default");
  if (fallback) {
    const where = fallback.placement === "bearer" ? "Authorization: Bearer <token>" : `${fallback.placement.header}: <token>`;
    notices.push(`sdk: the spec declares no security scheme a client can send, so the SDKs send ${fallback.env} as ${where} when it is set. Set auth.fallback: none in lockstep.yaml to turn it off.`);
  }
  return notices;
}
