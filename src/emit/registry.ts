/**
 * The SDK pack registry and the per-language switch (design-pr6 4.5, A6).
 *
 * kitGroups (src/legacy-emit/kit.ts) reaches the three SDK emitters only
 * through sdkGroups. Each language is legacy or native as its switch file
 * (src/emit/switch/<lang>.ts) says, never both in one kit. Legacy runs the
 * moved group body in src/emit/legacy/<lang>.ts; native builds the EmitContext
 * once and calls the pack's emit. Each group renders when first reached.
 */
import type { EmittedSymbols } from "../client/bind.js";
import type { SurfaceBindingExtras } from "../client/manifest.js";
import type { ClientModel } from "../client/model.js";
import type { ApiGraph, GraphIndex } from "../graph/types.js";
import type { GenerationInputs } from "../kit/inputs.js";
import { packageNamesOf } from "../package-artifacts.js";
import { kitConstants, SDK_TARGETS, type SdkTarget } from "./contract.js";
import { descriptorsOf } from "./descriptor.js";
import type { LegacySdkBuild, SdkPackageSources } from "./legacy/shared.js";
import type { EmitContext, EmitResult, EmitStats, LanguagePack } from "./pack.js";
import { SWITCH as GO_SWITCH } from "./switch/go.js";
import { SWITCH as PYTHON_SWITCH } from "./switch/python.js";
import { SWITCH as TS_SWITCH } from "./switch/ts.js";
import type { SdkSwitch } from "./switch/types.js";
import { planTypes } from "./types.js";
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

export const SWITCHES: Readonly<Record<SdkTarget, SdkSwitch>> = Object.freeze({ ts: TS_SWITCH, python: PYTHON_SWITCH, go: GO_SWITCH });
/** Built from src/emit/switch/{ts,python,go}.ts. "legacy" until the lane flips its file. The switch files and this constant are deleted in stage X. */
export const SDK_EMITTER: Readonly<Record<SdkTarget, "legacy" | "native">> = Object.freeze({
  ts: TS_SWITCH.emitter,
  python: PYTHON_SWITCH.emitter,
  go: GO_SWITCH.emitter,
});

/** Where each language's type modules go (planTypes layout). */
function modelLayout(model: ClientModel, target: SdkTarget): { modelsRoot: string; maxLinesPerModule: number } {
  switch (target) {
    case "ts": return { modelsRoot: "sdk/models", maxLinesPerModule: 50_000 };
    case "python": return { modelsRoot: `${packageNamesOf(model.identity).pythonPath}/types`, maxLinesPerModule: 5_000 };
    case "go": return { modelsRoot: "go/models", maxLinesPerModule: 50_000 };
  }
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
  /** Native only: the pack's account. A legacy emitter records into LegacySdkBuild.emitted as it renders. */
  readonly emitted: readonly EmittedSymbols[];
  /** Legacy: the SDK inputs of the packages group. */
  readonly package: SdkPackageSources;
  /** Native: the package files the packages group takes in place of its own rendering for this language. */
  readonly packageFiles?: Readonly<Record<string, string>>;
  readonly extras?: SurfaceBindingExtras;
  readonly stamp?: RuntimeStampEntry;
  readonly stats?: EmitStats;
  readonly result?: EmitResult;
}
export interface SdkGroup {
  readonly target: SdkTarget;
  readonly emitter: "legacy" | "native";
  run(): SdkGroupRun;
}

function memo<T>(render: () => T): () => T {
  let value: { v: T } | undefined;
  return () => (value ??= { v: render() }).v;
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
  const packageFiles = result.packageFiles ? Object.fromEntries(result.packageFiles.map((file) => [file.path, file.text()] as const)) : undefined;
  return {
    files,
    userOwned,
    emitted: [result.emitted],
    package: {},
    ...(packageFiles ? { packageFiles } : {}),
    stamp: result.stamp,
    stats: result.stats,
    result,
  };
}

/**
 * The SDK emitter groups generateKit renders (A6), in target order. `legacy` is what the moved legacy bodies
 * read; `index` is read only by a native group. Each group renders when first reached and keeps its result.
 */
export function sdkGroups(
  model: ClientModel,
  graph: ApiGraph,
  index: GraphIndex,
  inputs: GenerationInputs,
  legacy: LegacySdkBuild,
  options: { switches?: Readonly<Record<SdkTarget, SdkSwitch>>; registry?: PackRegistry } = {},
): readonly SdkGroup[] {
  const switches = options.switches ?? SWITCHES;
  const registry = options.registry ?? REGISTRY;
  return SDK_TARGETS.map((target): SdkGroup => {
    const chosen = switches[target];
    if (chosen.emitter === "legacy") {
      const legacyRender = chosen.legacy;
      return {
        target,
        emitter: "legacy",
        run: memo(() => {
          const out = legacyRender(legacy);
          return { files: out.files, userOwned: [], emitted: [], package: out.package, ...(out.extras ? { extras: out.extras } : {}) };
        }),
      };
    }
    const pack = registry.packOf(target);
    if (!pack) throw new Error(`sdkGroups: ${target} is native but no pack is registered for it`);
    return { target, emitter: "native", run: memo(() => nativeRun(pack, emitContextOf(model, graph, index, inputs, target))) };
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
