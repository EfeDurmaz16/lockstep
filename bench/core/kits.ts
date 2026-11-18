// Kits: generate through a Lockstep CLI given by path, cached by content hash. The key covers the
// build (every file of the dist/src dir that holds the CLI), the spec bytes and the flags, so a
// changed build or spec never reuses a stale kit, and an old commit's build can be judged the same way.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { dataPath, repoRoot, sha256, treeHash } from "./paths.js";
import { runProcess, tail } from "./proc.js";

export interface KitRequest {
  specId: string;
  lockstepCli: string;
  flags?: string[];
}
export interface BuiltKit {
  dir: string;
  key: string;
  cached: boolean;
  generateMs: number;
  exit: number;
  stderrTail: string;
  /** surface-manifest.v2.json was written next to the kit (the CLI has the command). */
  manifest: boolean;
  /** The spec file the kit was generated from. */
  specFile: string;
}

export class SpecNotPinned extends Error {}

interface PinnedSpec {
  id: string;
  url?: string;
  sha256?: string;
  format?: "json" | "yaml";
  /** A file already on disk (house example, trap, fixture). */
  path?: string;
  real: boolean;
}

const HOUSE: Record<string, string> = {
  harbor: "examples/harbor/openapi.yaml",
  widget: "examples/widget/openapi.yaml",
};

/** The gate manifest of the corpus (corpus/gate/manifest.json), plus bench/data/corpus/gate-kits.json when B3 commits it. */
function gateSpecs(root: string): Map<string, PinnedSpec> {
  const out = new Map<string, PinnedSpec>();
  const gate = join(root, "corpus", "gate", "manifest.json");
  if (existsSync(gate)) {
    const manifest = JSON.parse(readFileSync(gate, "utf8")) as { specs?: Array<{ id: string; url: string; sha256: string; format: "json" | "yaml" }> };
    for (const spec of manifest.specs ?? []) out.set(spec.id, { id: spec.id, url: spec.url, sha256: spec.sha256, format: spec.format, real: true });
  }
  const kits = dataPath("corpus/gate-kits.json", root);
  if (existsSync(kits)) {
    const file = JSON.parse(readFileSync(kits, "utf8")) as { specs?: Array<{ id: string; url?: string; sha256?: string; format?: "json" | "yaml"; path?: string; real?: boolean }> };
    for (const spec of file.specs ?? []) out.set(spec.id, { id: spec.id, url: spec.url, sha256: spec.sha256, format: spec.format, path: spec.path ? resolve(root, spec.path) : undefined, real: spec.real ?? true });
  }
  return out;
}

/** How a spec id resolves: house example, trap spec, a file, or a pinned real spec. Throws SpecNotPinned. */
export function pinnedSpec(specId: string, root = repoRoot()): PinnedSpec {
  if (HOUSE[specId]) return { id: specId, path: join(root, HOUSE[specId]), real: false };
  if (specId.startsWith("trap:")) {
    const name = specId.slice("trap:".length);
    for (const ext of ["yaml", "json"]) {
      const path = dataPath(`traps/${name}.${ext}`, root);
      if (existsSync(path)) return { id: specId, path, real: false };
    }
    throw new SpecNotPinned(`trap spec ${name} is not in bench/data/traps`);
  }
  if (specId.startsWith("file:")) {
    const file = specId.slice("file:".length);
    return { id: specId, path: isAbsolute(file) ? file : join(root, file), real: false };
  }
  const gate = gateSpecs(root).get(specId);
  if (!gate) throw new SpecNotPinned(`spec ${specId} is not pinned (not a house example, a trap, or a corpus gate id)`);
  return gate;
}

function cachedSpecPath(spec: PinnedSpec, cacheDir: string): string {
  return join(cacheDir, "specs", `${spec.sha256}.${spec.format ?? "json"}`);
}

/** The spec file for an id, when it is on disk now. Throws SpecNotPinned when it is not pinned or not fetched. */
export function specPath(specId: string, cacheDir?: string, root = repoRoot()): string {
  const spec = pinnedSpec(specId, root);
  if (spec.path) return spec.path;
  if (!cacheDir || !spec.sha256) throw new SpecNotPinned(`spec ${specId} is pinned by URL; fetch it into the bench cache first`);
  const path = cachedSpecPath(spec, cacheDir);
  if (!existsSync(path)) throw new SpecNotPinned(`spec ${specId} is not in the bench cache yet (${path})`);
  return path;
}

/** The spec file for an id, fetched by its pinned URL and checked against its sha256 when it is not cached. */
export async function ensureSpec(specId: string, cacheDir: string, root = repoRoot()): Promise<string> {
  const spec = pinnedSpec(specId, root);
  if (spec.path) {
    if (!existsSync(spec.path)) throw new SpecNotPinned(`spec ${specId}: ${spec.path} does not exist`);
    return spec.path;
  }
  if (!spec.url || !spec.sha256) throw new SpecNotPinned(`spec ${specId} has no url and sha256`);
  const path = cachedSpecPath(spec, cacheDir);
  if (existsSync(path) && sha256(readFileSync(path)) === spec.sha256) return path;
  const response = await fetch(spec.url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new SpecNotPinned(`spec ${specId}: fetch ${spec.url} answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const got = sha256(bytes);
  if (got !== spec.sha256) throw new SpecNotPinned(`spec ${specId}: sha256 ${got} is not the pinned ${spec.sha256}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

export function isRealSpec(specId: string, root = repoRoot()): boolean {
  try {
    return pinnedSpec(specId, root).real;
  } catch {
    return false;
  }
}

/** sha256 over the sorted (path, sha256) list of the dist/src dir that holds lockstepCli. */
export function buildHash(lockstepCli: string): string {
  return treeHash(dirname(resolve(lockstepCli)));
}

export function kitKey(lockstepCli: string, specFile: string, flags: readonly string[] = []): string {
  return sha256([buildHash(lockstepCli), sha256(readFileSync(specFile)), flags.join("\0")].join("\n"));
}

const META = ".bench-kit.json";
/** Where bench keeps the model of a kit that does not ship ir.json (generate leaves it out above 1.5 MB). */
export const BENCH_IR = ".bench-ir.json";

/** roles.ts reads ir.json; when the kit omits it, `analyze <spec> --out <kit>/.bench-ir.json` with the same build. */
async function ensureBenchIr(dir: string, specFile: string, lockstepCli: string): Promise<void> {
  if (existsSync(join(dir, "ir.json")) || existsSync(join(dir, BENCH_IR))) return;
  const cwd = join(dir, "..", `.analyze-${process.pid}-${Math.random().toString(16).slice(2, 8)}`);
  mkdirSync(cwd, { recursive: true });
  try {
    await runProcess(process.execPath, [lockstepCli, "analyze", specFile, "--out", join(dir, BENCH_IR)], { cwd, timeoutMs: 300_000 });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** The generate flags that change the manifest, in the form surface-manifest takes them. */
function manifestFlags(flags: readonly string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index]!;
    if (flag === "--no-sanitize") out.push(flag);
    else if (flag === "--mcp" && flags[index + 1]) out.push(flag, flags[(index += 1)]!);
    else if (flag.startsWith("--mcp=")) out.push(flag);
  }
  return out;
}

/**
 * Generate a kit with `generate <spec> --out <dir>` from an empty working dir (no project file is
 * picked up), then `surface-manifest <spec> --out <dir>/surface-manifest.v2.json` when the CLI has
 * that command. A failed generate is cached as failed with its stderr.
 */
export async function buildKit(request: KitRequest, cacheDir: string, root = repoRoot()): Promise<BuiltKit> {
  const specFile = await ensureSpec(request.specId, cacheDir, root);
  const flags = request.flags ?? [];
  const key = kitKey(request.lockstepCli, specFile, flags);
  const dir = join(cacheDir, "kits", key);
  const metaPath = join(dir, META);
  if (existsSync(metaPath)) {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as Omit<BuiltKit, "dir" | "cached" | "specFile">;
    if (meta.exit === 0) await ensureBenchIr(dir, specFile, request.lockstepCli);
    return { ...meta, dir, cached: true, specFile };
  }
  const work = join(cacheDir, "kits", `.work-${process.pid}-${Math.random().toString(16).slice(2, 8)}`);
  const cwd = join(work, "cwd");
  const out = join(work, "kit");
  mkdirSync(cwd, { recursive: true });
  const generate = await runProcess(process.execPath, [request.lockstepCli, "generate", specFile, "--out", out, ...flags], { cwd, timeoutMs: 600_000 });
  let manifest = false;
  if (generate.exit === 0) {
    const surface = await runProcess(process.execPath, [request.lockstepCli, "surface-manifest", specFile, "--out", join(out, "surface-manifest.v2.json"), ...manifestFlags(flags)], { cwd, timeoutMs: 300_000 });
    manifest = surface.exit === 0;
    await ensureBenchIr(out, specFile, request.lockstepCli);
  } else {
    mkdirSync(out, { recursive: true });
  }
  const meta = { key, generateMs: Math.round(generate.ms), exit: generate.exit ?? -1, stderrTail: tail(generate.stderr || generate.stdout, 20), manifest };
  writeFileSync(join(out, META), `${JSON.stringify(meta, null, 2)}\n`);
  mkdirSync(join(cacheDir, "kits"), { recursive: true });
  try {
    renameSync(out, dir);
  } catch {
    // Another builder won the race; its kit has the same key, so it is the same kit.
  }
  rmSync(work, { recursive: true, force: true });
  return { ...meta, dir, cached: false, specFile };
}
