// check-engine rows on the case file and on what a finding hands a developer: CE-17 the case file
// round-trips and the finding's own replay command reproduces it; CE-18 the exported vitest and
// pytest fail before the fix and pass after. Both plant one lie without naming emitter text: the
// kit is generated from a spec whose line item path is renamed, then judged against the true spec
// (mutants.ts plantedProject). The fix is the kit generated again from the true spec.
// The rows read the build only through `check`, `replay` and the lockstep.check/v3 JSON.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { listFiles, repoRoot } from "../../core/paths.js";
import { runProcess, type ProcResult } from "../../core/proc.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { checkDoc } from "./local.js";
import { fixProject, plantedProject, type Planted } from "./mutants.js";
import { absent, canned, cannedTree, crashed, exitLine, firstLine, harborSpec, printed, runOnce, SYSTEM } from "./support.js";

/** The planted lie both rows use: every surface of the kit calls /line-items where the true spec says /items. */
export const PLANTED_OPERATION = "GET /v1/orders/{id}/items";
/** The path the edit renames. It holds two operations (GET and POST); a finding on either is the planted one. */
export const PLANTED_PATH = "/v1/orders/{id}/items";
const PLANTED_EDITS = [{ find: "  /v1/orders/{id}/items:\n", replace: "  /v1/orders/{id}/line-items:\n" }];
export const CASES_FILE = "lockstep.cases.json";

interface FindingLike {
  operationKey?: string;
  fingerprint?: string;
  repro?: { command?: string };
}

/** The findings of check --json on the planted path that print a replay command. */
export function replayableFindings(result: ToolResult): FindingLike[] {
  const findings = (checkDoc(result)?.findings ?? []) as FindingLike[];
  return findings.filter((finding) => finding && typeof finding === "object" && typeof finding.operationKey === "string" && finding.operationKey.endsWith(` ${PLANTED_PATH}`) && /^lockstep\s+replay\s/.test(finding.repro?.command ?? ""));
}

/** Split a printed command the way a shell would for plain words and quotes. No expansion of any kind. */
export function shellWords(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let open = false;
  let quote: '"' | "'" | undefined;
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at]!;
    if (quote) {
      if (char === quote) quote = undefined;
      else if (char === "\\" && quote === '"' && at + 1 < command.length && /["\\$`]/.test(command[at + 1]!)) word += command[++at];
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      open = true;
    } else if (char === "\\" && at + 1 < command.length) {
      word += command[++at];
      open = true;
    } else if (/\s/.test(char)) {
      if (open || word) words.push(word);
      word = "";
      open = false;
    } else word += char;
  }
  if (open || word) words.push(word);
  return words;
}

async function planted(ctx: RunContext, name: string, edits: typeof PLANTED_EDITS): Promise<Planted> {
  const dir = join(ctx.scratch, name);
  if (ctx.subject.kind === "fixture") {
    mkdirSync(dir, { recursive: true });
    return { ok: true, dir, specName: "openapi.yaml", generate: { exit: 0, stdout: "", stderr: "", ms: 0, timedOut: false, json: () => undefined } };
  }
  return plantedProject(ctx, dir, harborSpec(ctx), edits);
}

function casesFileIn(dir: string): string | undefined {
  return [join(dir, CASES_FILE), join(dir, "kit", CASES_FILE)].find((path) => existsSync(path));
}

export const ce17 = defineCriterion({
  id: "check-engine/CE-17",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  timeoutMs: 600_000,
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];

    // Half 1: the case file is written, is a lockstep.cases/v1 file, and reads back byte for byte.
    const control = await planted(ctx, "control", []);
    if (!control.ok) return ctx.unknown(`no true kit to derive cases from: ${control.reason}`, evidence);
    const written = await runOnce(ctx, "check", ["--write-cases", "--json"], { cwd: control.dir, timeoutMs: 300_000 });
    evidence.push(exitLine("check --write-cases (true kit)", written));
    if (absent(written)) return ctx.fail("check has no --write-cases (capability absent): no case file exists to replay", evidence);
    if (crashed(written)) return ctx.unknown(`check --write-cases did not end with a verdict (exit ${written.exit})`, evidence);
    const file = ctx.subject.kind === "fixture" ? undefined : casesFileIn(control.dir);
    if (ctx.subject.kind !== "fixture") {
      if (!file) problems.push(`check --write-cases wrote no ${CASES_FILE} in the project`);
      else {
        const first = readFileSync(file);
        const doc = (() => {
          try {
            return JSON.parse(first.toString("utf8")) as { schema?: string; cases?: Array<{ id?: string; operationKey?: string }> };
          } catch {
            return undefined;
          }
        })();
        const cases = doc?.cases ?? [];
        evidence.push({ kind: "file", summary: `${relative(control.dir, file)}: schema ${doc?.schema ?? "none"}, ${cases.length} cases, ${first.length} bytes` });
        if (doc?.schema !== "lockstep.cases/v1") problems.push(`${CASES_FILE} is not a lockstep.cases/v1 file`);
        if (cases.length === 0 || cases.some((entry) => !entry.id || !entry.operationKey)) problems.push(`${CASES_FILE} holds ${cases.length} cases, ${cases.filter((entry) => !entry.id || !entry.operationKey).length} without an id or an operation key`);
        const again = await runOnce(ctx, "check", ["--cases", file, "--write-cases", "--json"], { cwd: control.dir, timeoutMs: 300_000 });
        evidence.push(exitLine("check --cases <file> --write-cases", again));
        if (absent(again)) problems.push("check has no --cases (the written file cannot be read back)");
        else if (!casesFileIn(control.dir) || !readFileSync(casesFileIn(control.dir)!).equals(first)) problems.push(`${CASES_FILE} is not the same bytes after check read it and wrote it again`);
      }
    }

    // Half 2: a planted finding prints a replay command; that command reproduces it, and stops reproducing after the fix.
    const lying = await planted(ctx, "planted", PLANTED_EDITS);
    if (!lying.ok) return ctx.unknown(`the lie could not be planted: ${lying.reason}`, evidence);
    const found = await runOnce(ctx, "check", ["--json"], { cwd: lying.dir, timeoutMs: 300_000 });
    evidence.push(exitLine("check on the kit that calls /line-items", found));
    const findings = replayableFindings(found);
    if (found.exit !== 1 || findings.length === 0) {
      problems.push(found.exit !== 1 ? `check exits ${found.exit} on a kit that calls a path the spec does not have, so there is no finding to replay` : `no finding on ${PLANTED_PATH} carries a repro.command that starts with "lockstep replay"`);
      return ctx.fail(problems.join("; "), evidence);
    }
    const words = shellWords(findings[0]!.repro!.command!).slice(2);
    const replay = (): Promise<ToolResult> => runOnce(ctx, "replay", words, { cwd: lying.dir, fresh: true, timeoutMs: 300_000 });
    const before = await replay();
    evidence.push(exitLine(`${findings[0]!.repro!.command} (planted kit)`, before));
    if (absent(before)) problems.push("the finding prints a replay command the build does not have");
    else if (before.exit !== 1 || !printed(before).includes(PLANTED_PATH)) problems.push(`the finding's replay command exits ${before.exit}${before.exit === 1 ? ` without naming ${PLANTED_PATH}` : ""} on the planted kit (expected exit 1)`);
    if (ctx.subject.kind !== "fixture") {
      const fixed = await fixProject(ctx, lying as Extract<Planted, { ok: true }>);
      if (fixed.exit !== 0) return ctx.unknown(`generate on the true spec exits ${fixed.exit}: ${firstLine(fixed.stderr)}`, evidence);
      const after = await replay();
      evidence.push(exitLine("the same command after the kit is generated from the true spec", after));
      if (after.exit !== 0) problems.push(`the replay command exits ${after.exit} on the fixed kit (expected exit 0)`);
    }
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass(`${CASES_FILE} reads back byte for byte, and the planted finding's own replay command exits 1 on the lying kit and 0 on the fixed one`, evidence);
  },
  redFixtures: [
    {
      id: "no-case-file",
      describe: "check refuses --write-cases as an unknown flag",
      build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(2, "", "unknown flag --write-cases\n") }),
    },
    {
      id: "replay-does-not-reproduce",
      describe: "the finding prints a replay command and that command exits 0 on the same lying kit",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/check.json": canned(1, JSON.stringify({ schema: "lockstep.check/v3", ok: false, findings: [{ operationKey: PLANTED_OPERATION, fingerprint: "lsf_0000000000000001", repro: { command: `lockstep replay "${PLANTED_OPERATION}#example" --subject ts` } }] })),
          "tool/replay.json": canned(0, "no finding\n"),
        }),
    },
  ],
});

// ------------------------------------------------------------------------------------------------
// CE-18: exported tests.
// ------------------------------------------------------------------------------------------------

type ExportKind = "vitest" | "pytest";
export interface ExportedTest {
  kind: ExportKind;
  path: string;
  runWith?: string;
}

/** Every { kind: "vitest" | "pytest", path } object anywhere in the check JSON (design-pr5.md 3.9 ExportedTest). */
export function exportsInJson(value: unknown, out: ExportedTest[] = []): ExportedTest[] {
  if (Array.isArray(value)) for (const entry of value) exportsInJson(entry, out);
  else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ((record.kind === "vitest" || record.kind === "pytest") && typeof record.path === "string") out.push({ kind: record.kind, path: record.path, ...(typeof record.runWith === "string" ? { runWith: record.runWith } : {}) });
    for (const entry of Object.values(record)) exportsInJson(entry, out);
  }
  return out;
}

/** Test files a run directory holds, by their names: *.test.ts, *.test.mts, *.test.mjs (vitest); test_*.py, *_test.py (pytest). */
export function exportsInDir(dir: string): ExportedTest[] {
  if (!existsSync(dir)) return [];
  const out: ExportedTest[] = [];
  for (const file of listFiles(dir)) {
    const name = file.split("/").at(-1)!;
    if (/\.test\.(ts|mts|mjs|js)$/.test(name)) out.push({ kind: "vitest", path: join(dir, file) });
    else if (/^test_.*\.py$|_test\.py$/.test(name)) out.push({ kind: "pytest", path: join(dir, file) });
  }
  return out;
}

async function runExport(test: ExportedTest, cwd: string): Promise<ProcResult> {
  if (test.runWith) return runProcess("/bin/sh", ["-c", test.runWith], { cwd, timeoutMs: 240_000 });
  if (test.kind === "vitest") return runProcess(join(repoRoot(), "node_modules", ".bin", "vitest"), ["run", test.path, "--root", cwd], { cwd, timeoutMs: 240_000 });
  return runProcess("uv", ["run", "--with", "pytest", "pytest", "-q", test.path], { cwd, timeoutMs: 240_000 });
}

/** The runner itself is missing, as opposed to a test that ran and failed. */
const cannotRun = (result: ProcResult): boolean => result.timedOut || result.exit === null || result.exit === 127 || /command not found|No such file or directory|ENOENT/.test(result.stderr.split("\n").slice(0, 3).join("\n"));

export const ce18 = defineCriterion({
  id: "check-engine/CE-18",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  timeoutMs: 900_000,
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const lying = await planted(ctx, "planted", PLANTED_EDITS);
    if (!lying.ok) return ctx.unknown(`the lie could not be planted: ${lying.reason}`, evidence);
    const runDir = join(lying.dir, "run");
    const found = await runOnce(ctx, "check", ["--record", runDir, "--json"], { cwd: lying.dir, timeoutMs: 300_000 });
    evidence.push(exitLine("check --record on the kit that calls /line-items", found));
    if (absent(found)) return ctx.fail("check has no --record (capability absent): no run directory, so no exported test", evidence);
    if (found.exit !== 1) return ctx.fail(`check exits ${found.exit} on a kit that calls a path the spec does not have, so there is no finding to export`, evidence);
    const listed = exportsInJson(checkDoc(found)).map((test) => ({ ...test, path: isAbsolute(test.path) ? test.path : [resolve(lying.dir, test.path), resolve(runDir, test.path)].find((path) => existsSync(path)) ?? resolve(lying.dir, test.path) }));
    const tests = new Map<ExportKind, ExportedTest>();
    for (const test of [...listed, ...exportsInDir(runDir)]) if (!tests.has(test.kind) && (ctx.subject.kind === "fixture" || existsSync(test.path))) tests.set(test.kind, test);
    const missing = (["vitest", "pytest"] as const).filter((kind) => !tests.has(kind));
    if (missing.length) return ctx.fail(`check exported no ${missing.join(" and no ")} test for the planted finding (none listed in the JSON with an existing path, none under the run directory)`, evidence);
    if (ctx.subject.kind === "fixture") return ctx.unknown("a canned fixture has no kit to run an exported test against", evidence);
    const problems: string[] = [];
    const notRun: string[] = [];
    const before = new Map<ExportKind, ProcResult>();
    for (const [kind, test] of tests) {
      const result = await runExport(test, lying.dir);
      before.set(kind, result);
      evidence.push({ kind: "exit", summary: `${kind} ${relative(lying.dir, test.path)} on the planted kit: exit ${result.exit}${result.timedOut ? " (timed out)" : ""}` });
      if (cannotRun(result)) notRun.push(`${kind}: ${firstLine(result.stderr) || "did not start"}`);
      else if (result.exit === 0) problems.push(`the exported ${kind} test passes on the planted kit`);
    }
    const fixed = await fixProject(ctx, lying);
    if (fixed.exit !== 0) return ctx.unknown(`generate on the true spec exits ${fixed.exit}: ${firstLine(fixed.stderr)}`, evidence);
    for (const [kind, test] of tests) {
      if (!existsSync(test.path)) {
        problems.push(`the exported ${kind} test is gone after the kit was generated again (it must live outside what generate rewrites)`);
        continue;
      }
      const result = await runExport(test, lying.dir);
      evidence.push({ kind: "exit", summary: `${kind} on the fixed kit: exit ${result.exit}${result.timedOut ? " (timed out)" : ""}` });
      if (cannotRun(result)) notRun.push(`${kind} after the fix: ${firstLine(result.stderr) || "did not start"}`);
      else if (result.exit !== 0) problems.push(`the exported ${kind} test still fails on the fixed kit (exit ${result.exit}): ${firstLine(result.stdout) || firstLine(result.stderr)}`);
    }
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    if (notRun.length) return ctx.unknown(`an exported test could not be run: ${notRun.join("; ")}`, evidence);
    return ctx.pass("the exported vitest and pytest fail on the planted kit and pass on the fixed one", evidence);
  },
  redFixtures: [
    {
      id: "finding-without-an-export",
      describe: "check --record reports the planted finding and exports no test",
      build: (fx) => cannedTree(fx, "tree", { "tool/check.json": canned(1, JSON.stringify({ schema: "lockstep.check/v3", ok: false, findings: [{ operationKey: PLANTED_OPERATION, fingerprint: "lsf_0000000000000001" }] })) }),
    },
  ],
});
