// The one order of the judged tier: how findings and not-judged rows are listed, in JudgedCore (run.ts) and in the
// report (report/model.ts), and the severity helpers both sort and group by. Plain code-unit text order, so the
// order is the same on every machine.
import { SEVERITIES, type Severity } from "../../findings/index.js";
import { KINDS } from "./kinds.js";
import type { Disposition, JudgedFinding, NotJudged } from "./types.js";

/** Plain code-unit order: the same on every machine, unlike localeCompare. */
export function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 0 for critical, 4 for info. */
export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}

/** The most severe of `severities`; info when there are none. */
export function worstSeverity(severities: Iterable<Severity>): Severity {
  let worst: Severity = "info";
  for (const severity of severities) if (severityRank(severity) < severityRank(worst)) worst = severity;
  return worst;
}

/** The severity a finding is listed at: the shown severity when it is shown, else its producer's. */
export function listedSeverity(finding: JudgedFinding): Severity {
  return finding.shownSeverity ?? finding.finding.severity;
}

/** A finding no later step has hidden or turned into a fact yet: the steps of run.ts and cause.ts only rule on these. */
export function undecided(finding: JudgedFinding): boolean {
  return finding.disposition === "shown" && finding.hiddenBecause === undefined;
}

/** Hidden by Lockstep's own measurement: the kind is not measured well enough, or a side's evidence could not be opened. */
const HELD_BACK: ReadonlySet<string> = new Set(["kind-not-reliable", "evidence-incomplete"]);

/**
 * A candidate the show rule or the evidence check held back. Not the user's baseline, floor or annotation, not a
 * member under a shown head, not a finding a proof contradicted: those are decisions, these are doubts. With nothing
 * shown, one of these keeps a run from saying the surfaces agree.
 */
export function isHeldBack(finding: JudgedFinding): boolean {
  return finding.disposition === "hidden" && HELD_BACK.has(finding.hiddenBecause ?? "");
}

const DISPOSITIONS: readonly Disposition[] = ["shown", "fact", "hidden", "not-judged"];
/** The order of the kind table: headline kinds first. */
const KIND_ORDER: readonly string[] = KINDS.map((row) => row.kind);

function rankOf<T>(list: readonly T[], value: T): number {
  const index = list.indexOf(value);
  return index === -1 ? list.length : index;
}

/** Shown, fact, hidden, not judged; each group by severity, kind, surface, operation, then fingerprint (a total order). */
export function compareJudged(a: JudgedFinding, b: JudgedFinding): number {
  return (
    rankOf(DISPOSITIONS, a.disposition) - rankOf(DISPOSITIONS, b.disposition) ||
    severityRank(listedSeverity(a)) - severityRank(listedSeverity(b)) ||
    rankOf(KIND_ORDER, a.kind) - rankOf(KIND_ORDER, b.kind) ||
    byText(a.surface, b.surface) ||
    byText(a.finding.operationKey ?? "", b.finding.operationKey ?? "") ||
    byText(a.finding.fingerprint, b.finding.fingerprint)
  );
}

/** By family, surface (family rows first), probe, code, detail. */
export function compareNotJudged(a: NotJudged, b: NotJudged): number {
  return byText(a.family, b.family) || byText(a.surface ?? "", b.surface ?? "") || byText(a.probe, b.probe) || byText(a.code, b.code) || byText(a.detail, b.detail);
}
