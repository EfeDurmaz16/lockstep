// Run a journey: a fresh work dir, the journey's pinned spec copied to work/base.yaml, every step in
// order through the Lockstep CLI under test (a child process, given by path), with an allowlisted
// env and a private TMPDIR. Red at the first step that does not hold; unknown when a step needs a
// prerequisite outside Lockstep that this machine lacks, or the journey itself cannot be set up.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FACTS } from "../facts/index.js";
import { createRunContext } from "../core/context.js";
import { runFact } from "../core/fact.js";
import { ensureSpec } from "../core/kits.js";
import { treeHash } from "../core/paths.js";
import { runProcess, tail } from "../core/proc.js";
import { PYTHON_BUILD_VERSION, pythonReleaseToolchain } from "../core/toolchain.js";
import { kitSubject } from "../core/subject.js";
import type { BenchEnv } from "../core/types.js";
import type { Journey, JourneyResult, JourneyStep, JourneyStepResult } from "./types.js";

export interface JourneyOptions {
  /** The CLI under test (default env.lockstepCli). */
  lockstepCli?: string;
  /** Keep the work dir (for a reader); default deleted. */
  keep?: boolean;
  /** Per-step time limit. */
  stepTimeoutMs?: number;
  log?: (line: string) => void;
}

function describe(step: JourneyStep): string {
  if ("run" in step) return `lockstep ${step.run.join(" ")}${step.cwd === "kit" ? " (in kit)" : ""}`;
  if ("editSpec" in step) return `edit ${step.editSpec.file ?? "kit/openapi.yaml"}`;
  if ("copy" in step) return `copy ${step.copy.from} to ${step.copy.to}`;
  if ("followPrintedFix" in step) return "run the printed fix";
  if ("expectNoDiff" in step) return `${step.expectNoDiff} unchanged`;
  return `fact ${step.fact}`;
}

/** The `lockstep ...` command a CLI printed as its fix ("fix:" block, or "Next: run lockstep ..."). */
export function printedFix(output: string): string[] | undefined {
  const lines = output.split("\n");
  const at = lines.findIndex((line) => /^\s*fix:\s*$/i.test(line));
  const candidate = at >= 0 ? lines.slice(at + 1).find((line) => line.trim().length > 0)?.trim() : undefined;
  const inline = candidate ?? /(?:fix|next):\s*(?:run\s+)?`?(lockstep [^`\n]+?)`?\s*(?:\.|$)/im.exec(output)?.[1];
  if (!inline?.startsWith("lockstep ")) return undefined;
  return inline.slice("lockstep ".length).trim().split(/\s+/).filter(Boolean);
}

/** PATH for a step that needs the pinned python build: unchanged when python3 has it, else bench's own venv. */
async function pythonBuildPath(cacheDir: string): Promise<{ path?: string } | { missing: string }> {
  const probe = await runProcess("python3", ["-c", `from importlib.metadata import version; assert version('build') == '${PYTHON_BUILD_VERSION}'`], { timeoutMs: 20_000 });
  if (probe.exit === 0) return {};
  const chain = await pythonReleaseToolchain(cacheDir);
  return "missing" in chain ? chain : { path: chain.path() };
}

export async function runJourney(journey: Journey, env: BenchEnv, options: JourneyOptions = {}): Promise<JourneyResult> {
  const started = performance.now();
  const cli = options.lockstepCli ?? env.lockstepCli;
  const log = options.log ?? (() => undefined);
  const root = join(env.cacheDir, "journeys");
  mkdirSync(root, { recursive: true });
  const work = mkdtempSync(join(root, `${journey.id}-`));
  const kit = join(work, "kit");
  const tmp = join(work, ".tmp");
  mkdirSync(tmp, { recursive: true });
  const steps: JourneyStepResult[] = [];
  const done = (status: JourneyResult["status"], note: string, failedStep?: number): JourneyResult => {
    if (!options.keep) rmSync(work, { recursive: true, force: true });
    return { journey: journey.id, ok: status === "pass", status, ...(failedStep !== undefined ? { failedStep } : {}), note, ms: Math.round(performance.now() - started), steps };
  };
  try {
    const spec = await ensureSpec(journey.specId, env.cacheDir, env.repoRoot);
    copyFileSync(spec, join(work, "base.yaml"));
  } catch (error) {
    return done("unknown", `cannot set up: ${error instanceof Error ? error.message : String(error)}`);
  }
  const fill = (arg: string): string => arg.replaceAll("{base}", join(work, "base.yaml")).replaceAll("{work}", work).replaceAll("{kit}", kit);
  let last: { args: string[]; cwd: string; output: string } | undefined;
  let hashBeforePrevious: string | undefined;
  let hashBefore: string | undefined;
  for (const [index, step] of journey.steps.entries()) {
    const number = index + 1;
    const begun = performance.now();
    hashBeforePrevious = hashBefore;
    hashBefore = existsSync(kit) ? treeHash(kit) : undefined;
    const record = (ok: boolean, note: string, exit?: number | null): JourneyStepResult => {
      const result: JourneyStepResult = { index: number, what: describe(step), ok, ...(exit !== undefined ? { exit } : {}), ms: Math.round(performance.now() - begun), note };
      steps.push(result);
      log(`${journey.id} step ${number} ${ok ? "ok  " : "RED "} ${result.what}: ${note}`);
      return result;
    };
    const runCli = async (args: string[], cwd: string, path?: string) => {
      const run = await runProcess(process.execPath, [cli, ...args], { cwd, env: { TMPDIR: tmp, NO_COLOR: "1", ...(path ? { PATH: path } : {}) }, timeoutMs: options.stepTimeoutMs ?? 300_000 });
      return { ...run, output: `${run.stdout}${run.stderr}` };
    };
    if ("run" in step) {
      let path: string | undefined;
      if (step.needs === "python-build") {
        const python = await pythonBuildPath(env.cacheDir);
        if ("missing" in python) {
          record(false, `python3 has no build ${PYTHON_BUILD_VERSION} and ${python.missing}; this step was not judged`);
          return done("unknown", `step ${number} (${describe(step)}) needs python build on PATH`, number);
        }
        path = python.path;
      }
      const cwd = step.cwd === "kit" ? kit : work;
      const args = step.run.map(fill);
      const run = await runCli(args, cwd, path);
      last = { args, cwd, output: run.output };
      const expectExit = step.expectExit ?? 0;
      const problems: string[] = [];
      if (run.timedOut) problems.push("timed out");
      if (run.exit !== expectExit) problems.push(`exit ${run.exit}, expected ${expectExit}`);
      if (step.expectOut && !new RegExp(step.expectOut, "m").test(run.output)) problems.push(`output does not match /${step.expectOut}/`);
      if (step.rejectOut && new RegExp(step.rejectOut, "m").test(run.output)) problems.push(`output matches /${step.rejectOut}/`);
      const firstLine = run.output.split("\n").find((line) => line.trim())?.trim().slice(0, 160) ?? "";
      if (problems.length) {
        record(false, `${problems.join("; ")}: ${tail(run.output, 6).replace(/\s+/g, " ").slice(0, 300)}`, run.exit);
        return done("fail", `step ${number} (${describe(step)}) did not hold: ${problems.join("; ")}. Expected: ${step.why}`, number);
      }
      record(true, firstLine, run.exit);
    } else if ("editSpec" in step) {
      const file = join(work, step.editSpec.file ?? "kit/openapi.yaml");
      const text = existsSync(file) ? readFileSync(file, "utf8") : undefined;
      if (text === undefined || !text.includes(step.editSpec.find)) {
        record(false, `${step.editSpec.file ?? "kit/openapi.yaml"} does not hold the text to edit`);
        return done("unknown", `step ${number}: the journey's edit does not apply (an instrument error, not a product verdict)`, number);
      }
      writeFileSync(file, text.replace(step.editSpec.find, step.editSpec.replace));
      record(true, step.why);
    } else if ("copy" in step) {
      const from = join(work, step.copy.from);
      if (!existsSync(from)) {
        record(false, `${step.copy.from} does not exist`);
        return done("fail", `step ${number}: ${step.copy.from} is not there (${step.why})`, number);
      }
      mkdirSync(dirname(join(work, step.copy.to)), { recursive: true });
      copyFileSync(from, join(work, step.copy.to));
      record(true, step.why);
    } else if ("followPrintedFix" in step) {
      const fix = last ? printedFix(last.output) : undefined;
      if (!last || !fix) {
        record(false, "the previous step printed no lockstep command as its fix");
        return done("fail", `step ${number}: there is no printed fix to follow`, number);
      }
      const run = await runCli(fix, last.cwd);
      last = { args: fix, cwd: last.cwd, output: run.output };
      if (run.exit !== step.expectExit) {
        record(false, `lockstep ${fix.join(" ")} exited ${run.exit}: ${tail(run.output, 4).replace(/\s+/g, " ").slice(0, 240)}`, run.exit);
        return done("fail", `step ${number}: the printed fix (lockstep ${fix.join(" ")}) exited ${run.exit}`, number);
      }
      record(true, `lockstep ${fix.join(" ")} exited 0`, run.exit);
    } else if ("expectNoDiff" in step) {
      const dir = join(work, step.expectNoDiff);
      const now = existsSync(dir) ? treeHash(dir) : undefined;
      // The hash before the previous step was taken on kit; compare like with like.
      const before = step.expectNoDiff === "kit" ? hashBeforePrevious : undefined;
      if (before === undefined || now === undefined) {
        record(false, `no snapshot of ${step.expectNoDiff} before the previous step`);
        return done("unknown", `step ${number}: nothing to compare (an instrument error)`, number);
      }
      if (before !== now) {
        record(false, `${step.expectNoDiff} changed`);
        return done("fail", `step ${number}: the previous step changed ${step.expectNoDiff} (${step.why})`, number);
      }
      record(true, `${step.expectNoDiff} is byte-identical`);
    } else {
      const fact = FACTS.find((candidate) => candidate.id === step.fact);
      if (!fact) {
        record(false, `no fact ${step.fact}`);
        return done("unknown", `step ${number}: fact ${step.fact} is not registered`, number);
      }
      const subject = kitSubject(kit, { real: false, lockstepCli: cli, producer: { kind: "lockstep", cli, commit: env.commit, dirty: env.dirty }, label: `journey ${journey.id} kit` });
      const ctx = createRunContext({ env, subject, scratch: join(work, ".fact"), deadline: Date.now() + 120_000, facts: FACTS, factCache: new Map() });
      try {
        const result = await runFact(fact, ctx);
        if (!result.ok) {
          record(false, result.note);
          return done("fail", `step ${number}: ${result.note}`, number);
        }
        record(true, result.note);
      } finally {
        await ctx.dispose();
      }
    }
  }
  return done("pass", `${journey.steps.length} steps held`);
}

export async function runJourneys(journeys: readonly Journey[], env: BenchEnv, options: JourneyOptions = {}): Promise<JourneyResult[]> {
  const out: JourneyResult[] = [];
  for (const journey of journeys) out.push(await runJourney(journey, env, options));
  return out;
}
