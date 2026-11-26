// `lockstep check` in process, for tests that ask "does the kit of this spec pass check": the
// evidence engine (planCheck and runCheck) on the stand-in, with real sockets and the kit's own
// surfaces as subjects. It replaces runLocalCheck of the engine before it as the tests' driver.
//
// The Node subjects run from dist, so a test that calls this needs `pnpm build` first.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openContract } from "../../src/contract/doc.js";
import { planCheck } from "../../src/engine/plan.js";
import { runCheck } from "../../src/engine/run.js";
import type { CheckOptions } from "../../src/engine/types.js";
import type { Finding } from "../../src/findings/types.js";
import { defaultRuntime } from "../../src/runtime/bootstrap.js";
import { generateTempKit } from "../../src/subjects/kit.js";
import type { SubjectId } from "../../src/subjects/types.js";
import { formatVerdict } from "../../src/verdict/verdict.js";
import type { Verdict } from "../../src/verdict/types.js";

export interface EngineCheck {
  /** Undefined when the run could not judge; `cannotJudge` then says why. */
  verdict?: Verdict;
  cannotJudge?: string;
  /** The run passed: a verdict, result pass, nothing gating. */
  ok: boolean;
  /** The findings that fail the run. */
  gating: Finding[];
  /** `code subject operation` of each gating finding, sorted: what a test prints when it fails. */
  failures: string[];
  /** The text report the command prints. */
  text: string;
}

export interface EngineCheckOptions {
  /** Edits the generated kit before it is judged (a planted defect). */
  edit?: (kitDir: string) => void;
  subjects?: readonly SubjectId[];
  limit?: number;
}

/** `spec` is a path, or the text of a document (JSON or YAML). */
export async function engineCheck(spec: string, options: EngineCheckOptions = {}): Promise<EngineCheck> {
  const cwd = mkdtempSync(join(tmpdir(), "lockstep-engine-check-"));
  const runtime = defaultRuntime();
  try {
    let path = spec;
    if (spec.includes("\n") || spec.trimStart().startsWith("{") || !existsSync(spec)) {
      path = join(cwd, spec.trimStart().startsWith("{") ? "openapi.json" : "openapi.yaml");
      writeFileSync(path, spec);
    }
    const check: CheckOptions = { spec: path, cwd, gen: true, ...(options.subjects ? { subjects: options.subjects } : {}), ...(options.limit !== undefined ? { limit: options.limit } : {}) };
    if (options.edit) {
      const made = await generateTempKit(openContract(path), cwd, { maxOmitted: "100%" }, runtime);
      if ("refused" in made) return { cannotJudge: made.refused, ok: false, gating: [], failures: [], text: made.refused };
      options.edit(made.kitDir);
      delete check.gen;
      check.kit = made.kitDir;
    }
    const plan = await planCheck(check, runtime);
    if ("cannotJudge" in plan) return { cannotJudge: plan.cannotJudge, ok: false, gating: [], failures: [], text: plan.cannotJudge };
    const verdict = await runCheck(plan, check, runtime);
    const gating = verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint));
    return {
      verdict,
      ...(verdict.cannotJudge !== undefined ? { cannotJudge: verdict.cannotJudge } : {}),
      ok: verdict.result === "pass",
      gating,
      failures: gating.map((finding) => `${finding.code} ${finding.subject} ${finding.operationKey ?? ""}`.trim()).sort(),
      text: formatVerdict(verdict),
    };
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** Rewrites one file of a kit in place; throws when the file is missing or the change changed nothing (a plant that did not apply). */
export function editKit(kitDir: string, file: string, change: (text: string) => string): void {
  const path = join(kitDir, file);
  if (!existsSync(path)) throw new Error(`the kit has no ${file}`);
  const before = readFileSync(path, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`the edit of ${file} changed nothing`);
  writeFileSync(path, after);
}

/** Every file of a kit under `kitDir` whose name ends in `suffix`, as paths relative to the kit. */
export function kitFilesEnding(kitDir: string, suffix: string): string[] {
  return (readdirSync(kitDir, { recursive: true }) as string[]).filter((name) => name.endsWith(suffix) && !name.includes("node_modules")).sort();
}
