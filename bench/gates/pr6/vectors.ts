// Gate rows that read the shared behavior vectors (design-pr6.md 9.3 to 9.5): G6-01 kit, G6-02
// runtime and pure, G6-03 mutation bite, G6-04 divergence, G6-12 forward compatibility. Every run
// is `lockstep vectors ...` of the build under test; a build without the command is not measured.
import { cpSync, existsSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { applyMutation, MutationNotApplied, replaceInFile } from "../../core/mutation.js";
import { dataPath } from "../../core/paths.js";
import { cliToolRunner } from "../../core/tools.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { absentCommand, count, lastLines, proportion, type Pr6Context, type VectorResultJson, type VectorRunJson } from "./context.js";
import { deprecationMarkers, polishedDocs, type RowCheck, typedErrorBodies, userAgentRow } from "./divergence.js";
import { manifestOf } from "./kits.js";

/** The catalog size the design fixes (9.3); fewer listed vectors count as missing. */
export const CATALOG_VECTORS = 156;
export const VECTOR_TARGETS = ["ts", "python", "python-async", "go"] as const;
export const MINT_MODES = ["never", "when-declared"] as const;

/** A skipped result is allowed only when its reason is a missing toolchain (design 4.9). */
export function toolchainSkip(result: VectorResultJson): boolean {
  return result.status === "skipped" && /toolchain|not installed|not found on (the )?PATH|no (go|uv|python|node)\b/i.test(result.why ?? "");
}

/** Pass count, n and lines per target of a set of results; listed vectors with no result count as missing. */
export function tally(results: readonly VectorResultJson[], listed: readonly string[], floor: number, notes: string[]): { successes: number; n: number; lines: MeasureLine[] } {
  const lines: MeasureLine[] = [];
  for (const target of VECTOR_TARGETS) {
    const own = results.filter((result) => result.target === target);
    if (!own.length) continue;
    const pass = own.filter((result) => result.status === "pass").length;
    const skipped = own.filter(toolchainSkip).length;
    lines.push({ key: target, successes: pass + skipped, n: own.length, detail: `${own.filter((result) => result.status === "fail").length} fail, ${skipped} skipped for a missing toolchain` });
  }
  const seen = new Set(results.map((result) => result.id));
  const missing = listed.filter((id) => !seen.has(id));
  const short = Math.max(0, floor - listed.length);
  if (missing.length) notes.push(`${missing.length} listed vectors gave no result: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", ..." : ""}`);
  if (short) notes.push(`the build lists ${listed.length} vectors, ${short} under the catalog of ${floor} (design 9.3); each missing one counts as not passing`);
  const skips = results.filter(toolchainSkip);
  if (skips.length) notes.push(`skipped for a missing toolchain (allowed, printed): ${[...new Set(skips.map((result) => `${result.target}: ${result.why}`))].slice(0, 3).join("; ")}`);
  const badSkips = results.filter((result) => result.status === "skipped" && !toolchainSkip(result));
  if (badSkips.length) notes.push(`${badSkips.length} skipped for another reason count as not passing: ${badSkips.slice(0, 3).map((result) => `${result.id} ${result.target} (${result.why ?? "no reason"})`).join("; ")}`);
  const successes = results.filter((result) => result.status === "pass" || toolchainSkip(result)).length;
  return { successes, n: results.length + missing.length + short, lines };
}

const KIT_ARGS = ["--subject", "kit", "--target", VECTOR_TARGETS.join(","), "--mint", MINT_MODES.join(",")];

/** G6-01: every (vector, target, mode) triple on the generated kits passes. */
export async function vectorsKit(ctx: Pr6Context): Promise<OrgMeasure> {
  const listed = await ctx.vectorList();
  const run = await ctx.vectors(KIT_ARGS);
  const notes: string[] = [];
  const { successes, n, lines } = tally(run.results, listed.ids, CATALOG_VECTORS, notes);
  return proportion(successes, n, lines, notes);
}

/** G6-02: the runtimes alone (`--subject runtime`) and the pure cases (`--pure`). */
export async function vectorsRuntime(ctx: Pr6Context): Promise<OrgMeasure> {
  const listed = await ctx.vectorList();
  // One runtime run with --pure: `--pure` alone also runs the default kit subject, whose results are not G6-02's.
  const run = await ctx.vectors(["--subject", "runtime", "--pure", "--target", VECTOR_TARGETS.join(","), "--mint", MINT_MODES.join(",")]);
  const isPure = (row: { id: string }): boolean => row.id.startsWith("pure/");
  const runtime = { results: run.results.filter((row) => !isPure(row)) };
  const pure = { results: run.results.filter(isPure) };
  const notes: string[] = [];
  const socket = tally(runtime.results, listed.ids, CATALOG_VECTORS, notes);
  const pureTally = tally(pure.results, [], 0, notes);
  if (!pure.results.length) notes.push("--pure gave no result: counted as one missing case");
  const pureN = pureTally.n || 1;
  return proportion(socket.successes + pureTally.successes, socket.n + pureN, [...socket.lines.map((line) => ({ ...line, key: `runtime ${line.key}` })), ...pureTally.lines.map((line) => ({ ...line, key: `pure ${line.key}` }))], notes);
}

// ------------------------------------------------------------------------------------------------
// G6-03: one seeded mutation per area per language, applied to a copy of runtime/<language>.

/** bench/data/gates/pr6-mutations.json, written after the runtimes exist by an agent that did not write them. */
export interface RuntimeMutation {
  id: string;
  language: "ts" | "python" | "go";
  /** A vector area (design 4.8 VectorArea). */
  area: string;
  /** Path under runtime/<language>. */
  file: string;
  find: string;
  replace: string;
  describe?: string;
}
export interface MutationsFile {
  schema: "bench.pr6-mutations/v1";
  mutations: RuntimeMutation[];
}

export const MUTATION_AREAS = 14;
const LANGUAGE_TARGETS: Record<RuntimeMutation["language"], string> = { ts: "ts", python: "python,python-async", go: "go" };

export function readMutations(root: string): MutationsFile {
  const path = dataPath("gates/pr6-mutations.json", root);
  if (!existsSync(path)) throw new CannotScore(`not measured: ${relative(root, path)} does not exist yet (written after the runtimes exist, design 9.6)`);
  const file = JSON.parse(readFileSync(path, "utf8")) as Partial<MutationsFile>;
  if (file.schema !== "bench.pr6-mutations/v1" || !Array.isArray(file.mutations)) throw new CannotScore(`${relative(root, path)} is not a bench.pr6-mutations/v1 file`);
  return file as MutationsFile;
}

/**
 * A private copy of the package the CLI belongs to (dist/src, runtime, package.json; node_modules
 * linked), so a mutated runtime is what that copy's `lockstep vectors` loads.
 */
function packageCopy(ctx: Pr6Context, name: string): { root: string; cli: string } {
  const pkg = dirname(dirname(dirname(ctx.inputs.lockstepCli)));
  const runtime = join(ctx.inputs.repoRoot, "runtime");
  if (!existsSync(runtime)) throw new CannotScore("not measured: the worktree has no runtime/ folder yet");
  const root = ctx.scratch(name);
  cpSync(join(pkg, "dist", "src"), join(root, "dist", "src"), { recursive: true });
  cpSync(runtime, join(root, "runtime"), { recursive: true, filter: (path) => !/[\\/](node_modules|\.venv|bin|__pycache__)$/.test(path) });
  cpSync(join(ctx.inputs.repoRoot, "package.json"), join(root, "package.json"));
  symlinkSync(join(ctx.inputs.repoRoot, "node_modules"), join(root, "node_modules"), "dir");
  return { root, cli: join(root, relative(pkg, ctx.inputs.lockstepCli)) };
}

export async function vectorsBite(ctx: Pr6Context): Promise<OrgMeasure> {
  const file = readMutations(ctx.inputs.repoRoot);
  // The build must have the command before any copy is made.
  await ctx.vectorList();
  const cells = new Map<string, RuntimeMutation[]>();
  for (const mutation of file.mutations) cells.set(`${mutation.language}/${mutation.area}`, [...(cells.get(`${mutation.language}/${mutation.area}`) ?? []), mutation]);
  const notes: string[] = [];
  const lines: MeasureLine[] = [];
  let bitten = 0;
  for (const [cell, mutations] of [...cells].sort(([a], [b]) => a.localeCompare(b))) {
    let red = 0;
    const details: string[] = [];
    for (const mutation of mutations) {
      const copy = packageCopy(ctx, `mutant-${mutation.id}`);
      try {
        await applyMutation(join(copy.root, "runtime", mutation.language), replaceInFile(mutation.file, mutation.find, mutation.replace, mutation.describe ?? mutation.id));
      } catch (error) {
        if (error instanceof MutationNotApplied) {
          details.push(`${mutation.id}: did not apply (counts as not bitten)`);
          continue;
        }
        throw error;
      }
      const tool = cliToolRunner(copy.cli, { cwd: copy.root });
      const result = await tool.run("vectors", ["run", "--subject", "runtime", "--target", LANGUAGE_TARGETS[mutation.language], "--area", mutation.area, "--mint", MINT_MODES.join(","), "--json", "--cache-dir", join(copy.root, ".vector-cache")], { cwd: copy.root, env: ctx.childEnv(copy.root), timeoutMs: 1_800_000 });
      absentCommand(result, "vectors");
      let run: VectorRunJson | undefined;
      try {
        run = result.json() as VectorRunJson;
      } catch {
        details.push(`${mutation.id}: no JSON (exit ${result.exit}): ${lastLines(result.stderr)}`);
        continue;
      }
      const failed = (run.results ?? []).filter((entry) => entry.status === "fail");
      if (failed.length) red += 1;
      details.push(`${mutation.id}: ${failed.length} vectors red`);
    }
    if (red) bitten += 1;
    lines.push({ key: cell, n: mutations.length, successes: red, detail: details.join("; ") });
  }
  const expected = MUTATION_AREAS * 3;
  if (cells.size < expected) notes.push(`${cells.size} language-area cells have a mutation; the design asks for ${expected}; the missing cells count as not bitten`);
  return proportion(bitten, Math.max(expected, cells.size), lines, notes);
}

// ------------------------------------------------------------------------------------------------
// G6-04: the 14 divergence rows of understand-emitters-sdk.md section 6 as checks (design 9.5).

export const DIVERGENCE_KITS = ["openai", "github", "resend", "harbor", "trap:title-api"] as const;
const SDK_TARGETS = ["ts", "python", "go"] as const;

/** Rows proven by vectors: the ids whose results must all pass on all four targets. */
const VECTOR_ROWS: Array<{ rows: number[]; what: string; ids: RegExp }> = [
  { rows: [1], what: "dual-mode operation result", ids: /^streaming\/json-or-sse-/ },
  { rows: [3], what: "unkeyed POST with a declared key header, both modes", ids: /^idempotency\// },
  { rows: [4], what: "no security scheme declared sends the fallback", ids: /^auth\/no-scheme-declared-sends-fallback$/ },
  { rows: [5], what: "has_more lists", ids: /^pagination\/.*has-more/ },
  { rows: [6], what: "Link header lists", ids: /^pagination\/link-header/ },
  { rows: [10], what: "request-id headers read", ids: /^errors\/request-id/ },
];

/** Rows this scorer cannot compute yet; they stay open (fail closed) with the reason printed. */
const UNCOMPUTED: Record<number, string> = {
  14: "the runKitGates per-language result lines are not computed by this scorer yet",
};

/** Rows 7, 8, 9 and 13: static and compile checks on the kits (bench/gates/pr6/divergence.ts). */
const KIT_ROWS: Array<{ row: number; check: (ctx: Pr6Context) => Promise<RowCheck> }> = [
  { row: 7, check: deprecationMarkers },
  { row: 8, check: typedErrorBodies },
  { row: 9, check: userAgentRow },
  { row: 13, check: polishedDocs },
];

function vectorRow(results: readonly VectorResultJson[], ids: RegExp): { closed: boolean; detail: string } {
  const own = results.filter((result) => ids.test(result.id));
  if (!own.length) return { closed: false, detail: "no vector result matches" };
  const failing = own.filter((result) => result.status !== "pass");
  const targets = new Set(own.map((result) => result.target));
  const missingTargets = VECTOR_TARGETS.filter((target) => !targets.has(target));
  const closed = !failing.length && !missingTargets.length;
  return { closed, detail: `${own.length - failing.length} of ${own.length} pass${missingTargets.length ? `; no result on ${missingTargets.join(", ")}` : ""}${failing.length ? `; not passing: ${failing.slice(0, 3).map((result) => `${result.id} ${result.target} ${result.mint}`).join(", ")}` : ""}` };
}

export async function divergence(ctx: Pr6Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  const notes: string[] = ["the CLI and MCP halves of rows 2 and 4 belong to PR 7 and are not counted here; row 9 counts the TypeScript, Python and Go readings and prints the CLI and MCP ones"];
  const open = new Map<number, string>();
  let vectorResults: VectorResultJson[] | undefined;
  try {
    vectorResults = (await ctx.vectors(KIT_ARGS)).results;
  } catch (error) {
    if (!(error instanceof CannotScore)) throw error;
    notes.push(error.message);
  }
  for (const check of VECTOR_ROWS) {
    const result = vectorResults ? vectorRow(vectorResults, check.ids) : { closed: false, detail: "vectors not measured" };
    for (const row of check.rows) if (!result.closed) open.set(row, `${check.what}: ${result.detail}`);
    lines.push({ key: `row ${check.rows.join(",")}`, n: 1, value: result.closed ? 1 : 0, detail: `${check.what}: ${result.detail}` });
  }
  // Row 2: one credential env name across the three SDKs, on the trap spec and the OpenAI kit.
  {
    const details: string[] = [];
    let closed = true;
    for (const specId of ["trap:title-api", "openai"]) {
      const manifest = await manifestOf(ctx, specId);
      const names = SDK_TARGETS.map((target) => manifest?.env?.[target]?.credential);
      const same = Boolean(manifest) && names.every((name) => name && name === names[0]);
      if (!same) closed = false;
      details.push(`${specId}: ${manifest ? SDK_TARGETS.map((target, index) => `${target} ${names[index] ?? "none"}`).join(", ") : "no surface manifest"}`);
    }
    if (!closed) open.set(2, `credential env name differs: ${details.join("; ")}`);
    lines.push({ key: "row 2", n: 1, value: closed ? 1 : 0, detail: `credential env name: ${details.join("; ")}` });
  }
  // Rows 11 and 12: every operation of the five kits is bound on ts, python and go.
  {
    const details: string[] = [];
    let closed = true;
    for (const specId of DIVERGENCE_KITS) {
      const manifest = await manifestOf(ctx, specId);
      if (!manifest) {
        closed = false;
        details.push(`${specId}: no surface manifest`);
        continue;
      }
      const unbound = manifest.operations.filter((operation) => SDK_TARGETS.some((target) => !operation[target]));
      if (unbound.length) closed = false;
      details.push(`${specId}: ${manifest.operations.length - unbound.length} of ${manifest.operations.length} bound on ts, python and go`);
    }
    for (const row of [11, 12]) if (!closed) open.set(row, `names and pins: ${details.join("; ")}`);
    lines.push({ key: "row 11,12", n: 1, value: closed ? 1 : 0, detail: `bindings (PR 3 bind itself is not run): ${details.join("; ")}` });
  }
  for (const { row, check } of KIT_ROWS) {
    let result: RowCheck;
    try {
      result = await check(ctx);
    } catch (error) {
      if (!(error instanceof CannotScore)) throw error;
      result = { closed: false, detail: `not measured: ${error.message}` };
    }
    if (!result.closed) open.set(row, result.detail);
    lines.push({ key: `row ${row}`, n: 1, value: result.closed ? 1 : 0, detail: result.detail });
  }
  for (const [row, why] of Object.entries(UNCOMPUTED)) {
    open.set(Number(row), why);
    lines.push({ key: `row ${row}`, n: 1, value: 0, detail: `open: ${why}` });
  }
  return count(open.size, lines, notes);
}

// ------------------------------------------------------------------------------------------------
// G6-12: forward compatibility through the decode and compat vectors (the fallback the design names
// until PR 5's `check --evolve` merges).

export async function forwardCompat(ctx: Pr6Context): Promise<OrgMeasure> {
  const run = await ctx.vectors([...KIT_ARGS, "--area", "decode,compat"]);
  const notes = ["measured through the decode and compat vectors on the kit subject (the design's fallback until check --evolve is merged)"];
  const { successes, n, lines } = tally(run.results, [], 0, notes);
  if (!run.results.length) notes.push("no decode or compat vector result");
  return proportion(successes, n || 1, lines, notes);
}

