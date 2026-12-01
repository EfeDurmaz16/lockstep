/**
 * The verdict of one run: findings merged to one per cause, the one gating rule, the baseline,
 * the exit code and the text report (DESIGN 3.9, 4.6, 4.10, decision 6).
 *
 * Pure functions over data: no clock (today is passed in), no file, no network.
 *
 * The gating rule lives in `gates` and nowhere else. A finding fails a run when all of these hold:
 *   1. its blame is sdk, cli, mcp, docs or api;
 *   2. its confidence is certain or high;
 *   3. its code's tier is "gating";
 *   4. the control of its call was accepted or was not needed;
 *   5. the baseline does not suppress it (an expired entry no longer suppresses).
 * Findings blamed on input, standin or lockstep are quarantined before the rule is asked: they are
 * engine health, never the buyer's failure. An ambiguous finding is shown and counted and never gates.
 */
import { makeFinding } from "../findings/fingerprint.js";
import { CONFIDENCES, SEVERITIES, type Confidence, type Evidence, type Finding, type Severity } from "../findings/types.js";
import { applyBaseline, updateBaseline, type Baseline } from "../suppress/baseline.js";
import { GATING_BLAMES, QUARANTINED_BLAMES } from "../judge/blame.js";
import { codeInfo } from "../judge/codes.js";
import type { CodeInfo } from "../judge/types.js";
import type { BaselineUpdate, BudgetReport } from "../engine/types.js";
import { everyOperationProven } from "./coverage.js";
import type { ControlState, OperationRow, Verdict, VerdictInput } from "./types.js";

type Tier = CodeInfo["tier"];

export { GATING_BLAMES, QUARANTINED_BLAMES };
/** Above this share of shown findings blamed "ambiguous" the result is printed as degraded. */
export const AMBIGUOUS_SHARE_LIMIT = 0.1;
/** Evidence items kept on a finding after merging. */
export const EVIDENCE_MAX = 5;

/* ----------------------------------------------------------- gating rule */

export interface GateFacts {
  /** The tier of the finding's code. undefined: the code is not in the table. */
  tier: Tier | undefined;
  control: ControlState;
  /** applyBaseline put the finding under `suppressed`. */
  suppressed: boolean;
}

/**
 * THE gating rule. Nothing else in the engine decides whether a finding fails a run.
 * For blame api the control is never needed: the API's answer to the control is itself the evidence
 * (a rejected control is how LS-API-REJECTS-VALID is found).
 */
export function gates(finding: Pick<Finding, "blame" | "confidence">, facts: GateFacts): boolean {
  if (!GATING_BLAMES.includes(finding.blame)) return false;
  if (finding.confidence !== "certain" && finding.confidence !== "high") return false;
  if (facts.tier !== "gating") return false;
  if (finding.blame !== "api" && facts.control !== "accepted" && facts.control !== "not-needed") return false;
  return !facts.suppressed;
}

/* ------------------------------------------------- one finding per cause */

/**
 * The cause key of DESIGN 4.6, read from the anchors `toFinding` wrote: the schema pointer and
 * keyword for a schema issue; else every anchor (the header or query name of a request issue);
 * else nothing, which leaves the code alone for a behavior that repeats on every call.
 */
export function causeAnchors(finding: Pick<Finding, "anchors">): string[] {
  const anchors = finding.anchors ?? [];
  const schema = anchors.filter((anchor) => anchor.startsWith("schema:"));
  const keyword = anchors.filter((anchor) => anchor.startsWith("keyword:"));
  const cause = schema.length > 0 && keyword.length > 0 ? [...schema, ...keyword] : [...anchors];
  return [...new Set(cause)].sort();
}

export interface MergedFinding {
  finding: Finding;
  /** How many findings of the judge went into it. */
  members: number;
  /** Distinct operations, first in document order first. */
  operations: string[];
  /** The best control result among the members. */
  control: ControlState;
  /** The fingerprints the judge gave the members, before the merge. */
  memberFingerprints: string[];
}

const CONTROL_RANK: Record<ControlState, number> = { accepted: 0, "not-needed": 1, "not-sent": 2, rejected: 3 };

function strongest<T>(order: readonly T[], values: readonly T[]): T {
  let best = order.length - 1;
  for (const value of values) {
    const rank = order.indexOf(value);
    if (rank !== -1 && rank < best) best = rank;
  }
  return order[best] as T;
}

function mergedEvidence(members: readonly Finding[], operations: readonly string[]): Evidence[] {
  const seen = new Set<string>();
  const observed: Evidence[] = [];
  const declared: Evidence[] = [];
  const take = (list: Evidence[], item: Evidence): void => {
    const id = JSON.stringify([item.class, item.source, item.file, item.line, item.anchor, item.exchange, item.excerpt]);
    if (seen.has(id)) return;
    seen.add(id);
    list.push(item);
  };
  // First one observed item per operation, so five operations show five different exchanges.
  for (const operation of operations) {
    const first = members.find((member) => (member.operationKey ?? "") === operation)?.evidence.find((item) => item.class !== "declared");
    if (first) take(observed, first);
  }
  for (const member of members) for (const item of member.evidence) take(item.class === "declared" ? declared : observed, item);
  const room = EVIDENCE_MAX - Math.min(1, declared.length);
  const kept = observed.slice(0, room);
  return [...kept, ...declared.slice(0, EVIDENCE_MAX - kept.length)];
}

/**
 * Merges findings whose code, kind, blame, subject and cause key are equal (DESIGN 4.6). For blame
 * api and spec the subject is "api" or "spec", so one cause seen through six subjects is one
 * finding. Every finding that comes out is rebuilt through `makeFinding` with the cause key as its
 * anchors, also a finding that stood alone, so its fingerprint does not change when the same cause
 * later shows on a second operation further down the document.
 *
 * `order` is the document order of operation keys. `controlSources` are the Finding.subject names
 * of the control subject: an api finding whose exchanges came from the control and from two or more
 * other subjects is "certain" (DESIGN 4.6, the response row).
 */
export function mergeByCause(
  findings: readonly Finding[],
  order: readonly string[],
  controlSources: ReadonlySet<string> = new Set(),
  controls: Readonly<Record<string, ControlState>> = {},
): MergedFinding[] {
  const rank = new Map(order.map((key, index) => [key, index]));
  const rankOf = (finding: Finding): number => (finding.operationKey !== undefined ? (rank.get(finding.operationKey) ?? order.length) : order.length + 1);
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const id = JSON.stringify([finding.code, finding.kind, finding.blame, finding.subject, ...causeAnchors(finding)]);
    const group = groups.get(id);
    if (group) group.push(finding);
    else groups.set(id, [finding]);
  }
  const out: MergedFinding[] = [];
  for (const group of groups.values()) {
    const members = group.map((finding, index) => ({ finding, index })).sort((a, b) => rankOf(a.finding) - rankOf(b.finding) || a.index - b.index).map((row) => row.finding);
    const first = members[0]!;
    const operations = [...new Set(members.map((member) => member.operationKey).filter((key): key is string => key !== undefined))];
    let confidence: Confidence = strongest(CONFIDENCES, members.map((member) => member.confidence));
    if (first.blame === "api") {
      const sources = new Set(members.flatMap((member) => member.evidence.filter((item) => item.class === "executed-wire").map((item) => item.source)));
      const others = [...sources].filter((source) => !controlSources.has(source));
      if (others.length < sources.size && others.length >= 2) confidence = "certain";
    }
    const severity: Severity = strongest(SEVERITIES, members.map((member) => member.severity));
    const anchors = causeAnchors(first);
    const claim = operations.length > 1 ? `${first.claim.replace(/[.\s]+$/, "")}; seen on ${operations.length} operations` : first.claim;
    const finding = makeFinding({
      code: first.code,
      tool: first.tool,
      kind: first.kind,
      claim,
      blame: first.blame,
      subject: first.subject,
      ...(first.operationKey !== undefined ? { operationKey: first.operationKey } : {}),
      evidence: mergedEvidence(members, operations),
      severity,
      confidence,
      ...(first.repro ? { repro: first.repro } : {}),
      ...(first.fix ? { fix: first.fix } : {}),
      ...(anchors.length ? { anchors } : {}),
    });
    const control = members.map((member) => controls[member.fingerprint] ?? "not-needed").sort((a, b) => CONTROL_RANK[a] - CONTROL_RANK[b])[0]!;
    out.push({ finding, members: members.length, operations, control, memberFingerprints: [...new Set(members.map((member) => member.fingerprint))] });
  }
  return out.sort((a, b) => rankOf(a.finding) - rankOf(b.finding) || compareText(a.finding.code, b.finding.code) || compareText(a.finding.fingerprint, b.finding.fingerprint));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ---------------------------------------------------------------- verdict */

function bySeverity(a: Finding, b: Finding): number {
  return SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity);
}

export function plural(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** One line per reason an operation and subject pair is not proven, with the subjects it holds for. */
function unprovenNotes(operations: readonly OperationRow[]): string[] {
  const groups = new Map<string, { label: string; pairs: number; bySubject: Map<string, number> }>();
  for (const row of operations) {
    for (const cell of row.subjects) {
      if (cell.status === "proven") continue;
      const label = row.status === "omitted" ? `omitted, the spec declares it and the model does not hold it${cell.reason ? ` (${cell.reason})` : ""}` : `${cell.status}${cell.reason ? `: ${cell.reason}` : ""}`;
      let group = groups.get(label);
      if (!group) groups.set(label, (group = { label, pairs: 0, bySubject: new Map() }));
      group.pairs += 1;
      group.bySubject.set(cell.subject, (group.bySubject.get(cell.subject) ?? 0) + 1);
    }
  }
  return [...groups.values()].map(
    (group) => `${plural(group.pairs, "operation and subject pair")} not proven (${group.label}): ${[...group.bySubject].map(([subject, n]) => `${subject} ${n}`).join(", ")}`,
  );
}

type GateInput = Pick<VerdictInput, "plan" | "findings" | "baseline" | "today" | "controls" | "tiers">;

interface Gated {
  quarantined: Finding[];
  split: ReturnType<typeof applyBaseline>;
  gating: Finding[];
  advisory: Finding[];
  unknownCodes: Set<string>;
  /** The judge's own fingerprints (before the merge) of every finding that fails the run. */
  failing: Set<string>;
}

/** One pass per findings list: `failingFingerprints` and `buildVerdict` of the same run share it. */
const GATED = new WeakMap<readonly Finding[], { input: GateInput; out: Gated }>();

/** Merge, quarantine, baseline and the gating rule: the one place a run's failing findings are decided. */
function gate(input: GateInput): Gated {
  const held = GATED.get(input.findings);
  if (held && held.input.plan.contract === input.plan.contract && held.input.baseline === input.baseline && held.input.today === input.today && held.input.controls === input.controls && held.input.tiers === input.tiers) return held.out;
  const { plan, baseline, today } = input;
  const order = plan.contract.keys();
  const controlSources = new Set(plan.subjects.filter((subject) => subject.target === "control").map((subject) => subject.findingSubject));
  const merged = mergeByCause(input.findings, order, controlSources, input.controls ?? {});

  const quarantined = merged.filter((row) => QUARANTINED_BLAMES.includes(row.finding.blame)).map((row) => row.finding);
  const shown = merged.filter((row) => !QUARANTINED_BLAMES.includes(row.finding.blame));
  const split = applyBaseline(shown.map((row) => row.finding), baseline, today);
  const suppressed = new Set(split.suppressed.map((finding) => finding.fingerprint));
  const tierOf = (code: string): Tier | undefined => input.tiers?.[code] ?? codeInfo(code)?.tier;

  const gating: Finding[] = [];
  const advisory: Finding[] = [];
  const unknownCodes = new Set<string>();
  const failing = new Set<string>();
  for (const row of shown) {
    const finding = row.finding;
    const tier = tierOf(finding.code);
    if (tier === undefined) unknownCodes.add(finding.code);
    const isSuppressed = suppressed.has(finding.fingerprint);
    if (gates(finding, { tier, control: row.control, suppressed: isSuppressed })) {
      gating.push(finding);
      for (const fingerprint of row.memberFingerprints) failing.add(fingerprint);
    } else if (!isSuppressed) advisory.push(finding);
  }
  const out: Gated = { quarantined, split, gating, advisory, unknownCodes, failing };
  GATED.set(input.findings, { input, out });
  return out;
}

/**
 * The judge's fingerprints of the findings that fail this run. Coverage reads it: a pair with a
 * failing finding on one of its calls is "failed", whatever its other calls proved.
 */
export function failingFingerprints(input: GateInput): ReadonlySet<string> {
  return gate(input).failing;
}

export function buildVerdict(input: VerdictInput): Verdict {
  const { coverage, manifest } = input;
  const { quarantined, split, unknownCodes } = gate(input);
  const gating = [...gate(input).gating];
  const advisory = [...gate(input).advisory];
  // Stable sort: document order is kept inside one severity.
  gating.sort(bySeverity);
  advisory.sort(bySeverity);
  const findings = [...gating, ...advisory];

  const pairsJudged = Object.values(coverage.summary.bySubject).reduce((sum, row) => sum + row.judged, 0);
  const ambiguous = findings.filter((finding) => finding.blame === "ambiguous").length;
  const ambiguousShare = findings.length === 0 ? 0 : ambiguous / findings.length;
  const budget: BudgetReport = {
    pairsJudged,
    quarantined: quarantined.length,
    ambiguous,
    ambiguousShare: Math.round(ambiguousShare * 10_000) / 10_000,
    perThousandQuarantined: pairsJudged === 0 ? 0 : Math.round((quarantined.length / pairsJudged) * 1_000_000) / 1_000,
    degraded: ambiguousShare > AMBIGUOUS_SHARE_LIMIT,
  };

  let cannotJudge = input.cannotJudge;
  if (cannotJudge === undefined && gating.length === 0 && pairsJudged === 0) {
    cannotJudge = "no operation was judged on any subject: no subject could be loaded, or no call could be made";
  }
  // A subject that made calls and proved none of them, with no finding that says why and no
  // declared error answer to show for it, was not judged: a pass would vouch for nothing.
  if (cannotJudge === undefined && gating.length === 0) {
    const stuck = Object.entries(coverage.summary.bySubject)
      .filter(([subject, row]) => row.judged > 0 && row.proven === 0 && !coverage.cells.some((cell) => cell.subject === subject && (cell.state === "error-path-only" || cell.state === "failed")))
      .map(([subject, row]) => `${subject} (${row.judged})`);
    if (stuck.length > 0) cannotJudge = `no call of ${stuck.join(", ")} could be proven, on the operations counted in brackets, and no finding explains it: the subject was not judged`;
  }
  const result: Verdict["result"] = cannotJudge !== undefined ? "cannot-judge" : gating.length > 0 ? "fail" : "pass";

  const notes = unprovenNotes(coverage.operations);
  if (budget.degraded) notes.push(`the result is degraded: ${ambiguous} of ${plural(findings.length, "shown finding")} cannot be blamed on one party (more than 10 percent)`);
  if (split.expired.length > 0) notes.push(`${plural(split.expired.length, "baseline entry", "baseline entries")} expired and no longer hide their finding: ${split.expired.map((row) => `${row.finding.fingerprint} (expired ${row.entry.expires ?? ""})`).join(", ")}`);
  if (split.unused.length > 0) notes.push(`${plural(split.unused.length, "baseline entry", "baseline entries")} matched no finding of this run`);
  if (unknownCodes.size > 0) notes.push(`findings with a code the code table does not hold were shown and did not gate: ${[...unknownCodes].sort().join(", ")}`);

  return {
    schema: "lockstep.check/v3",
    tool: input.tool ?? findings[0]?.tool ?? input.findings[0]?.tool ?? "check",
    result,
    ok: result === "pass",
    findings,
    gating: gating.map((finding) => finding.fingerprint),
    quarantined,
    baselined: split.suppressed,
    expired: split.expired.map((row) => row.finding),
    operations: coverage.operations,
    coverage: coverage.summary,
    budget,
    run: manifest,
    ...(input.selfTest ? { selfTest: input.selfTest } : {}),
    notes,
    ...(cannotJudge !== undefined ? { cannotJudge } : {}),
  };
}

/** Decision 6: 0 no gating finding (also with unproven operations), 1 at least one gating finding, 2 cannot judge. */
export function exitCodeOf(verdict: Pick<Verdict, "result">): 0 | 1 | 2 {
  return verdict.result === "cannot-judge" ? 2 : verdict.result === "fail" ? 1 : 0;
}

/**
 * The baseline after this run, through the kernel's `updateBaseline`: last_seen moves on every
 * entry a finding matched. With `add` (a reason is required) each finding that fails the run and
 * has no entry gets one. Advisory findings are never added: there is nothing to accept.
 * An expired entry is kept as it is; renewing it is a person's edit.
 */
export function nextBaseline(verdict: Pick<Verdict, "findings" | "gating" | "baselined">, baseline: Baseline, today: string, add?: BaselineUpdate): Baseline {
  const failing = new Set(verdict.gating);
  const seen = updateBaseline(baseline, [...verdict.findings, ...verdict.baselined], today);
  if (!add) return seen;
  return updateBaseline(seen, verdict.findings.filter((finding) => failing.has(finding.fingerprint)), today, add);
}

/* ------------------------------------------------------------ text report */

const HEAD: Record<Verdict["result"], string> = { pass: "PASS", fail: "FAIL", "cannot-judge": "CANNOT JUDGE" };
/** Advisory findings printed in full; the rest are counted (all of them are in the JSON). */
const ADVISORY_SHOWN = 20;

function findingLines(finding: Finding, gating: boolean): string[] {
  const lines = [`  ${finding.code} [${gating ? "fails the run" : "advisory"}; ${finding.severity}; confidence ${finding.confidence}] blame ${finding.blame}, subject ${finding.subject}`];
  if (finding.operationKey) lines.push(`    ${finding.operationKey}`);
  lines.push(`    ${finding.claim}`);
  for (const item of finding.evidence) {
    const where = [item.file, item.anchor].filter((part) => part !== undefined && part !== "").join("#");
    const text = item.excerpt ?? where;
    if (text) lines.push(`    ${item.class} (${item.source}${item.exchange !== undefined ? `, exchange ${item.exchange}` : ""}): ${text}`);
  }
  if (finding.repro?.command) lines.push(`    repro: ${finding.repro.command}`);
  if (finding.repro?.curl) lines.push(`    curl:  ${finding.repro.curl}`);
  if (finding.fix?.summary) lines.push(`    fix:   ${finding.fix.summary}`);
  lines.push(`    ${finding.fingerprint}  (lockstep explain ${finding.code})`);
  return lines;
}

/**
 * The text report. The words "verified" and "100%" are written only when every operation row is
 * proven and the run passes; with any other coverage the report counts what was proven and names
 * what was not. Quoted evidence is printed as recorded.
 */
export function formatVerdict(verdict: Verdict): string {
  const lines: string[] = [];
  const gating = new Set(verdict.gating);
  const failing = verdict.findings.filter((finding) => gating.has(finding.fingerprint));
  const advisory = verdict.findings.filter((finding) => !gating.has(finding.fingerprint));
  const summary = verdict.coverage;
  const whole = everyOperationProven(verdict.operations) && verdict.result === "pass";

  lines.push(`lockstep ${verdict.tool}: ${HEAD[verdict.result]}${verdict.result === "fail" ? ` (${plural(failing.length, "finding")} ${failing.length === 1 ? "fails" : "fail"} the run)` : ""}`);
  if (verdict.cannotJudge !== undefined) lines.push(`  ${verdict.cannotJudge}`);
  const subjects = Object.keys(summary.bySubject);
  lines.push("");
  lines.push(`${summary.proven} of ${plural(summary.operations, "operation")} proven on every subject${whole ? " (100%): verified" : ""}`);
  lines.push(`provability index ${summary.provabilityIndex.toFixed(2)} (per operation: 1 with two or more proven calls on every subject, 0.5 with one, 0 with none)`);
  const other = [
    summary.partial ? `${summary.partial} proven on some subjects only` : "",
    summary.failed ? `${summary.failed} failed` : "",
    summary.notProvable ? `${summary.notProvable} not proven on any subject` : "",
    summary.omitted ? `${summary.omitted} omitted from the model` : "",
  ].filter(Boolean);
  if (other.length) lines.push(`  ${other.join(", ")}`);
  lines.push("");
  lines.push(`subjects (${plural(subjects.length, "subject")}, target ${verdict.run.target.kind}${verdict.run.target.host ? ` ${verdict.run.target.host}` : ""}):`);
  const width = Math.max(0, ...subjects.map((subject) => subject.length));
  for (const subject of subjects) {
    const row = summary.bySubject[subject]!;
    lines.push(`  ${subject.padEnd(width)}  ${row.proven} of ${summary.operations} proven, ${row.judged} judged, ${row.notProvable} not provable`);
  }

  if (failing.length > 0) {
    lines.push("");
    lines.push(`findings that fail the run (${failing.length}):`);
    for (const finding of failing) lines.push(...findingLines(finding, true));
  }
  if (advisory.length > 0) {
    lines.push("");
    lines.push(`advisory findings (${advisory.length}, they do not fail the run):`);
    for (const finding of advisory.slice(0, ADVISORY_SHOWN)) lines.push(...findingLines(finding, false));
    if (advisory.length > ADVISORY_SHOWN) lines.push(`  and ${advisory.length - ADVISORY_SHOWN} more, all in --json`);
  }
  if (verdict.notes.length > 0) {
    lines.push("");
    lines.push("not proven, and other notes:");
    for (const note of verdict.notes) lines.push(`  - ${note}`);
  }

  lines.push("");
  lines.push(
    `engine health: ${plural(verdict.budget.quarantined, "finding")} blamed on the engine's own input, stand-in or sender (quarantined, never fail the run); ${verdict.budget.ambiguous} ambiguous of ${verdict.findings.length} shown; ${plural(verdict.budget.pairsJudged, "operation and subject pair")} judged`,
  );
  if (verdict.baselined.length > 0 || verdict.expired.length > 0) lines.push(`baseline: ${verdict.baselined.length} suppressed, ${verdict.expired.length} expired`);
  if (verdict.selfTest) lines.push(`self-test: ${verdict.selfTest.killed} of ${plural(verdict.selfTest.planted, "planted lie")} caught`);
  const requests = verdict.run.requests;
  lines.push(`requests: ${requests.sent} sent, ${requests.refused} refused before sending${Object.keys(requests.byMethod).length ? ` (${Object.entries(requests.byMethod).sort(([a], [b]) => compareText(a, b)).map(([method, n]) => `${method} ${n}`).join(", ")})` : ""}`);
  return `${lines.join("\n")}\n`;
}
