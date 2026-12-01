// G6-05 (design-pr6.md 9.5), nightly: the 53 pinned specs plus Stripe and GitHub. Per spec, the
// build under test generates the kit, then the three SDKs are checked by their own toolchains:
// strict tsc (the strictest consumer settings of design 5.15), pyright strict (the package's pinned
// pyright, with the kit's declared requirements in a uv venv), go vet and go build.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedSpec, SpecNotPinned } from "../../core/kits.js";
import { dataPath, sha256 } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import { goEnv, provisionGoDeps } from "../../criteria/go-sdk/support.js";
import { type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { lastLines, proportion, type Pr6Context } from "./context.js";
import { pythonPackageDir } from "./kits.js";

interface Specs53Lock {
  specs: Array<{ id: string; sha256?: string }>;
}
interface GateManifest {
  specs?: Array<{ id: string; sha256?: string }>;
}

/**
 * The corpus ids: every specs53 entry resolved to the id bench pins it under (its own id, or the
 * gate id with the same sha256), then stripe and github. An entry bench cannot pin is returned apart.
 */
export function corpusSpecIds(root: string): { ids: string[]; unpinned: string[] } {
  const lock = JSON.parse(readFileSync(dataPath("corpus/specs53.lock.json", root), "utf8")) as Specs53Lock;
  const bySha = new Map<string, string>();
  for (const file of [join(root, "corpus", "gate", "manifest.json"), dataPath("corpus/gate-kits.json", root)]) {
    if (!existsSync(file)) continue;
    for (const spec of (JSON.parse(readFileSync(file, "utf8")) as GateManifest).specs ?? []) if (spec.sha256) bySha.set(spec.sha256, spec.id);
  }
  const ids: string[] = [];
  const unpinned: string[] = [];
  for (const entry of lock.specs) {
    let id: string | undefined;
    try {
      id = pinnedSpec(entry.id, root).id;
    } catch (error) {
      if (!(error instanceof SpecNotPinned)) throw error;
      id = entry.sha256 ? bySha.get(entry.sha256) : undefined;
    }
    if (id) ids.push(id);
    else unpinned.push(entry.id);
  }
  for (const extra of ["stripe", "github"]) if (!ids.includes(extra)) ids.push(extra);
  return { ids: [...new Set(ids)], unpinned };
}

export const STRICT_TS = {
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  verbatimModuleSyntax: true,
  skipLibCheck: false,
  // The kits import their own modules by .ts path; tsc accepts that only with noEmit (kept true here).
  allowImportingTsExtensions: true,
  noEmit: true,
  target: "ES2022",
  module: "NodeNext",
  moduleResolution: "NodeNext",
  lib: ["ES2022", "DOM"],
  types: [],
};

async function strictTsc(ctx: Pr6Context, kitDir: string, scratch: string): Promise<string | undefined> {
  const include = ["sdk/**/*.ts", "sdk.ts"].map((glob) => join(kitDir, glob));
  if (!existsSync(join(kitDir, "sdk")) && !existsSync(join(kitDir, "sdk.ts"))) return "no TypeScript SDK";
  const config = join(scratch, "tsconfig.strict.json");
  writeFileSync(config, JSON.stringify({ compilerOptions: STRICT_TS, include }, null, 2));
  const tsc = join(ctx.inputs.repoRoot, "node_modules", "typescript", "bin", "tsc");
  const result = await runProcess(process.execPath, [tsc, "-p", config], { cwd: scratch, env: ctx.childEnv(scratch), timeoutMs: 900_000 });
  if (result.exit === 0) return undefined;
  const errors = (result.stdout.match(/error TS\d+/g) ?? []).length;
  return `strict tsc: ${errors} errors, first: ${lastLines(result.stdout.split("\n").find((line) => line.includes("error TS")) ?? result.stderr, 1)}`;
}

/** The dependencies a kit's pyproject.toml declares. */
export function kitRequirements(kitDir: string): string[] {
  const toml = existsSync(join(kitDir, "pyproject.toml")) ? readFileSync(join(kitDir, "pyproject.toml"), "utf8") : "";
  return [...(/^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(toml)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
}

/** One uv venv per requirement set, in the bench cache. */
export async function pythonVenv(ctx: Pr6Context, requirements: readonly string[]): Promise<{ venv?: string; why?: string }> {
  return ctx.once(`venv:${[...requirements].sort().join(",")}`, async () => {
    const venv = join(ctx.inputs.cacheDir, "gates-pr6-venvs", sha256([...requirements].sort().join("\n")).slice(0, 16));
    const python = join(venv, "bin", "python");
    if (!existsSync(python)) {
      mkdirSync(join(venv, ".."), { recursive: true });
      const made = await runProcess("uv", ["venv", venv, "--python", "3.12", "--quiet"], { timeoutMs: 300_000 });
      if (made.exit !== 0) return { why: `uv venv failed: ${lastLines(made.stderr)}` };
    }
    if (requirements.length) {
      // --python gets the venv directory: uv 0.11.26 refuses the symlinked interpreter inside it.
      const installed = await runProcess("uv", ["pip", "install", "--python", venv, "--quiet", ...requirements], { timeoutMs: 600_000 });
      if (installed.exit !== 0) return { why: `uv pip install failed: ${lastLines(installed.stderr)}` };
    }
    return { venv };
  });
}

async function pyrightStrict(ctx: Pr6Context, kitDir: string, scratch: string): Promise<string | undefined> {
  const pkg = pythonPackageDir(kitDir);
  if (!pkg) return "no Python package";
  const env = await pythonVenv(ctx, kitRequirements(kitDir));
  if (!env.venv) return `pyright not run: ${env.why}`;
  const config = join(scratch, "pyrightconfig.json");
  writeFileSync(config, JSON.stringify({ include: [pkg], typeCheckingMode: "strict", pythonVersion: "3.9", venvPath: join(env.venv, ".."), venv: env.venv.split("/").at(-1) }, null, 2));
  const pyright = join(ctx.inputs.repoRoot, "node_modules", "pyright", "index.js");
  if (!existsSync(pyright)) return "pyright is not in node_modules";
  const result = await runProcess(process.execPath, [pyright, "-p", config, "--outputjson"], { cwd: scratch, env: ctx.childEnv(scratch), timeoutMs: 900_000 });
  if (result.exit === 0) return undefined;
  try {
    const summary = (JSON.parse(result.stdout) as { summary?: { errorCount?: number } }).summary;
    return `pyright strict: ${summary?.errorCount ?? "?"} errors`;
  } catch {
    return `pyright strict exit ${result.exit}: ${lastLines(result.stderr)}`;
  }
}

async function goChecks(ctx: Pr6Context, kitDir: string): Promise<string | undefined> {
  const dir = join(kitDir, "go");
  if (!existsSync(join(dir, "go.mod"))) return "no Go module";
  const provision = await provisionGoDeps(ctx.inputs.cacheDir, dir);
  if (provision.error) return `go dependencies: ${provision.error}`;
  for (const args of [["vet", "./..."], ["build", "./..."]]) {
    const result = await runProcess("go", args, { cwd: dir, env: goEnv(ctx.inputs.cacheDir), timeoutMs: 900_000 });
    if (result.exit !== 0) return `go ${args[0]}: ${lastLines(result.stderr || result.stdout)}`;
  }
  return undefined;
}

/** `subset` measures only those ids (a probe of the scorer, never a gate result: the note says so). */
export function corpusCompile(subset?: readonly string[]) {
  return async (ctx: Pr6Context): Promise<OrgMeasure> => {
    const corpus = corpusSpecIds(ctx.inputs.repoRoot);
    const ids = subset?.length ? corpus.ids.filter((id) => subset.includes(id)) : corpus.ids;
    const notes: string[] = [];
    if (subset?.length) notes.push(`SUBSET RUN of ${ids.length} specs (${ids.join(", ")}): not a gate result`);
    if (corpus.unpinned.length) notes.push(`${corpus.unpinned.length} specs53 entries are not pinned for bench and count as not clean: ${corpus.unpinned.slice(0, 5).join(", ")}`);
    const lines: MeasureLine[] = [];
    let clean = 0;
    for (const specId of ids) {
      const kit = await ctx.kit(specId);
      if (kit.exit !== 0) {
        lines.push({ key: specId, n: 1, successes: 0, detail: `generate exit ${kit.exit}: ${lastLines(kit.stderrTail)}` });
        continue;
      }
      const scratch = ctx.scratch(`corpus-${specId}`);
      const problems = (await Promise.all([strictTsc(ctx, kit.dir, scratch), pyrightStrict(ctx, kit.dir, scratch), goChecks(ctx, kit.dir)])).filter((problem): problem is string => Boolean(problem));
      if (!problems.length) clean += 1;
      lines.push({ key: specId, n: 1, successes: problems.length ? 0 : 1, ...(problems.length ? { detail: problems.join("; ") } : {}) });
    }
    notes.push("a spec whose generate fails counts as not clean (the scorer does not tell a parse failure from a generator failure)");
    return proportion(clean, (subset?.length ? 0 : corpus.unpinned.length) + ids.length, lines, notes);
  };
}
