// The thirteen checks behind the score (design PR 10 sections 3.8 and 4.11). A fact check reads PR 2's facts and the
// inventory state they rest on; a finding check reads the shown judged findings of its kinds and says "unknown" when
// its kinds are not measured yet, when its probe did not run, or when no surface it applies to was judged. Pure: the
// same inputs give the same results in the same order (families in inventory order, checks in CHECKS order).
import type { Evidence } from "../../findings/index.js";
import type { FactKind, OrgFact } from "../facts.js";
import type { ApiFamily, OrgInventory, OrgSurface } from "../types.js";
import type { JudgedKind } from "./kinds.js";
import type { Ledger } from "./ledger.js";
import { byText } from "./order.js";
import type { CheckOutcome, CheckResult, CheckWeight } from "./score.js";
import type { JudgedFinding, NotJudged, ProbeRun } from "./types.js";

export type CheckId =
  | "sdks-published"
  | "release-follows-code"
  | "registry-matches-repo"
  | "package-pointers-live"
  | "archived-says-so"
  | "sdks-built-from-current-input"
  | "reference-operations-in-sdks"
  | "verb-and-path-agree"
  | "no-deprecated-calls"
  | "docs-samples-hold"
  | "cli-mcp-pin-current-sdk"
  | "handbuilt-tools-current"
  | "types-agree";

export interface CheckDef {
  id: CheckId;
  weight: CheckWeight;
  basis: "fact" | "finding";
  kinds: readonly JudgedKind[];
  /** Which surfaces the check is about; a family with none gets "not-applicable". */
  appliesTo(family: ApiFamily): OrgSurface[];
}

const isSdk = (surface: OrgSurface): boolean => surface.kind === "sdk";
const isCliOrMcp = (surface: OrgSurface): boolean => surface.kind === "cli" || surface.kind === "mcp";
const generated = (surface: OrgSurface): boolean => surface.generator.confidence !== "none";
const packaged = (family: ApiFamily): OrgSurface[] => family.surfaces.filter((surface) => surface.package !== undefined);
const sdks = (family: ApiFamily): OrgSurface[] => family.surfaces.filter(isSdk);
/** At least two of them, or none: a comparison needs two sides. */
const pairs = (surfaces: OrgSurface[]): OrgSurface[] => (surfaces.length >= 2 ? surfaces : []);

/** How a check reads its inputs beyond its kinds. Private: CheckDef stays the design's shape. */
interface CheckRule {
  /** The probes (ProbeDef.id) whose answers the check reads. A finding check is unknown when none of them ran. */
  probes: readonly string[];
  /** What the check's subjects are, for the one-line note: "SDKs", "published packages". */
  words: string;
  /** Finding checks: a family-level row of the "reference" step (no reference) makes every subject not judged. */
  needsReference?: boolean;
  /** Finding checks: the check judges the docs, so a finding on the "docs" side counts and the judged side is "docs". */
  docsSide?: boolean;
  /** Fact checks: the producer kinds that count against the check. */
  factKinds?: readonly FactKind[];
  /** Fact checks: whether the inventory knows the state the facts compare, for one subject. */
  known?(surface: OrgSurface): boolean;
}

/** The registry was read for the surface: its version, pointers and deprecation state can be compared. */
const registryRead = (surface: OrgSurface): boolean => surface.registry !== undefined;

const RULES: Readonly<Record<CheckId, CheckRule & { appliesTo(family: ApiFamily): OrgSurface[] }>> = {
  // Known only from a registry answer: "published" from the registry read, "not-published" from the release state the
  // registries and deps.dev gave. A package manifest alone says what would be published, not that it is (review T6).
  "sdks-published": { probes: ["release-state"], words: "SDKs", appliesTo: sdks, known: (surface) => surface.registry?.status === "published" || surface.release?.state === "not-published" },
  "release-follows-code": {
    probes: ["release-state"],
    words: "published packages",
    appliesTo: packaged,
    factKinds: ["release-lag"],
    known: (surface) => surface.release?.state === "released-no-code-since" || surface.release?.state === "unreleased-code-changes",
  },
  "registry-matches-repo": { probes: ["release-state"], words: "published packages", appliesTo: packaged, factKinds: ["registry-vs-repo-mismatch"], known: registryRead },
  "package-pointers-live": { probes: ["release-state"], words: "published packages", appliesTo: packaged, factKinds: ["dead-package-pointer"], known: registryRead },
  "archived-says-so": {
    probes: ["release-state"],
    words: "archived or deprecated packages",
    appliesTo: (family) => packaged(family).filter((surface) => surface.archived || surface.provenance === "archived" || surface.provenance === "deprecated"),
    factKinds: ["deprecated-or-archived-still-installable"],
    known: registryRead,
  },
  "sdks-built-from-current-input": { probes: ["generator-input-current"], words: "generated SDKs", appliesTo: (family) => pairs(sdks(family).filter(generated)) },
  "reference-operations-in-sdks": { probes: ["sdk-sends-reference"], words: "SDKs", appliesTo: sdks, needsReference: true },
  "verb-and-path-agree": { probes: ["sdk-sends-reference"], words: "SDKs", appliesTo: sdks, needsReference: true },
  "no-deprecated-calls": { probes: ["sdk-sends-reference", "live-deprecation"], words: "SDKs", appliesTo: sdks },
  "docs-samples-hold": { probes: ["docs-samples-hold"], words: "docs", appliesTo: (family) => (family.docsUrl ? [...family.surfaces] : []), docsSide: true },
  "cli-mcp-pin-current-sdk": { probes: ["surface-pins-current-sdk"], words: "CLIs and MCP servers that depend on an SDK", appliesTo: (family) => family.surfaces.filter((surface) => isCliOrMcp(surface) && (surface.dependencies?.length ?? 0) > 0) },
  "handbuilt-tools-current": { probes: ["handbuilt-surface-current"], words: "hand-built CLIs and MCP servers", appliesTo: (family) => family.surfaces.filter((surface) => isCliOrMcp(surface) && !generated(surface)) },
  "types-agree": { probes: ["types-agree"], words: "sibling SDKs", appliesTo: (family) => pairs(sdks(family)) },
};

function check(id: CheckId, weight: CheckWeight, basis: CheckDef["basis"], kinds: readonly JudgedKind[]): CheckDef {
  return Object.freeze({ id, weight, basis, kinds: Object.freeze([...kinds]), appliesTo: RULES[id].appliesTo });
}

/** Ids, weights, bases and kinds as design 3.8 fixes them (weights total 75). */
export const CHECKS: readonly CheckDef[] = Object.freeze([
  check("sdks-published", 7.5, "fact", []),
  check("release-follows-code", 5, "fact", ["release-lag"]),
  check("registry-matches-repo", 2.5, "fact", ["registry-vs-repo-mismatch"]),
  check("package-pointers-live", 5, "fact", ["dead-package-pointer"]),
  check("archived-says-so", 2.5, "fact", ["release-lag"]),
  check("sdks-built-from-current-input", 7.5, "finding", ["api-version-lag", "generator-input-lag"]),
  check("reference-operations-in-sdks", 10, "finding", ["endpoint-missing-in-sdk"]),
  check("verb-and-path-agree", 10, "finding", ["verb-or-path-differs"]),
  check("no-deprecated-calls", 5, "finding", ["deprecated-still-shipped"]),
  check("docs-samples-hold", 7.5, "finding", ["docs-sample-wrong"]),
  check("cli-mcp-pin-current-sdk", 5, "finding", ["surface-pins-old-sdk"]),
  check("handbuilt-tools-current", 5, "finding", ["mcp-tool-stale"]),
  check("types-agree", 2.5, "finding", ["types-differ"]),
]);

export interface ChecksInput {
  inventory: OrgInventory;
  findings: readonly JudgedFinding[];
  notJudged: readonly NotJudged[];
  ledger: Ledger;
  facts: readonly OrgFact[];
  /**
   * Which probes ran per family (JudgedCore.probes). Added to the design's input: without it a probe that never ran
   * looks like one that found nothing, and its checks would pass. When absent, only the not-judged rows decide.
   */
  probes?: readonly ProbeRun[];
}

const sorted = (items: Iterable<string>): string[] => [...new Set(items)].sort(byText);
const HIGH = new Set(["high", "critical"]);

function result(def: CheckDef, family: ApiFamily, outcome: CheckOutcome, note: string, parts: Partial<Pick<CheckResult, "evidence" | "findings" | "judged" | "notJudged">> = {}): CheckResult {
  return {
    id: def.id,
    family: family.id,
    outcome,
    basis: def.basis,
    weight: def.weight,
    note,
    evidence: parts.evidence ?? [],
    findings: parts.findings ?? [],
    judged: parts.judged ?? [],
    notJudged: parts.notJudged ?? [],
  };
}

/** The first evidence row of each finding, in the findings' order, so a person has one link per finding to open. */
function firstEvidence(findings: ReadonlyArray<{ evidence: readonly Evidence[] }>): Evidence[] {
  return findings.flatMap((finding) => (finding.evidence[0] ? [finding.evidence[0]] : []));
}

/** fail when the problems touch every judged subject or number at least 3; else partial; none: pass (design 4.11). */
function factOutcome(count: number, touched: number, judged: number): CheckOutcome {
  if (count === 0) return "pass";
  return touched >= judged || count >= 3 ? "fail" : "partial";
}

function evaluateFact(def: CheckDef, rule: CheckRule, family: ApiFamily, subjects: OrgSurface[], input: ChecksInput, hiddenPrints: ReadonlySet<string>): CheckResult {
  const judged = subjects.filter((surface) => rule.known?.(surface) ?? true);
  const notJudged = subjects.filter((surface) => !judged.includes(surface)).map((surface) => surface.id);
  const judgedIds = new Set(judged.map((surface) => surface.id));
  if (!judged.length) return result(def, family, "unknown", `the state of none of the ${subjects.length} ${rule.words} is known`, { notJudged: sorted(notJudged) });
  if (def.id === "sdks-published") {
    const unpublished = judged.filter((surface) => surface.release?.state === "not-published");
    const evidence = unpublished.map((surface): Evidence => ({ class: "registry-fact", source: surface.id, file: `https://github.com/${surface.repo.owner}/${surface.repo.name}`, excerpt: (surface.release?.why ?? "not published").slice(0, 240) }));
    const note = unpublished.length ? `${unpublished.length} of ${judged.length} ${rule.words} whose registry state is known are not published` : `all ${judged.length} ${rule.words} whose registry state is known are published`;
    return result(def, family, factOutcome(unpublished.length, unpublished.length, judged.length), note, { evidence, judged: sorted(judgedIds), notJudged: sorted(notJudged) });
  }
  const kinds = new Set<string>(rule.factKinds ?? []);
  const facts = input.facts
    .filter((fact) => fact.shown && kinds.has(fact.kind) && !hiddenPrints.has(fact.finding.fingerprint))
    .filter((fact) => "surface" in fact.detail && judgedIds.has(fact.detail.surface))
    .sort((a, b) => byText(a.finding.fingerprint, b.finding.fingerprint));
  const touched = new Set(facts.map((fact) => ("surface" in fact.detail ? fact.detail.surface : "")));
  const what = [...kinds].join(", ");
  const note = facts.length ? `${facts.length} ${what} facts on ${touched.size} of ${judged.length} ${rule.words}` : `no ${what} fact on ${judged.length} ${rule.words} whose state is known`;
  return result(def, family, factOutcome(facts.length, touched.size, judged.length), note, {
    evidence: firstEvidence(facts.map((fact) => fact.finding)),
    findings: facts.map((fact) => fact.finding.fingerprint),
    judged: sorted(judgedIds),
    notJudged: sorted(notJudged),
  });
}

function evaluateFinding(def: CheckDef, rule: CheckRule, family: ApiFamily, subjects: OrgSurface[], input: ChecksInput, reliable: ReadonlySet<JudgedKind>): CheckResult {
  const all = sorted(subjects.map((surface) => surface.id));
  if (!def.kinds.some((kind) => reliable.has(kind))) return result(def, family, "unknown", `precision of ${def.kinds.join(", ")} is not measured yet`, { notJudged: all });
  // The check's probes that ran (all of them when the caller does not say). None: unknown, never a pass.
  const runs = input.probes?.filter((run) => run.family === family.id && rule.probes.includes(run.probe));
  const ran = runs ? rule.probes.filter((id) => runs.some((run) => run.probe === id && run.ran)) : rule.probes;
  if (!ran.length) {
    const why = runs?.find((run) => run.why)?.why;
    return result(def, family, "unknown", `the ${rule.probes.join(" and ")} probe did not run${why ? `: ${why}` : ""}`, { notJudged: all });
  }
  const blocks = (row: NotJudged, probe: string): boolean => row.probe === probe || row.probe === "read" || (rule.needsReference === true && row.probe === "reference");
  const rows = input.notJudged.filter((row) => row.family === family.id && ran.some((probe) => blocks(row, probe)));
  // A family-level row stops the check only when every probe that ran has one: no-deprecated-calls still reads the
  // SDKs when the live probe judged nothing.
  const familyRows = rows.filter((row) => row.surface === undefined);
  if (familyRows.length && ran.every((probe) => familyRows.some((row) => blocks(row, probe)))) return result(def, family, "unknown", `not judged: ${familyRows[0]!.detail}`, { notJudged: all });
  const judged = rule.docsSide ? ["docs"] : all.filter((id) => !rows.some((row) => row.surface === id));
  const notJudged = rule.docsSide ? [] : all.filter((id) => !judged.includes(id));
  if (!judged.length) return result(def, family, "unknown", `none of the ${all.length} ${rule.words} could be judged: ${rows[0]?.detail ?? "no read"}`, { notJudged });
  const on = new Set(judged);
  const shown = input.findings
    .filter((finding) => finding.family === family.id && finding.disposition === "shown" && def.kinds.includes(finding.kind) && (on.has(finding.surface) || (rule.docsSide === true && all.includes(finding.surface))))
    .sort((a, b) => byText(a.finding.fingerprint, b.finding.fingerprint));
  const high = shown.filter((finding) => HIGH.has(finding.shownSeverity ?? finding.finding.severity)).length;
  const touched = new Set(shown.map((finding) => finding.surface)).size;
  const outcome: CheckOutcome = high > 0 ? "fail" : shown.length > 0 ? "partial" : "pass";
  const where = rule.docsSide ? "the docs" : `${judged.length} judged ${rule.words}`;
  const note = shown.length
    ? `${shown.length} shown ${def.kinds.join(", ")} findings (${high} at high) on ${rule.docsSide ? "the docs" : `${touched} of ${where}`}`
    : `no shown ${def.kinds.join(", ")} finding on ${where}`;
  return result(def, family, outcome, note, { evidence: firstEvidence(shown.map((finding) => finding.finding)), findings: shown.map((finding) => finding.finding.fingerprint), judged, notJudged });
}

/** One result per family and check: families in inventory order, checks in CHECKS order. */
export function evaluateChecks(input: ChecksInput): CheckResult[] {
  const reliable = new Set(input.ledger.summary().reliable.map((row) => row.kind));
  const hidden = new Set(input.findings.filter((finding) => finding.disposition === "hidden").map((finding) => finding.finding.fingerprint));
  const out: CheckResult[] = [];
  for (const family of input.inventory.apis) {
    for (const def of CHECKS) {
      const rule = RULES[def.id];
      const subjects = def.appliesTo(family);
      if (!subjects.length) {
        out.push(result(def, family, "not-applicable", `no ${rule.words} in this API`));
        continue;
      }
      out.push(def.basis === "fact" ? evaluateFact(def, rule, family, subjects, input, hidden) : evaluateFinding(def, rule, family, subjects, input, reliable));
    }
  }
  return out;
}
