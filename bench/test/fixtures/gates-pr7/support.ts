// What the PR 7 gate tests share: a private copy of the fake kit with a chosen behavior, inputs that
// point every gate kit at it and every spec id at the fake spec, a repo root holding test labels, and
// one row run through the real gate file and loop (checkPr7), so op and value are the committed ones.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GateResult } from "../../../gates/check.js";
import type { Pr7Inputs } from "../../../gates/pr7/context.js";
import { checkPr7, readPr7GateFile } from "../../../gates/pr7/index.js";

export const FIXTURES = dirname(fileURLToPath(import.meta.url));
export const REPO = join(FIXTURES, "..", "..", "..", "..");
export const SPEC = join(FIXTURES, "fakeco.openapi.json");
export const FAKE_LOCKSTEP = join(FIXTURES, "fake-lockstep.mjs");
export const KIT_IDS = ["github", "adyen-checkout", "hetzner-cloud", "resend", "sentry"];

const temps: string[] = [];

export function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `gates-pr7-${prefix}-`));
  temps.push(dir);
  return dir;
}

export function cleanup(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** A private copy of the fake kit; behavior picks good or bad per surface; edit changes files of the copy. */
export function kitCopy(behavior: Record<string, string> = { mode: "good" }, edit?: (dir: string) => void): string {
  const dir = join(temp("kit"), "kit");
  cpSync(join(FIXTURES, "kit"), dir, { recursive: true });
  writeFileSync(join(dir, "fake-behavior.json"), `${JSON.stringify(behavior)}\n`);
  edit?.(dir);
  return dir;
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Inputs where every gate kit is the given tree and every spec id the fake spec (or the specs given). */
export function inputs(kit: string | undefined, extra: Partial<Pr7Inputs> = {}): Pr7Inputs {
  return {
    repoRoot: REPO,
    lockstepCli: FAKE_LOCKSTEP,
    cacheDir: temp("cache"),
    ...(kit ? { kitDirs: Object.fromEntries(KIT_IDS.map((id) => [id, kit])) } : {}),
    specFiles: Object.fromEntries([...KIT_IDS, "stripe"].map((id) => [id, SPEC])),
    ...extra,
  };
}

/** A repo root with bench/data holding the given files (paths under bench/data), the exclusion file and the rubrics. */
export function dataRoot(files: Record<string, unknown>, extra: (root: string) => void = () => undefined): string {
  const root = temp("root");
  writeJson(join(root, "package.json"), { name: "root" });
  writeJson(join(root, "bench", "package.json"), { name: "bench" });
  cpSync(join(REPO, "bench", "data", "gates", "pr7-parity-exclusions.json"), join(root, "bench", "data", "gates", "pr7-parity-exclusions.json"));
  symlinkSync(join(REPO, "bench", "data", "rubrics"), join(root, "bench", "data", "rubrics"));
  for (const [path, value] of Object.entries(files)) writeJson(join(root, "bench", "data", path), value);
  extra(root);
  return root;
}

/** One row of bench/data/gates/pr7.json through checkPr7. */
export async function row(id: string, given: Pr7Inputs): Promise<GateResult> {
  const [result] = await checkPr7(readPr7GateFile(REPO), [id], given);
  return result!;
}

/** The status and measured value of a row, for one-line assertions. */
export async function status(id: string, given: Pr7Inputs): Promise<{ status: string; value?: number; why?: string; notes: string[] }> {
  const result = await row(id, given);
  return { status: result.status, ...(result.measure ? { value: result.measure.value } : {}), ...(result.why ? { why: result.why } : {}), notes: result.measure?.notes ?? [] };
}
