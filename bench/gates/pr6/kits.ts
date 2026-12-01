// Gate rows that read generated kits (design-pr6.md 9.5): G6-08 lines per operation, G6-15 single
// re-export files, G6-16 runtime identity, G6-17 descriptor parity, G6-18 the emitted tests. Kits
// come from the build under test through bench/core/kits.ts; toolchains run through proc.ts.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import { goEnv, provisionGoDeps } from "../../criteria/go-sdk/support.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count, lastLines, type Pr6Context } from "./context.js";

/** What these rows read of surface-manifest.v2.json. */
export interface SurfaceManifest {
  env?: Partial<Record<string, { credential?: string; baseUrl?: string }>>;
  operations: Array<{ key: string } & Partial<Record<"ts" | "python" | "go", unknown>>>;
}

export async function manifestOf(ctx: Pr6Context, specId: string): Promise<SurfaceManifest | undefined> {
  const kit = await ctx.goodKit(specId);
  const path = join(kit.dir, "surface-manifest.v2.json");
  if (!existsSync(path)) return undefined;
  const manifest = JSON.parse(readFileSync(path, "utf8")) as { env?: SurfaceManifest["env"]; operations?: SurfaceManifest["operations"] | Record<string, SurfaceManifest["operations"][number]> };
  const operations = Array.isArray(manifest.operations) ? manifest.operations : Object.values(manifest.operations ?? {});
  return { ...(manifest.env ? { env: manifest.env } : {}), operations };
}

async function operationCount(ctx: Pr6Context, specId: string): Promise<number> {
  const manifest = await manifestOf(ctx, specId);
  if (!manifest || !manifest.operations.length) throw new CannotScore(`the ${specId} kit has no surface manifest with operations`);
  return manifest.operations.length;
}

/** The Python import package of a kit: the one folder with __init__.py under src/ or the kit root. */
export function pythonPackageDir(kitDir: string): string | undefined {
  for (const base of [join(kitDir, "src"), kitDir]) {
    if (!existsSync(base)) continue;
    const names = readdirSync(base)
      .filter((name) => !/^(tests?|go|node_modules|dist|sdk|bin|ci|skills|reference|\.)/.test(name))
      .sort();
    for (const name of names) {
      const dir = join(base, name);
      if (statSync(dir).isDirectory() && existsSync(join(dir, "__init__.py"))) return dir;
    }
  }
  return undefined;
}

const lineCount = (path: string): number => {
  const text = readFileSync(path, "utf8");
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
};

/** Go files that are not resource files: the client, options, errors, models, runtime and tests. */
const GO_NOT_RESOURCE = /^(client|option|options|errors|doc|models?(_[\w]+)?|types|pagination|runtime[\w]*|hooks|stream[\w]*|webhooks?)\.go$|_test\.go$/;

/** The resource files of a kit per language (design 1.3, and today's layout). */
export function resourceFiles(kitDir: string): Record<"ts" | "python" | "go", string[]> {
  const ts = existsSync(join(kitDir, "sdk", "resources")) ? listFiles(join(kitDir, "sdk", "resources")).filter((path) => path.endsWith(".ts")).map((path) => join(kitDir, "sdk", "resources", path)) : [];
  const pkg = pythonPackageDir(kitDir);
  const python: string[] = [];
  if (pkg) {
    if (existsSync(join(pkg, "resources"))) python.push(...listFiles(join(pkg, "resources")).filter((path) => path.endsWith(".py")).map((path) => join(pkg, "resources", path)));
    // The legacy layout keeps every method body in _raw.py, which the resource files call.
    if (existsSync(join(pkg, "_raw.py"))) python.push(join(pkg, "_raw.py"));
  }
  const goDir = join(kitDir, "go");
  const go = existsSync(goDir) ? readdirSync(goDir).filter((name) => name.endsWith(".go") && !GO_NOT_RESOURCE.test(name)).map((name) => join(goDir, name)) : [];
  return { ts, python, go };
}

/** G6-08: resource lines divided by operations on the GitHub kit, one row per language. */
export function linesPerOperation(language: "ts" | "python" | "go") {
  return async (ctx: Pr6Context): Promise<OrgMeasure> => {
    const measured = await ctx.once("lines-per-op:github", async () => {
      const kit = await ctx.goodKit("github");
      const operations = await operationCount(ctx, "github");
      const files = resourceFiles(kit.dir);
      const per = Object.fromEntries((["ts", "python", "go"] as const).map((target) => [target, { files: files[target].length, lines: files[target].reduce((sum, path) => sum + lineCount(path), 0) }]));
      return { operations, per, dir: kit.dir };
    });
    const own = measured.per[language]!;
    const lines: MeasureLine[] = (["ts", "python", "go"] as const).map((target) => ({ key: target, n: measured.operations, value: measured.per[target]!.lines / measured.operations, detail: `${measured.per[target]!.lines} lines in ${measured.per[target]!.files} resource files` }));
    const notes = own.files ? [] : [`the GitHub kit has no ${language} resource files: not met`];
    return count(own.files ? Number((own.lines / measured.operations).toFixed(2)) : Number.NaN, lines, notes);
  };
}

// ------------------------------------------------------------------------------------------------
// G6-15: sdk.ts and sdk.py are re-export files of the package in every gate kit.

export const GATE_KITS = ["harbor", "resend", "openai", "github", "trap:title-api"] as const;

const codeLines = (text: string, comment: RegExp): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !comment.test(line));

export function isTsReexport(text: string): boolean {
  const lines = codeLines(text, /^(\/\/|\/\*|\*)/);
  // The kit imports with .ts specifiers (the module tree runs under Node type stripping); .js is the compiled spelling.
  return lines.length > 0 && lines.every((line) => /^export \* from "\.\/sdk\/index\.(?:js|ts)";?$/.test(line) || /^export \{[^}]*\} from "\.\/sdk\/index\.(?:js|ts)";?$/.test(line));
}
// The kit folder is not an installed package, so sdk.py first puts the kit's own src/ on sys.path and then
// re-exports the package. These bootstrap lines, matched exactly, define nothing of the SDK.
const PY_BOOTSTRAP = [
  /^"""[^"]*"""$/,
  /^import os as _os$/,
  /^import sys as _sys$/,
  /^_SRC = _os\.path\.join\(_os\.path\.dirname\(_os\.path\.abspath\(__file__\)\), "src"\)$/,
  /^if _SRC not in _sys\.path:$/,
  /^_sys\.path\.insert\(0, _SRC\)$/,
];
export function isPyReexport(text: string): boolean {
  const lines = codeLines(text, /^#/).map((line) => line.replace(/\s+#\s*noqa:\s*[\w,]+$/, ""));
  const reexport = (line: string): boolean => /^from [\w.]+ import \*$/.test(line) || /^from [\w.]+ import \(?[\w, ]+\)?$/.test(line) || /^__all__\s*=/.test(line);
  return lines.some((line) => /^from (?!__future__ )[\w.]+ import \*$/.test(line))
    && lines.every((line) => reexport(line) || PY_BOOTSTRAP.some((pattern) => pattern.test(line)));
}

export async function singleFiles(ctx: Pr6Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  let good = 0;
  for (const specId of GATE_KITS) {
    const kit = await ctx.goodKit(specId);
    const ts = existsSync(join(kit.dir, "sdk.ts")) ? readFileSync(join(kit.dir, "sdk.ts"), "utf8") : undefined;
    const py = existsSync(join(kit.dir, "sdk.py")) ? readFileSync(join(kit.dir, "sdk.py"), "utf8") : undefined;
    const ok = ts !== undefined && py !== undefined && isTsReexport(ts) && isPyReexport(py);
    if (ok) good += 1;
    const describe = (text: string | undefined, reexport: boolean): string => (text === undefined ? "absent" : reexport ? "re-export" : `full file, ${text.split("\n").length} lines`);
    lines.push({ key: specId, n: 1, value: ok ? 1 : 0, detail: `sdk.ts ${describe(ts, ts !== undefined && isTsReexport(ts))}; sdk.py ${describe(py, py !== undefined && isPyReexport(py))}` });
  }
  return count(good, lines, []);
}

// ------------------------------------------------------------------------------------------------
// G6-16: the vendored runtime trees of the Harbor and OpenAI kits are byte-identical, constants excluded.

const RUNTIME_TREES: Record<"ts" | "python" | "go", { dir: (kit: string) => string | undefined; constants: RegExp }> = {
  ts: { dir: (kit) => join(kit, "sdk", "core"), constants: /^constants\.ts$/ },
  python: { dir: (kit) => {
    const pkg = pythonPackageDir(kit);
    return pkg ? join(pkg, "_runtime") : undefined;
  }, constants: /^_constants\.py$/ },
  go: { dir: (kit) => join(kit, "go", "internal", "runtime"), constants: /^constants\.go$/ },
};

/** Lines added plus lines removed between two trees (git diff --no-index --numstat), constants excluded. */
async function treeDiff(left: string, right: string, constants: RegExp, scratch: string): Promise<{ lines: number; files: number }> {
  const leftFiles = listFiles(left).filter((path) => !constants.test(path) && !path.includes("__pycache__"));
  const rightFiles = listFiles(right).filter((path) => !constants.test(path) && !path.includes("__pycache__"));
  let lines = 0;
  let files = 0;
  for (const path of [...new Set([...leftFiles, ...rightFiles])].sort()) {
    const a = leftFiles.includes(path) ? join(left, path) : "/dev/null";
    const b = rightFiles.includes(path) ? join(right, path) : "/dev/null";
    const diff = await runProcess("git", ["diff", "--no-index", "--numstat", "--", a, b], { cwd: scratch, timeoutMs: 60_000 });
    const changed = diff.stdout
      .split("\n")
      .filter(Boolean)
      .reduce((sum, line) => {
        const [added, removed] = line.split("\t");
        return sum + (Number(added) || 0) + (Number(removed) || 0);
      }, 0);
    if (changed) files += 1;
    lines += changed;
  }
  return { lines, files };
}

export async function runtimeIdentity(ctx: Pr6Context): Promise<OrgMeasure> {
  const harbor = await ctx.goodKit("harbor");
  const openai = await ctx.goodKit("openai");
  const scratch = ctx.scratch("runtime-identity");
  const lines: MeasureLine[] = [];
  const notes: string[] = [];
  let total = 0;
  for (const target of ["ts", "python", "go"] as const) {
    const tree = RUNTIME_TREES[target];
    const left = tree.dir(harbor.dir);
    const right = tree.dir(openai.dir);
    if (!left || !right || !existsSync(left) || !existsSync(right)) {
      total = Number.NaN;
      lines.push({ key: target, n: 0, detail: `no vendored runtime tree (${left && existsSync(left) ? "" : "harbor "}${right && existsSync(right) ? "" : "openai"} missing)`.replace("( ", "(") });
      continue;
    }
    const diff = await treeDiff(left, right, tree.constants, scratch);
    total += diff.lines;
    lines.push({ key: target, n: diff.files, value: diff.lines, detail: `${diff.lines} differing lines in ${diff.files} files (${relative(harbor.dir, left)})` });
  }
  if (Number.isNaN(total)) notes.push("a language with no vendored runtime tree cannot be identical: not met");
  return count(total, lines, notes);
}

// ------------------------------------------------------------------------------------------------
// G6-17: the descriptors each language rendered in the five gate kits, read back by `lockstep vectors
// descriptors <spec> --kit <dir> --json`, compared here with the descriptorJson the same command prints.
// The comparison is this scorer's own (key-sorted JSON per operation), not the command's problem list.

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
interface DescriptorDump {
  targets?: Partial<Record<"ts" | "python" | "go", { rendered?: Record<string, Json>; expected?: Record<string, Json>; errors?: string[] }>>;
}

const sortedJson = (value: Json | undefined): string => {
  const sort = (item: Json): Json => (Array.isArray(item) ? item.map(sort) : item && typeof item === "object" ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, sort(item[key]!)])) : item);
  return value === undefined ? "absent" : JSON.stringify(sort(value));
};

export async function descriptorParity(ctx: Pr6Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  const notes: string[] = [];
  let differing = 0;
  for (const specId of GATE_KITS) {
    const kit = await ctx.goodKit(specId);
    const cwd = ctx.scratch(`descriptors-${specId}`);
    const result = await runProcess(process.execPath, [ctx.inputs.lockstepCli, "vectors", "descriptors", kit.specFile, "--kit", kit.dir, "--json"], { cwd, env: ctx.childEnv(cwd), timeoutMs: 300_000 });
    let dump: DescriptorDump;
    try {
      dump = JSON.parse(result.stdout) as DescriptorDump;
    } catch {
      throw new CannotScore(`not measured: lockstep vectors descriptors printed no JSON on ${specId} (exit ${result.exit}): ${lastLines(result.stderr || result.stdout)}`);
    }
    const keys = new Set<string>();
    const per: Record<string, number> = {};
    for (const target of ["ts", "python", "go"] as const) {
      const row = dump.targets?.[target];
      if (!row?.expected) throw new CannotScore(`not measured: no ${target} descriptors in the dump of ${specId}`);
      const rendered = row.rendered ?? {};
      const own = [...new Set([...Object.keys(row.expected), ...Object.keys(rendered)])].filter((key) => sortedJson(rendered[key]) !== sortedJson(row.expected![key]));
      per[target] = own.length;
      for (const key of own) keys.add(key);
      for (const key of own.slice(0, 5)) notes.push(`${specId} ${target} ${key}: rendered ${sortedJson(rendered[key]).slice(0, 160)}; expected ${sortedJson(row.expected[key]).slice(0, 160)}`);
      for (const error of (row.errors ?? []).slice(0, 3)) notes.push(`${specId} ${target}: ${error}`);
    }
    const operations = new Set((["ts", "python", "go"] as const).flatMap((target) => Object.keys(dump.targets![target]!.expected!))).size;
    differing += keys.size;
    lines.push({ key: specId, n: operations, value: keys.size, detail: `${keys.size} of ${operations} operations differ (ts ${per.ts}, python ${per.python}, go ${per.go})` });
  }
  return count(differing, lines, notes);
}

// ------------------------------------------------------------------------------------------------
// G6-18: the emitted tests run in each kit's own runner on Harbor and Resend.

interface TestRun {
  tests: number;
  failed: number;
  why?: string;
}

/** node --test over tests/ts (TAP summary lines "# tests N" and "# fail N"). */
async function runTsTests(kitDir: string, env: Record<string, string>): Promise<TestRun> {
  const dir = join(kitDir, "tests", "ts");
  if (!existsSync(dir)) return { tests: 0, failed: 0, why: "no tests/ts" };
  // The emitted tests are TypeScript under tests/ts/**: the pack's own command (a directory argument is not a test file).
  const result = await runProcess(process.execPath, ["--experimental-strip-types", "--test", "--test-reporter=tap", "tests/ts/**/*.test.ts"], { cwd: kitDir, env, timeoutMs: 600_000 });
  const tests = Number(/^# tests (\d+)/m.exec(result.stdout)?.[1] ?? 0);
  const failed = Number(/^# fail (\d+)/m.exec(result.stdout)?.[1] ?? (result.exit === 0 ? 0 : 1));
  return { tests, failed, ...(tests ? {} : { why: `node --test ran no test (exit ${result.exit}): ${lastLines(result.stderr || result.stdout)}` }) };
}

/** pytest over tests/python with the kit's declared runtime requirements (uv). */
async function runPyTests(kitDir: string, env: Record<string, string>): Promise<TestRun> {
  const dir = join(kitDir, "tests", "python");
  if (!existsSync(dir)) return { tests: 0, failed: 0, why: "no tests/python" };
  const toml = existsSync(join(kitDir, "pyproject.toml")) ? readFileSync(join(kitDir, "pyproject.toml"), "utf8") : "";
  const declared = /^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(toml)?.[1] ?? "";
  const requirements = [...declared.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
  const pkg = pythonPackageDir(kitDir);
  const pythonPath = pkg ? join(pkg, "..") : kitDir;
  const args = ["run", "--no-project", "--python", "3.12", ...[...requirements, "pytest"].flatMap((requirement) => ["--with", requirement]), "python", "-m", "pytest", dir, "-q", "-p", "no:cacheprovider"];
  const result = await runProcess("uv", args, { cwd: kitDir, env: { ...env, PYTHONPATH: pythonPath, PYTHONDONTWRITEBYTECODE: "1" }, timeoutMs: 600_000 });
  if (result.exit === null && /ENOENT/.test(result.stderr)) return { tests: 0, failed: 0, why: "uv is not installed" };
  const summary = /=+ (.*) in [\d.]+s/.exec(result.stdout)?.[1] ?? /^(\d+ (passed|failed).*)$/m.exec(result.stdout)?.[1] ?? "";
  const passed = Number(/(\d+) passed/.exec(summary)?.[1] ?? 0);
  const failed = Number(/(\d+) failed/.exec(summary)?.[1] ?? 0) + Number(/(\d+) error/.exec(summary)?.[1] ?? 0);
  return { tests: passed + failed, failed, ...(passed + failed ? {} : { why: `pytest ran no test (exit ${result.exit}): ${lastLines(result.stdout || result.stderr)}` }) };
}

/** go test -json ./... in go/ (counts the pass and fail events of named tests). */
async function runGoTests(kitDir: string, cacheDir: string, env: Record<string, string>): Promise<TestRun> {
  const dir = join(kitDir, "go");
  if (!existsSync(dir)) return { tests: 0, failed: 0, why: "no go/" };
  const provision = await provisionGoDeps(cacheDir, dir);
  if (provision.error) return { tests: 0, failed: 0, why: `go dependencies: ${provision.error}` };
  const result = await runProcess("go", ["test", "-json", "-count=1", "./..."], { cwd: dir, env: { ...goEnv(cacheDir), ...env }, timeoutMs: 900_000 });
  let tests = 0;
  let failed = 0;
  for (const line of result.stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    const event = JSON.parse(line) as { Action?: string; Test?: string };
    if (!event.Test || event.Test.includes("/")) continue;
    if (event.Action === "pass" || event.Action === "skip") tests += 1;
    if (event.Action === "fail") {
      tests += 1;
      failed += 1;
    }
  }
  if (!tests && result.exit !== 0) failed += 1;
  return { tests, failed, ...(tests ? {} : { why: `go test ran no test (exit ${result.exit}): ${lastLines(result.stderr || result.stdout)}` }) };
}

const TEST_KITS = ["harbor", "resend"] as const;

async function kitTests(ctx: Pr6Context): Promise<Array<{ specId: string; operations: number; runs: Record<"ts" | "python" | "go", TestRun> }>> {
  return ctx.once("kit-tests", async () => {
    const out = [];
    for (const specId of TEST_KITS) {
      const kit = await ctx.goodKit(specId);
      const operations = await operationCount(ctx, specId);
      const scratch = ctx.scratch(`tests-${specId}`);
      const env = ctx.childEnv(scratch);
      ctx.log(`emitted tests of ${specId}`);
      const [ts, python, go] = await Promise.all([runTsTests(kit.dir, env), runPyTests(kit.dir, env), runGoTests(kit.dir, ctx.inputs.cacheDir, env)]);
      out.push({ specId, operations, runs: { ts, python, go } });
    }
    return out;
  });
}

/** G6-18 first half: the fewest tests per operation over the languages and kits. */
export async function kitTestsPerOperation(ctx: Pr6Context): Promise<OrgMeasure> {
  const runs = await kitTests(ctx);
  const lines: MeasureLine[] = [];
  let lowest = Number.POSITIVE_INFINITY;
  for (const run of runs) {
    for (const language of ["ts", "python", "go"] as const) {
      const test = run.runs[language];
      const per = test.tests / run.operations;
      lowest = Math.min(lowest, per);
      lines.push({ key: `${run.specId} ${language}`, n: run.operations, value: Number(per.toFixed(2)), detail: `${test.tests} tests over ${run.operations} operations${test.why ? `; ${test.why}` : ""}` });
    }
  }
  return count(Number(lowest.toFixed(2)), lines, []);
}

/** G6-18 second half: failures; a language that ran no test cannot be judged. */
export async function kitTestFailures(ctx: Pr6Context): Promise<OrgMeasure> {
  const runs = await kitTests(ctx);
  const empty = runs.flatMap((run) => (["ts", "python", "go"] as const).filter((language) => !run.runs[language].tests).map((language) => `${run.specId} ${language} (${run.runs[language].why ?? "no test"})`));
  if (empty.length) throw new CannotScore(`not measured: no emitted test ran for ${empty.join(", ")}`);
  const lines = runs.flatMap((run) => (["ts", "python", "go"] as const).map((language) => ({ key: `${run.specId} ${language}`, n: run.runs[language].tests, value: run.runs[language].failed })));
  return count(lines.reduce((sum, line) => sum + line.value, 0), lines, []);
}
