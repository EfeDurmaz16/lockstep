/**
 * A language pack (design-pr6 4.5): everything one generated language needs,
 * behind one interface. The three built-in packs live in src/emit/{ts,python,go};
 * the registry (src/emit/registry.ts) lists them. A pack's `id` is a plain string
 * so a new pack needs no edit outside its folder and a registry (cut C10).
 */
import type { EmittedSymbols } from "../client/bind.js";
import type { ClientModel, KitIdentity } from "../client/model.js";
import type { TargetProfile } from "../client/targets/registry.js";
import type { ApiGraph, GraphIndex } from "../graph/types.js";
import type { GenerationInputs } from "../kit/inputs.js";
import type { KitFile } from "../kit/generate.js";
import type { OperationKey } from "../match/key.js";
import type { OpBinding } from "../wirekit/protocol.js";
import type { WorkerTarget } from "../wirekit/worker.js";
import type { HostProgram } from "../wirekit/hosts/index.js";
import type { KitConstants, RuntimeContract, SdkTarget } from "./contract.js";
import type { OperationDescriptorData } from "./descriptor.js";
import type { TypePlan } from "./types.js";
import type { RuntimePack, RuntimeStampEntry } from "./vendor.js";

/**
 * The part of the writer (src/codegen, stage W) the pack contract names. Stage W's LanguageWriter is a
 * structural superset of this, so a pack built on it satisfies the field as declared here.
 */
export interface PackWriter {
  readonly language: SdkTarget;
}

export interface EmitContext {
  readonly model: ClientModel;
  readonly graph: ApiGraph;
  readonly index: GraphIndex;
  readonly inputs: GenerationInputs;
  readonly contract: RuntimeContract;
  readonly runtime: RuntimePack;
  readonly constants: KitConstants;
  readonly descriptors: ReadonlyMap<OperationKey, OperationDescriptorData>;
  readonly types: TypePlan;
}
export interface EmitStats {
  readonly operations: number; readonly resourceLines: number; readonly modelLines: number;
  readonly files: number; readonly largestFile: { readonly path: string; readonly lines: number };
}
export interface EmitResult {
  readonly files: readonly KitFile[];
  readonly emitted: EmittedSymbols;
  readonly stamp: RuntimeStampEntry;
  readonly stats: EmitStats;
  /**
   * The package files emitPackage writes (package.json fields, pyproject.toml, the Python package tree): the
   * packages group takes them in place of its own rendering for this language. Absent: the pack has none.
   */
  readonly packageFiles?: readonly KitFile[];
  /** This language's section of the kit's api.md (one Stainless line per method), joined by the docs group. */
  readonly apiMd?: string;
}
export interface PackGate {
  /** "tsc-strict", "pyright", "py-import", "gofmt", "go-vet", "go-build". */
  readonly id: string;
  readonly command: string; readonly args: readonly string[]; readonly cwd: string; readonly timeoutMs: number;
  /**
   * The lowest gate level that runs it. "offline" is what `generate` runs by default: no package is resolved
   * or downloaded and no generated code runs. "fast" (`--gate=fast`) adds what may resolve packages or import the
   * generated package; "full" adds the test runners and pyright.
   */
  readonly level: "offline" | "fast" | "full";
  /** Text in the command's output that means the tool cannot run here offline (no such interpreter): skipped, not failed. */
  readonly unavailable?: string;
}
export interface LanguagePack {
  /** A TargetId for the three built-in packs. A plain string is allowed so a new pack needs no edit outside its folder and the registries. */
  readonly id: string;
  readonly profile: TargetProfile;
  readonly writer: PackWriter;
  /** Lazy: every file's text is rendered when first read. */
  emit(ctx: EmitContext): EmitResult;
  /** The example call of one operation as source text in this language. */
  example(ctx: EmitContext, key: OperationKey): string;
  /** How the kernel hosts reach one operation of the emitted kit. Carried to surfaceManifestOf through EmittedSymbol.binding (A10). */
  binding(ctx: EmitContext, key: OperationKey): OpBinding;
  /** Toolchain commands for a written kit. Pure: builds the list, runs nothing. */
  gates(kitDir: string, identity: KitIdentity): readonly PackGate[];
  /**
   * How `lockstep vectors` reaches this language: the kernel worker targets for a kit, and the runtime's own
   * host program. `target` picks the Python mode (python or python-async); the other packs ignore it.
   */
  readonly vectors: { readonly targets: readonly WorkerTarget[]; runtimeHost(packageRootDir: string, scratch: string, target?: WorkerTarget): HostProgram };
}

/** Thrown by a pack whose emitter is not built yet. */
/**
 * A model name a pack cannot declare as written: every pack refuses it the same way, and none repairs it (decision
 * 0.3; the planner owns names). generate reports it as a diagnosed exit 1.
 */
export class InvalidModelName extends Error {
  readonly identifier: string;
  readonly language: string;
  constructor(language: string, identifier: string, what: string) {
    super(`${language} pack: the model names ${what} "${identifier}", which is not a ${language === "ts" ? "TypeScript" : language === "python" ? "Python" : "Go"} identifier`);
    this.name = "InvalidModelName";
    this.identifier = identifier;
    this.language = language;
  }
}

export class PackNotBuilt extends Error {
  constructor(pack: string, member: string) {
    super(`${pack} pack: ${member} is not built`);
    this.name = "PackNotBuilt";
  }
}
