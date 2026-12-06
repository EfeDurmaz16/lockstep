// One cause, one finding (design PR 10 sections 3.6 and 4.4): candidates that share one root cause (an input lag, a
// shared prefix, a whole region the SDK lacks) are grouped under one head finding; the members stay in the JSON,
// hidden with the reason grouped-under-cause.
//
// Only undecided findings take part: a finding still marked "shown" by the pipeline, which has not yet been ruled by
// the evidence check and the ledger. A head is judged later with the kind of its members and the weakest evidence
// class among them (its evidence is theirs). The pipeline puts the members back when the head is not shown.
import { makeFinding, weakestClass, type Evidence, type Finding } from "../../findings/index.js";
import type { AbsenceProof } from "../../read/claims/absence.js";
import type { OrgFact } from "../facts.js";
import { judgedKindOf } from "./kinds.js";
import { undecided, worstSeverity } from "./order.js";
import type { JudgedFinding } from "./types.js";

export interface CauseGroup {
  head: JudgedFinding;
  members: JudgedFinding[];
}

/**
 * What the grouping needs beyond the findings (additive to the design's signature): the absence proof of each
 * missing-in-sdk candidate by fingerprint (case A reads its answer-key verdict, case C its region), and how many judged
 * requests a surface sends in a region (case C). Without it, cases A and C group nothing.
 */
export interface CauseContext {
  absence?: ReadonlyMap<string, AbsenceProof>;
  regionRequests?: (surface: string, region: string) => number;
}

/** Case B needs at least this many path differences with one signature on one surface; case C this many absences in one region. */
export const PREFIX_GROUP_MIN = 5;
export const REGION_GROUP_MIN = 10;
/** A head lists at most this many evidence items; the members keep all of theirs. */
const HEAD_EVIDENCE_MAX = 24;
const LAG_KINDS: ReadonlySet<string> = new Set(["api-version-lag", "generator-input-lag"]);


function segmentsOf(path: string): string[] {
  return path
    .split("/")
    .filter(Boolean)
    .map((segment) => (/^\{[^}]*\}$/.test(segment) ? "{}" : segment));
}

/**
 * How a path drift differs from its reference operation, as one word that several drifts can share: "+api" when the
 * SDK adds a leading "api", "-v1" when it drops the reference's "v1", "orders->order" when one segment differs.
 * undefined when the finding carries no SDK shape.
 */
export function driftSignature(finding: Finding): string | undefined {
  const shape = finding.anchors?.find((anchor) => anchor.startsWith("path:"))?.slice("path:".length);
  const key = finding.operationKey;
  if (!shape || !key) return undefined;
  const sent = segmentsOf(shape.slice(shape.indexOf(" ") + 1));
  const declared = segmentsOf(key.slice(key.indexOf(" ") + 1));
  const ends = (long: string[], short: string[]): boolean => short.every((segment, index) => long[long.length - short.length + index] === segment);
  if (sent.length > declared.length && ends(sent, declared)) return `+${sent.slice(0, sent.length - declared.length).join("/")}`;
  if (declared.length > sent.length && ends(declared, sent)) return `-${declared.slice(0, declared.length - sent.length).join("/")}`;
  const at = declared.findIndex((segment, index) => segment !== sent[index]);
  return at === -1 ? undefined : `${declared[at]}->${sent[at] ?? ""}`;
}

/**
 * The evidence of the members, each item once, at most HEAD_EVIDENCE_MAX. When no kept item is of the members' weakest
 * class (the cap cut them off, or each was merged into a same-place item of a stronger class), the first of them is
 * kept too, in place of the last item when the cap is full: the head's evidence class (the weakest of its evidence) is
 * then the weakest of all its members, and the ledger is asked at that class.
 */
function headEvidence(members: readonly JudgedFinding[]): Evidence[] {
  const out: Evidence[] = [];
  const seen = new Set<string>();
  const all = members.flatMap((member) => member.finding.evidence);
  for (const item of all) {
    const key = JSON.stringify([item.source, item.file ?? "", item.line ?? 0, item.excerpt ?? ""]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= HEAD_EVIDENCE_MAX) break;
  }
  if (!all.length) return out;
  const weakest = weakestClass(all.map((item) => item.class));
  if (!out.some((item) => item.class === weakest)) {
    // Cut by the cap: the last kept item gives way. Merged away as a same-place item of a stronger class: it is added.
    const item = all.find((row) => row.class === weakest)!;
    if (out.length >= HEAD_EVIDENCE_MAX) out[out.length - 1] = item;
    else out.push(item);
  }
  return out;
}

function headOf(members: JudgedFinding[], input: { kind: string; code: Finding["code"]; claim: string; anchors: string[] }): JudgedFinding {
  const first = members[0]!;
  const blames = new Set(members.map((member) => member.finding.blame));
  const finding = makeFinding({
    tool: "org",
    code: input.code,
    kind: input.kind,
    claim: input.claim,
    blame: blames.size === 1 ? first.finding.blame : "ambiguous",
    subject: first.finding.subject,
    evidence: headEvidence(members),
    severity: worstSeverity(members.map((member) => member.finding.severity)),
    confidence: "high",
    anchors: input.anchors,
  });
  const kind = judgedKindOf(finding) ?? first.kind;
  return { finding, kind, family: first.family, surface: first.surface, basis: "finding", disposition: "shown", members: members.map((member) => member.finding.fingerprint).sort() };
}

function asMember(member: JudgedFinding, head: string): JudgedFinding {
  return { ...member, disposition: "hidden", hiddenBecause: "grouped-under-cause", cause: head };
}

function bySurface(findings: readonly JudgedFinding[]): Map<string, JudgedFinding[]> {
  const out = new Map<string, JudgedFinding[]>();
  for (const finding of findings) {
    const list = out.get(finding.surface);
    if (list) list.push(finding);
    else out.set(finding.surface, [finding]);
  }
  return out;
}

/**
 * Groups candidates that share one root cause into one head finding. Rules in section 4.4:
 * A. input lag: an undecided api-version-lag or generator-input-lag finding on a surface takes every undecided
 *    missing-in-sdk finding on that surface whose operation the surface's answer key omits; its claim gains the count.
 * B. prefix: at least 5 path drifts on one surface with one signature become one prefix-drift head (tool org).
 * C. region: at least 10 missing-in-sdk findings on one surface in one region where the surface sends 0 requests
 *    become one head (tool org, kind missing-in-sdk).
 * D. the same operation missing on several surfaces stays one finding per surface: nothing is grouped across surfaces.
 * Members keep their place in the list and become hidden; new heads are appended.
 */
export function groupByCause(findings: readonly JudgedFinding[], facts: readonly OrgFact[], context: CauseContext = {}): JudgedFinding[] {
  void facts;
  const out = [...findings];
  const index = new Map(out.map((finding, at) => [finding.finding.fingerprint, at]));
  const replace = (finding: JudgedFinding): void => {
    out[index.get(finding.finding.fingerprint)!] = finding;
  };
  const isMissing = (finding: JudgedFinding): boolean => finding.kind === "endpoint-missing-in-sdk" && undecided(finding) && finding.members === undefined;

  // A. Input lag.
  if (context.absence) {
    for (const head of findings.filter((finding) => undecided(finding) && LAG_KINDS.has(finding.finding.kind))) {
      const members = out.filter((finding) => isMissing(finding) && finding.surface === head.surface && context.absence!.get(finding.finding.fingerprint)?.manifest === "omits-it");
      if (!members.length) continue;
      const shown = members
        .map((member) => member.finding.operationKey)
        .filter((key): key is string => key !== undefined)
        .sort()
        .slice(0, 25);
      const finding: Finding = { ...head.finding, claim: `${head.finding.claim.replace(/\.$/, "")}, and lacks ${members.length} ${members.length === 1 ? "operation" : "operations"} the newer input has (${shown.join(", ")}${members.length > shown.length ? ", ..." : ""}).` };
      replace({ ...head, finding, members: members.map((member) => member.finding.fingerprint).sort() });
      for (const member of members) replace(asMember(member, head.finding.fingerprint));
    }
  }

  const heads: JudgedFinding[] = [];

  // B. One prefix or segment difference shared by many path drifts on one surface.
  for (const [surface, list] of bySurface(out.filter((finding) => undecided(finding) && finding.members === undefined && (finding.finding.kind === "prefix-drift" || finding.finding.kind === "path-drift")))) {
    const groups = new Map<string, JudgedFinding[]>();
    for (const finding of list) {
      const signature = driftSignature(finding.finding);
      if (!signature) continue;
      groups.set(signature, [...(groups.get(signature) ?? []), finding]);
    }
    for (const [signature, members] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (members.length < PREFIX_GROUP_MIN) continue;
      const label = members[0]!.finding.subject;
      const head = headOf(members, {
        kind: "prefix-drift",
        code: "LS-ORG-PREFIX-DRIFT",
        claim: `${label} sends ${members.length} operations with the same path difference from the reference (${signature}).`,
        anchors: [`surface:${surface}`, `prefix:${signature}`],
      });
      heads.push(head);
      for (const member of members) replace(asMember(member, head.finding.fingerprint));
    }
  }

  // C. A whole region the surface lacks.
  if (context.absence && context.regionRequests) {
    for (const [surface, list] of bySurface(out.filter(isMissing))) {
      const regions = new Map<string, JudgedFinding[]>();
      for (const finding of list) {
        const region = context.absence.get(finding.finding.fingerprint)?.region;
        if (region === undefined || context.regionRequests(surface, region) > 0) continue;
        regions.set(region, [...(regions.get(region) ?? []), finding]);
      }
      for (const [region, members] of [...regions.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        if (members.length < REGION_GROUP_MIN) continue;
        const label = members[0]!.finding.subject;
        const head = headOf(members, {
          kind: "missing-in-sdk",
          code: "LS-ORG-MISSING-IN-SDK",
          claim: `${label} has no ${region} resource: it sends none of the ${members.length} operations of the reference in that region.`,
          anchors: [`surface:${surface}`, `region:${region}`],
        });
        heads.push(head);
        for (const member of members) replace(asMember(member, head.finding.fingerprint));
      }
    }
  }

  return [...out, ...heads];
}

/** The heads and their members, for the page (D: one row per operation is the page's job, not this one). */
export function causeGroups(findings: readonly JudgedFinding[]): CauseGroup[] {
  const byPrint = new Map(findings.map((finding) => [finding.finding.fingerprint, finding]));
  return findings
    .filter((finding) => finding.members?.length)
    .map((head) => ({ head, members: head.members!.map((print) => byPrint.get(print)).filter((member): member is JudgedFinding => member !== undefined) }));
}
