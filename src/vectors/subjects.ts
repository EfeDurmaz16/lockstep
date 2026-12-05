/**
 * What a vector runs against (design-pr6 4.8, 5.13). Two kinds of subject speak the same wirekit protocol:
 *
 * - kit: a kit generated in memory from the fixture spec (no project file, no kit folder: the vector's config
 *   and mint mode are the only settings), written once under `<cacheDir>/kits/<content hash>` and reached through
 *   the kernel hosts with the bindings of its own surface-manifest.v2.json (filled by surfaceManifestOf).
 * - runtime: the runtime's own host program (LanguagePack.vectors.runtimeHost), which calls the runtime with
 *   the operation's descriptor and no generated code. Its bindings are kind "adapter"; the descriptors come from
 *   descriptorsOf, written to `<cacheDir>/runtime/<content hash>.json` in the descriptors.lock.json shape, and
 *   the host gets that file as `entry` with `client.options = { spec, target }`.
 *
 * A subject that cannot run here (a runtime host not built yet, a missing Go or uv toolchain) is returned with
 * `skip` set and a reason; the runner reports its vectors as skipped, never as failed.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planClient, type ClientConfig } from "../client/plan.js";
import { canonicalJson } from "../corpus-registry.js";
import { kitConstants, loadRuntimeVersion, SDK_TARGETS, type KitConstants, type SdkTarget } from "../emit/contract.js";
import { descriptorsOf, type OperationDescriptorData } from "../emit/descriptor.js";
import { GO_VECTOR_HOST } from "../emit/go/index.js";
import { PYTHON_VECTOR_HOST } from "../emit/python/index.js";
import { packOf } from "../emit/registry.js";
import { TS_VECTOR_HOST } from "../emit/ts/index.js";
import { openApi } from "../graph/lower.js";
import type { ApiGraph } from "../graph/types.js";
import { generateKit, kitFiles, writeKit } from "../kit/generate.js";
import { inputsOf, type GenerationInputs } from "../kit/inputs.js";
import type { Spawner } from "../runtime/spawn.js";
import { contentDigest } from "../source/document.js";
import { bindingsFor, loadSpecFor, parseSurfaceManifest, SURFACE_MANIFEST_V2_FILE } from "../surface/manifest.js";
import { goToolEnv } from "../wirekit/env.js";
import type { LoadSpec, OpBinding, WorkerOptions } from "../wirekit/index.js";
import { vectorSpecPath } from "./load.js";
import { sdkTargetOf, type MintMode, type Vector, type VectorTarget } from "./types.js";

export interface VectorSubject {
  readonly kind: "kit" | "runtime";
  readonly target: VectorTarget;
  readonly spec: string;
  readonly mint: MintMode;
  /** The LoadSpec without credentials and env (the vector supplies those). */
  readonly load: Omit<LoadSpec, "credentials" | "env">;
  /** Set when the subject cannot run here: every vector of it is reported skipped with this reason. */
  readonly skip?: string;
  /** What startWorker needs beyond the load: the host's start environment and the host build cache. */
  readonly worker: Pick<WorkerOptions, "env" | "cacheDir">;
  dispose(): Promise<void>;
}

export interface VectorSubjectRequest {
  kind: "kit" | "runtime";
  target: VectorTarget;
  spec: string;
  mint: MintMode;
  config?: Vector["config"];
  packageRootDir: string;
  cacheDir: string;
  /** For the toolchain probe (which go, which uv). Without it the toolchain is not probed and the host reports. */
  spawn?: Pick<Spawner, "which">;
}

/** Memo of one run: a kit is generated once per (spec, config, mint), whatever the number of targets; a generation that threw is kept as its error. */
export type VectorKitMemo = Map<string, GeneratedVectorKit | Error>;

export interface GeneratedVectorKit {
  readonly dir: string;
  /** sha256 of the sorted (path, bytes digest) list: the cache key. */
  readonly sha256: string;
  readonly manifestText: string;
}

/** The descriptors.lock.json shape: per fixture spec and SDK target, the constants and every operation's descriptor. */
export interface DescriptorsLock {
  schema: "lockstep.descriptors/v1";
  runtimeVersion: string;
  specs: Record<string, Partial<Record<SdkTarget, { constants: KitConstants; operations: Record<string, OperationDescriptorData> }>>>;
}

const RUNTIME_HOST_SOURCE: Record<SdkTarget, string> = {
  ts: TS_VECTOR_HOST,
  python: PYTHON_VECTOR_HOST,
  go: join("runtime/go", GO_VECTOR_HOST),
};
const TOOLCHAIN: Record<VectorTarget, string> = { ts: "node", python: "uv", "python-async": "uv", go: "go" };

function noop(): Promise<void> {
  return Promise.resolve();
}

/** The fixture spec, read and lowered once per call. */
function fixture(packageRootDir: string, spec: string): { path: string; text: string; graph: ApiGraph } {
  const path = vectorSpecPath(packageRootDir, spec);
  const text = readFileSync(path, "utf8");
  return { path, text, graph: openApi(path, { text }).graph };
}

/** The client config of a vector kit: the product defaults with no project file, then the vector's config and mint mode. */
export function vectorClientConfig(base: ClientConfig, mint: MintMode, config: Vector["config"] | undefined): ClientConfig {
  return {
    ...base,
    idempotency: { ...base.idempotency, mint },
    ...(config?.sdk ? { sdk: { ...config.sdk } } : {}),
    ...(config?.authFallback ? { auth: { fallback: config.authFallback } } : {}),
  };
}

function vectorInputs(packageRootDir: string, path: string, text: string, mint: MintMode, config: Vector["config"] | undefined): GenerationInputs {
  const base = inputsOf({}, { cwd: packageRootDir, project: null, specOverride: path, specText: text });
  return { ...base, client: vectorClientConfig(base.client, mint, config) };
}

function memoKey(spec: string, mint: MintMode, config: Vector["config"] | undefined): string {
  return canonicalJson({ spec, mint, config: config ?? null });
}

/** Writes `files()` into `final` through a fresh sibling dir and a rename, so a reader never sees half a kit. */
function writeOnce(final: string, write: (dir: string) => void): void {
  if (existsSync(join(final, ".complete"))) return;
  mkdirSync(join(final, ".."), { recursive: true });
  const staging = mkdtempSync(`${final}.staging-`);
  try {
    write(staging);
    writeFileSync(join(staging, ".complete"), "");
    rmSync(final, { recursive: true, force: true });
    renameSync(staging, final);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** The vector kit of (spec, config, mint): generated in memory, written under the cache by content hash. */
export function vectorKit(request: Pick<VectorSubjectRequest, "spec" | "mint" | "config" | "packageRootDir" | "cacheDir">, memo?: VectorKitMemo): GeneratedVectorKit {
  const key = memoKey(request.spec, request.mint, request.config);
  const known = memo?.get(key);
  if (known instanceof Error) throw known;
  if (known) return known;
  try {
    const generated = generateVectorKit(request);
    memo?.set(key, generated);
    return generated;
  } catch (error) {
    memo?.set(key, error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
}

function generateVectorKit(request: Pick<VectorSubjectRequest, "spec" | "mint" | "config" | "packageRootDir" | "cacheDir">): GeneratedVectorKit {
  const { path, text, graph } = fixture(request.packageRootDir, request.spec);
  const kit = generateKit(graph, vectorInputs(request.packageRootDir, path, text, request.mint, request.config));
  const files = kitFiles(kit);
  const manifestText = files[SURFACE_MANIFEST_V2_FILE];
  if (manifestText === undefined) throw new Error(`the ${request.spec} vector kit has no ${SURFACE_MANIFEST_V2_FILE}`);
  const listing = Object.keys(files).sort().map((file) => `${file}\0${contentDigest(files[file]!)}`).join("\n");
  const sha256 = contentDigest(listing).slice("sha256:".length);
  const dir = join(request.cacheDir, "kits", `${request.spec}-${sha256.slice(0, 16)}`);
  writeOnce(dir, (staging) => {
    writeKit(kit, staging);
  });
  return { dir, sha256, manifestText };
}

/** Neutral camelCase credential names (apiKey) in each target's spelling: Python takes keyword arguments. */
export function credentialsFor(target: VectorTarget, credentials: Record<string, string>): Record<string, string> {
  if (target !== "python" && target !== "python-async") return { ...credentials };
  return Object.fromEntries(Object.entries(credentials).map(([name, value]) => [name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), value]));
}

/**
 * Neutral vector client options (maxRetries, timeoutMs, defaultHeaders, ...) in a generated kit's spelling. A
 * runtime vector host maps them itself; the kernel kit hosts pass the load options to the client constructor
 * as they are, so the runner spells them: Python takes snake_case keywords and a timeout in seconds, the
 * TypeScript client a `timeout` in milliseconds. Go kit hosts take no client options from the load.
 */
export function clientOptionsFor(target: VectorTarget, kind: "kit" | "runtime", options: Record<string, unknown>): Record<string, unknown> {
  if (kind === "runtime") return { ...options };
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(options)) {
    if (name === "timeoutMs" && typeof value === "number") {
      if (target === "python" || target === "python-async") out.timeout = value / 1000;
      else out.timeout = value;
      continue;
    }
    out[target === "python" || target === "python-async" ? name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`) : name] = value;
  }
  return out;
}

/** The descriptors and constants of one fixture spec for the given SDK targets (vectors export --descriptors, runtime subjects). */
export function descriptorsFor(packageRootDir: string, spec: string, targets: readonly SdkTarget[], mint: MintMode = "never", config?: Vector["config"]): DescriptorsLock["specs"][string] {
  const { path, text, graph } = fixture(packageRootDir, spec);
  const inputs = vectorInputs(packageRootDir, path, text, mint, config);
  const model = planClient(graph, inputs.client, inputs.lock);
  const contract = inputs.runtimes.contract;
  const out: DescriptorsLock["specs"][string] = {};
  for (const target of targets) {
    const runtime = inputs.runtimes.packs[target];
    const operations: Record<string, OperationDescriptorData> = {};
    for (const [key, descriptor] of descriptorsOf(model, graph, target)) operations[key] = descriptor;
    out[target] = { constants: kitConstants(model, contract, target, runtime.version), operations };
  }
  return out;
}

/** descriptors.lock.json over every named fixture spec, all three SDK targets, mint mode never. */
export function descriptorsLock(packageRootDir: string, specs: readonly string[]): DescriptorsLock {
  const out: DescriptorsLock = { schema: "lockstep.descriptors/v1", runtimeVersion: loadRuntimeVersion(packageRootDir), specs: {} };
  for (const spec of specs) out.specs[spec] = descriptorsFor(packageRootDir, spec, SDK_TARGETS);
  return out;
}

function missingToolchain(request: VectorSubjectRequest): string | undefined {
  const tool = TOOLCHAIN[request.target];
  if (!request.spawn || tool === "node") return undefined;
  return request.spawn.which(tool) ? undefined : `${tool} is not on the PATH: ${request.target} skipped`;
}

function skipped(request: VectorSubjectRequest, reason: string): VectorSubject {
  return { kind: request.kind, target: request.target, spec: request.spec, mint: request.mint, load: { target: request.target, entry: "-", bindings: {} }, skip: reason, worker: {}, dispose: noop };
}

/** The worker start environment of a kit or runtime host: the Go toolchain's own state for Go, the host's default otherwise. */
function workerEnv(target: VectorTarget, hostEnv: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv | undefined {
  if (target === "go") return { ...goToolEnv({}), ...(hostEnv ?? {}) };
  return hostEnv;
}

export async function vectorSubject(request: VectorSubjectRequest, memo?: VectorKitMemo): Promise<VectorSubject> {
  const toolchain = missingToolchain(request);
  if (toolchain) return skipped(request, toolchain);
  const hostCache = join(request.cacheDir, "hosts");
  if (request.kind === "kit") {
    const kit = vectorKit(request, memo);
    const manifest = parseSurfaceManifest(kit.manifestText);
    let base: Omit<LoadSpec, "bindings" | "credentials" | "env">;
    try {
      base = loadSpecFor(manifest, request.target, kit.dir);
    } catch (error) {
      return skipped(request, `the ${request.spec} kit has no ${request.target} surface: ${error instanceof Error ? error.message : String(error)}`);
    }
    return {
      kind: "kit",
      target: request.target,
      spec: request.spec,
      mint: request.mint,
      load: { ...base, bindings: bindingsFor(manifest, request.target) },
      worker: { cacheDir: hostCache, ...(request.target === "go" ? { env: workerEnv("go", undefined) } : {}) },
      dispose: noop,
    };
  }

  const sdkTarget = sdkTargetOf(request.target);
  const source = join(request.packageRootDir, RUNTIME_HOST_SOURCE[sdkTarget]);
  if (!existsSync(source)) return skipped(request, `the ${sdkTarget} runtime host ${RUNTIME_HOST_SOURCE[sdkTarget]} is not built yet: ${request.target} skipped`);
  const pack = packOf(sdkTarget);
  if (!pack) return skipped(request, `no ${sdkTarget} pack in the registry`);
  const lock: DescriptorsLock = {
    schema: "lockstep.descriptors/v1",
    runtimeVersion: loadRuntimeVersion(request.packageRootDir),
    specs: { [request.spec]: descriptorsFor(request.packageRootDir, request.spec, [sdkTarget], request.mint, request.config) },
  };
  const text = `${canonicalJson(lock)}\n`;
  const file = join(request.cacheDir, "runtime", `${request.spec}-${sdkTarget}-${contentDigest(text).slice("sha256:".length, "sha256:".length + 16)}.json`);
  if (!existsSync(file)) {
    mkdirSync(join(file, ".."), { recursive: true });
    const staging = `${file}.${process.pid}.tmp`;
    writeFileSync(staging, text);
    renameSync(staging, file);
  }
  mkdirSync(join(request.cacheDir, "scratch"), { recursive: true });
  const scratch = mkdtempSync(join(request.cacheDir, "scratch", `${request.target}-`));
  const program = pack.vectors.runtimeHost(request.packageRootDir, scratch, request.target);
  const operations = Object.keys(lock.specs[request.spec]?.[sdkTarget]?.operations ?? {});
  const bindings: Record<string, OpBinding> = Object.fromEntries(operations.map((key) => [key, { kind: "adapter" } as const]));
  const env = workerEnv(request.target, program.env);
  return {
    kind: "runtime",
    target: request.target,
    spec: request.spec,
    mint: request.mint,
    load: {
      target: request.target,
      entry: file,
      client: { options: { spec: request.spec, target: sdkTarget } },
      bindings,
      hostCommand: { command: program.command, args: program.args, ...(program.cwd ? { cwd: program.cwd } : {}) },
    },
    worker: { cacheDir: hostCache, ...(env ? { env } : {}) },
    dispose: async () => {
      await program.dispose?.();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
