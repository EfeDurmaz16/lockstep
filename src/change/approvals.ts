/**
 * Approvals of breaking wire causes (design-pr8 2.6, cut X5). Three ways, in this order:
 * - a baseline entry whose fingerprint is the cause's finding fingerprint (kept, reviewed, expires);
 * - the label `lockstep:breaking-ok` on the pull request;
 * - the `--allow-breaking` flag.
 * The label and the flag approve what this run shows and write nothing. `pr-check --approve` is the only
 * way an approval is stored, and it goes through the kernel baseline (src/suppress).
 */
import type { Finding } from "../findings/types.js";
import { applyBaseline, loadBaseline, updateBaseline, writeBaseline, type Baseline } from "../suppress/baseline.js";
import type { ChangeSet, WireCause } from "./model.js";

/** Adding this label to the pull request accepts its breaking changes for that run. */
export const BREAKING_OK_LABEL = "lockstep:breaking-ok";

function isBreaking(cause: WireCause): boolean {
  return cause.severity === "high" || cause.severity === "critical";
}

/**
 * The causes with `approval` set where one applies. A baseline entry approves any cause it names (and
 * an expired entry approves nothing); the label and the flag approve the breaking causes of this run.
 */
export function applyApprovals(causes: readonly WireCause[], baseline: Baseline | undefined, approval: { label: boolean; flag: boolean } | undefined, today: string): WireCause[] {
  const entries = new Map((baseline?.entries ?? []).map((entry) => [entry.fingerprint, entry]));
  // applyBaseline keys on the fingerprint alone; a cause carries its finding's fingerprint, not the finding.
  const keyed = causes.map((cause) => ({ fingerprint: cause.finding }) as Finding);
  const suppressed = new Set(baseline ? applyBaseline(keyed, baseline, today).suppressed.map((finding) => finding.fingerprint) : []);
  return causes.map((cause): WireCause => {
    const { approval: _old, ...rest } = cause;
    if (suppressed.has(cause.finding)) {
      const entry = entries.get(cause.finding)!;
      return { ...rest, approval: { by: "baseline", reason: entry.reason, ...(entry.expires ? { expires: entry.expires } : {}) } };
    }
    if (isBreaking(cause) && approval?.label) return { ...rest, approval: { by: "label", reason: `the pull request carries the label ${BREAKING_OK_LABEL}` } };
    if (isBreaking(cause) && approval?.flag) return { ...rest, approval: { by: "flag", reason: "--allow-breaking was passed" } };
    return rest;
  });
}

/**
 * `pr-check --approve <fingerprint> --reason <text> [--expires <date>] [--ticket <id>]`: adds one baseline
 * entry for one finding of this change set. A fingerprint the set does not hold is refused, so an approval
 * always names something a person saw. An entry that already exists keeps its reason; its last_seen moves.
 */
export function approve(baselinePath: string, set: ChangeSet, fingerprint: string, entry: { reason: string; ticket?: string; expires?: string }, today: string): void {
  const finding = set.findings.find((candidate) => candidate.fingerprint === fingerprint);
  if (!finding) {
    throw new Error(`no finding with fingerprint ${fingerprint} in this change. Run the same command with --json to list the fingerprints.`);
  }
  if (!entry.reason.trim()) throw new Error("an approval needs a reason: say why this breaking change is accepted");
  const next = updateBaseline(loadBaseline(baselinePath), [finding], today, entry);
  writeBaseline(baselinePath, next);
}
