/**
 * Every sentence the judged report, the fleet view and the dashboard print, in one file (design PR 10 sections 3.10
 * and 4.12, decision D6). The founder reads this file once, start to end, before any judged report leaves the
 * machine. To change what a report says, change it here and nowhere else.
 *
 * The facts tier (src/org/report/wording.ts) may not say which side is behind. This tier must, so it says it with
 * five plain words only: behind, older, differs, lacks, still calls. No sentence holds a word of
 * JUDGED_FORBIDDEN_WORDS or of the facts tier's FORBIDDEN_WORDS, and no sentence addresses a person or a team:
 * test/org-judged-report-wording.test.ts checks every template against both lists and that rule. Text quoted from
 * outside (a claim, a reason a producer gave) is printed only when it passes the same checks.
 *
 * No sentence here is written by a model. Every number in a sentence is a count the caller passes in.
 */
import type { Evidence, EvidenceClass, Finding } from "../../findings/index.js";
import type { FixPlan, TestProof } from "../fix/plan.js";
import type { JudgedKind } from "../judged/kinds.js";
import type { OmissionReason, OmissionRuling } from "../judged/omission.js";
import type { JudgedFinding, NotJudged, NotJudgedCode, StaleArtifact } from "../judged/types.js";
import { FORBIDDEN_WORDS } from "./wording.js";

/** Judgment words of the judged tier (design 3.10). No sentence may hold one, whole or as the start of a longer word. */
export const JUDGED_FORBIDDEN_WORDS: readonly string[] = ["broken", "bug", "neglected", "abandoned", "bad", "poor", "sloppy", "careless", "incompetent"];

/** Both lists: the judged tier is held to the facts tier's list too ("stale", "wrong", "outdated", "fail"). */
const ALL_FORBIDDEN = [...new Set([...JUDGED_FORBIDDEN_WORDS, ...FORBIDDEN_WORDS])];
const FORBIDDEN_RE = new RegExp(`\\b(${ALL_FORBIDDEN.join("|")})`, "i");
/** A sentence states what two artifacts say; it never speaks to or about the people who made them. */
const PERSON_RE = /\b(you|your|yours|yourself|team|teams|engineers?|developers?|maintainers?|staff)\b/i;

/** The forbidden word a text holds (either list), if any. */
export function judgedForbiddenWordIn(text: string): string | undefined {
  return FORBIDDEN_RE.exec(text)?.[1]?.toLowerCase();
}

/** The word by which a text addresses a person or a team, if any. */
export function personWordIn(text: string): string | undefined {
  return PERSON_RE.exec(text)?.[1]?.toLowerCase();
}

/** Text from outside, cut to 200 characters, only when it passes both checks; else undefined. */
export function cleanQuote(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 200);
  return clean && !judgedForbiddenWordIn(clean) && !personWordIn(clean) ? clean : undefined;
}

// ------------------------------------------------------------------------------------------------
// Small helpers. Counts are always written with their noun, so "1 operation" and "2 operations".
// ------------------------------------------------------------------------------------------------

export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function listed(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** At most `max` items, then "and N more". */
export function listedUpTo(items: readonly string[], max: number): string {
  if (items.length <= max) return listed(items);
  return `${items.slice(0, max).join(", ")} and ${counted(items.length - max, "more")}`;
}

/** A capital first letter, except when the sentence opens with a surface name: "node" and "harbor-labs/harbor-node" keep their case. */
function sentenceStart(sentence: string, name: string): string {
  return name && sentence.startsWith(name) ? sentence : `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}

/** A surface as the report names it: "local/node" (the fleet door's folder) reads "node"; a repository keeps its id. */
export function surfaceName(surface: string): string {
  return surface.startsWith("local/") ? surface.slice("local/".length) : surface;
}

/** What the finding was compared with, read from its evidence: the spec, the docs or the other SDKs. */
export function referenceName(finding: Pick<Finding, "evidence">): string {
  const sources = new Set(finding.evidence.map((row) => row.source));
  if (sources.has("spec")) return "the spec";
  if (sources.has("docs")) return "the docs";
  if (sources.has("consensus")) return "the other SDKs";
  return "the reference";
}

function operationOf(finding: Finding): string {
  return finding.operationKey ?? "an operation";
}

/** The anchors with a given prefix, without the prefix, each passed through cleanQuote. */
function anchorValues(finding: Finding, prefix: string): string[] {
  return (finding.anchors ?? []).filter((anchor) => anchor.startsWith(prefix)).map((anchor) => cleanQuote(anchor.slice(prefix.length))).filter((value): value is string => Boolean(value));
}

/** Parameter or field names a finding is about ("query:limit" reads "limit"). */
function namedParts(finding: Finding): string[] {
  return (finding.anchors ?? [])
    .filter((anchor) => !/^(route|seen-in|reason|verb|path):/.test(anchor))
    .map((anchor) => cleanQuote(anchor.includes(":") ? anchor.slice(anchor.indexOf(":") + 1) : anchor))
    .filter((value): value is string => Boolean(value));
}

// ------------------------------------------------------------------------------------------------
// One heading per judged kind, and one sentence per judged kind.
// ------------------------------------------------------------------------------------------------

/** Headings for groups of findings, and the name of a kind in the "not yet reliable" list. In KINDS order. */
export const JUDGED_KIND_TITLES: Readonly<Record<JudgedKind, string>> = Object.freeze({
  "endpoint-missing-in-sdk": "An SDK lacks an operation of the reference",
  "verb-or-path-differs": "An SDK sends a verb or path that differs from the reference",
  "api-version-lag": "An SDK targets an older API version",
  "generator-input-lag": "An SDK is generated from an older description of the API",
  "surface-pins-old-sdk": "A CLI or MCP server depends on an older SDK",
  "docs-sample-wrong": "A docs sample differs from the reference or the SDK",
  "sdk-calls-undocumented": "An SDK sends an operation the reference does not list",
  "deprecated-still-shipped": "An SDK still calls a deprecated operation",
  "release-lag": "Code changes not in a release yet",
  "registry-vs-repo-mismatch": "The registry and the repository name different versions",
  "dead-package-pointer": "A package points to a repository that does not answer",
  "mcp-tool-stale": "A hand-built command or tool calls an operation that differs",
  "types-differ": "Sibling SDKs name a response field differently",
  "params-differ": "An SDK sends parameters that differ from the reference",
});

type Sentence = (finding: JudgedFinding, who: string, op: string, ref: string) => string;

/** "the docs" and "the other SDKs" take the plural verb: "which the other SDKs list", "which the spec lists". */
const plural = (ref: string): boolean => ref === "the docs" || ref === "the other SDKs";

const KIND_SENTENCES: Readonly<Record<JudgedKind, Sentence>> = {
  "endpoint-missing-in-sdk": (_finding, who, op, ref) => `${who} lacks ${op}, which ${ref} ${plural(ref) ? "list" : "lists"}.`,
  "verb-or-path-differs": (finding, who, op, ref) => {
    const verb = anchorValues(finding.finding, "verb:")[0];
    if (verb) return `For ${op}, ${who} sends the verb ${verb}, which differs from ${ref}.`;
    const path = anchorValues(finding.finding, "path:")[0];
    return `For ${op}, ${who} sends a path${path ? ` (${path})` : ""} that differs from ${ref}.`;
  },
  "api-version-lag": (_finding, who) => `${who} targets an older API version than the other surfaces of the same API.`,
  "generator-input-lag": (_finding, who) => `${who} is generated from an older description of the API than its sibling SDKs.`,
  "surface-pins-old-sdk": (_finding, who) => `${who} still depends on an older version of the company's own SDK.`,
  "docs-sample-wrong": (finding, _who, op) => `A code sample in the docs for ${op} differs from ${finding.finding.blame === "sdk" ? "the SDK" : "the reference"}.`,
  "sdk-calls-undocumented": (_finding, who, op, ref) => `${who} sends ${op}, which ${ref} ${plural(ref) ? "do" : "does"} not list.`,
  "deprecated-still-shipped": (_finding, who, op, ref) => {
    const source = ref === "the reference" ? "the API" : ref;
    return `${who} still calls ${op}, which ${source} ${plural(source) ? "mark" : "marks"} as deprecated.`;
  },
  "release-lag": (_finding, who) => `${who} has code changes that are not in a published release yet.`,
  "registry-vs-repo-mismatch": (_finding, who) => `${who} names a version in its repository that differs from the version on the registry.`,
  "dead-package-pointer": (_finding, who) => `The package of ${who} names a source repository that does not answer.`,
  "mcp-tool-stale": (_finding, who, op, ref) => `${who} has a hand-built command or tool for ${op} that differs from ${ref}.`,
  "types-differ": (finding, who, op) => {
    const names = namedParts(finding.finding);
    return `${who} names a response field${finding.finding.operationKey ? ` of ${op}` : ""} differently from a sibling SDK${names.length ? ` (${listed(names)})` : ""}.`;
  },
  "params-differ": (finding, who, op, ref) => {
    const names = namedParts(finding.finding);
    return `For ${op}, ${who} sends parameters that differ from ${ref}${names.length ? ` (${listedUpTo(names, 4)})` : ""}.`;
  },
};

/** The one sentence a judged finding shows. Built from structured fields only; the producer's claim is in the JSON. */
export function findingSentence(finding: JudgedFinding): string {
  const kernel = finding.finding;
  const who = surfaceName(finding.surface);
  return sentenceStart(KIND_SENTENCES[finding.kind](finding, who, operationOf(kernel), referenceName(kernel)), who);
}

/** A head that stands for others: "This difference stands for 12 more of the same cause." */
export function causeLine(members: number): string {
  return `This difference stands for ${counted(members, "more finding", "more findings")} with the same cause; each is in the JSON report.`;
}

const ROLE_PHRASES: Readonly<Record<string, (surface: string) => string>> = {
  sdk: (surface) => `The SDK ${surface}`,
  "sdk-generator-input": (surface) => `The API description ${surface} is generated from`,
  docs: () => "The docs",
  cli: (surface) => `The CLI ${surface}`,
  mcp: (surface) => `The MCP server ${surface}`,
  spec: () => "The spec",
};

/** Which artifact is behind, in words a person can check against the two links. */
export function staleSentence(artifact: StaleArtifact): string {
  const surface = surfaceName(artifact.surface);
  const role = ROLE_PHRASES[artifact.role]?.(surface) ?? `The artifact ${surface}`;
  const what = cleanQuote(artifact.what);
  const against = cleanQuote(artifact.against.what);
  return `${role} is behind${what ? `: ${what}` : ""}.${against ? ` The newer side: ${against}.` : ""}`;
}

// ------------------------------------------------------------------------------------------------
// Not judged: one sentence per code. `side` splits them into three blocks on the page.
// ------------------------------------------------------------------------------------------------

export const SIDE_TITLES: Readonly<Record<NotJudged["side"], string>> = Object.freeze({
  source: "Because of how the source is built",
  reader: "Because of a limit of our reader",
  input: "Because an input was missing",
});

const NOT_JUDGED_SENTENCES: Readonly<Record<NotJudgedCode, (who: string) => string>> = {
  "generic-client": (who) => `${who} is a generic HTTP client: it sends whatever path it is given, so no operation can be matched to it.`,
  graphql: (who) => `${who} sends its requests to one GraphQL endpoint, so there are no REST operations to compare.`,
  "binary-distribution": (who) => `${who} ships compiled files only, so there is no source to read.`,
  "no-source-in-repo": (who) => `The repository of ${who} holds no SDK source (docs, examples or a pointer to another repository).`,
  "dynamic-dispatch": (who) => `${who} builds its routes at run time, so they cannot be read from the source.`,
  "build-time-generated": (who) => `${who} generates its route code at build time and does not keep it in the repository.`,
  "unsupported-language": (who) => `Our reader does not read the language of ${who} yet.`,
  "call-style-unread": (who) => `${who} sends requests in a way our reader resolves too rarely to judge it.`,
  "no-http-sites": (who) => `Our reader found no code in ${who} that sends a request.`,
  timeout: (who) => `Reading ${who} took longer than the time allowed.`,
  "reader-failed": (who) => `Our reader stopped while reading ${who}.`,
  "upstream-absent": (who) => `The layer that answers this for ${who} is not built yet, or gave nothing it could read.`,
  budget: (who) => `The run reached its time or request budget before it read ${who}.`,
  "no-reference": (who) => `There was nothing to compare ${who} with: no spec, no docs that could be read, and fewer than two SDKs that could.`,
  "reference-too-thin": (who) => `The docs or the other SDKs cover too few operations to compare ${who} with.`,
  "needs-sandbox": (who) => `Checking ${who} needs a sandbox URL or a key, and none was given.`,
  "offline-miss": (who) => `The run was offline and the recorded data holds nothing for ${who}.`,
};

/** The sentence of one row, with the producer's detail when it can be quoted. */
export function notJudgedSentence(row: NotJudged): string {
  const who = row.surface ? surfaceName(row.surface) : row.family ? `the ${row.family} API` : "this API";
  const detail = cleanQuote(row.detail);
  return `${sentenceStart(NOT_JUDGED_SENTENCES[row.code](who), row.surface ? who : "")}${detail ? ` (${detail})` : ""}`;
}

// ------------------------------------------------------------------------------------------------
// Omission: an operation left out on purpose is a fact row, never drift.
// ------------------------------------------------------------------------------------------------

/** The two fact groups the omission rows go under on the page. */
export const OMISSION_GROUPS = Object.freeze({
  inNoSdk: "In the reference, in no SDK",
  onPurpose: "Left out on purpose",
});

const OMISSION_SENTENCES: Readonly<Record<OmissionReason, string>> = {
  "absent-in-all-siblings": "Every SDK of this API was read, and none of them sends it, so it is listed as a gap of all of them, not of one SDK.",
  "marked-internal": "The spec marks it as internal.",
  "marked-beta-or-preview": "The spec marks it as beta or preview.",
  "deprecated-in-reference": "The reference marks it as deprecated.",
  "absent-from-answer-key": "The SDK's own list of operations leaves it out, no other SDK of this API sends it, and no newer input is known.",
  "owner-annotation": "The owner's annotation file says it is left out on purpose.",
};

export function omissionSentence(ruling: OmissionRuling): string {
  const detail = cleanQuote(ruling.detail);
  return `${OMISSION_SENTENCES[ruling.reason]}${detail ? ` (${detail})` : ""}`;
}

/** One omission row of the facts table: which operation, on which surface, and why it is not drift. */
export function omittedLine(finding: JudgedFinding): string {
  const head = `${surfaceName(finding.surface)} does not send ${operationOf(finding.finding)}.`;
  return finding.omission ? `${head} ${omissionSentence(finding.omission)}` : head;
}

/** Which of the two groups an omission reason goes under. */
export function omissionGroup(reason: OmissionReason): keyof typeof OMISSION_GROUPS {
  return reason === "absent-in-all-siblings" ? "inNoSdk" : "onPurpose";
}

// ------------------------------------------------------------------------------------------------
// Precision, proof and fix lines, printed next to every shown finding.
// ------------------------------------------------------------------------------------------------

const CLASS_NAMES: Readonly<Record<EvidenceClass, string>> = {
  "executed-wire": "seen on the wire",
  "executed-result": "seen when code ran",
  compiled: "from a compiler",
  "artifact-diff": "from two artifacts",
  "registry-fact": "from a registry",
  "static-resolved": "read from source, value followed",
  "absence-proof": "searched for in all the readable source",
  "static-lexical": "matched in source text",
  declared: "from a document",
  inferred: "inferred",
};

export function evidenceClassName(evidenceClass: EvidenceClass): string {
  return CLASS_NAMES[evidenceClass];
}

/** The measured precision next to a shown finding: the count it rests on, never a bare percentage. */
export function precisionLine(precision: NonNullable<JudgedFinding["precision"]> | undefined): string {
  if (!precision) return "Measured precision: none recorded.";
  return `Measured on ${counted(precision.n, "labeled finding")} of this kind (${evidenceClassName(precision.evidenceClass)}): ${precision.defect} were real differences, lower bound ${precision.lowerBound.toFixed(2)}.`;
}

/** What the proof of a generated test says. */
export function proofLine(proof: TestProof): string {
  const where = proof.where === "host" ? "on this machine" : "in a container with no network";
  const pkg = proof.package ? `${proof.package.name} ${proof.package.version}` : "the published version";
  switch (proof.state) {
    case "not-run":
      return "Not yet run against the published version (run with --prove).";
    case "failed-as-expected":
      return `Run against ${pkg} ${where}: the test does not pass, as the finding says it would not.`;
    case "passed-unexpectedly":
      return `Run against ${pkg} ${where}: the test passes, so the finding is hidden as contradicted by running it.`;
    case "errored": {
      const why = cleanQuote(proof.error);
      return `Could not be run against ${pkg}${why ? ` (${why})` : ""}; the test file is kept in the fix folder.`;
    }
  }
}

/** The fix of a shown finding as lines: what to run or open. */
export function fixLines(plan: FixPlan): string[] {
  switch (plan.kind) {
    case "regeneratePr":
      return [`Regenerate ${plan.target}: ${plan.command}`, ...(cleanQuote(plan.note) ? [cleanQuote(plan.note)!] : [])];
    case "failingTest":
      return [`A test that does not pass while the difference stands: ${plan.file} (${plan.shape === "call" ? "calls the method" : "looks for the method"}). Run: ${plan.runsWith}`, proofLine(plan.proof)];
    case "wireRepro":
      return [`Request the reference expects: ${plan.curl}`, `Check that exits 1 while the difference stands: ${plan.check}`];
    case "edit":
      return [`A text edit to ${plan.file}, lines ${plan.start} to ${plan.end}.`];
    case "none": {
      const why = cleanQuote(plan.why);
      return [`No fix is planned${why ? `: ${why}` : "."}`];
    }
  }
}

/** The fix kind in a few words, for the dashboard and the view. */
export const FIX_KIND_NAMES: Readonly<Record<FixPlan["kind"], string>> = Object.freeze({
  regeneratePr: "regenerate the kit",
  failingTest: "add a test",
  wireRepro: "a request to check",
  edit: "a text edit",
  none: "no fix planned",
});

// ------------------------------------------------------------------------------------------------
// The story: five fixed templates (design 4.12). Every number is a count the caller computed from the report.
// ------------------------------------------------------------------------------------------------

/** 1: an input-lag head. */
export function storyInputLag(input: { sdks: number; same: number; surface: string; what?: string; lacks: number }): string {
  const what = cleanQuote(input.what);
  const same = `${input.same} ${input.same === 1 ? "is" : "are"} generated from the same description of the API`;
  const lacks = input.lacks ? `, and lacks ${counted(input.lacks, "operation")} the others have` : "";
  return `Of ${counted(input.sdks, "SDK")}, ${same}. ${surfaceName(input.surface)} is generated from an older one${what ? ` (${what})` : ""}${lacks}.`;
}

/** 2: a deprecation with callers. Written so it holds with no spec: the docs or the live API may be the source. */
export function storyDeprecation(input: { source: "spec" | "docs" | "api" | "reference"; operations: string[]; callers: number; sdks: number }): string {
  const source = input.source === "spec" ? "The spec" : input.source === "docs" ? "The docs" : input.source === "api" ? "The live API" : "The reference";
  const marks = input.source === "docs" ? "mark" : "marks";
  return `${source} ${marks} ${counted(input.operations.length, "operation")} as deprecated, and ${input.callers} of ${counted(input.sdks, "SDK")} ${input.callers === 1 ? "still calls" : "still call"} ${input.operations.length === 1 ? "it" : "them"}: ${listedUpTo(input.operations, 3)}.`;
}

/** 3: shown findings, with the surface that holds the most. */
export function storyConcentrated(input: { shown: number; surfaces: number; top: string; inTop: number }): string {
  const head = `We found ${counted(input.shown, "difference")} we can state with measured confidence`;
  if (input.surfaces === 1) return `${head}, ${input.shown === 1 ? "in" : "all in"} ${surfaceName(input.top)}.`;
  return `${head}, across ${counted(input.surfaces, "surface")}; ${surfaceName(input.top)} holds ${input.inTop} of them.`;
}

/** What a run that holds candidates back says about them: they exist, and the report does not say the surfaces agree. */
function heldBackSentence(held: number): string {
  return `${counted(held, "candidate difference")} ${held === 1 ? "is" : "are"} held back, because ${held === 1 ? "its kind is" : "their kinds are"} not measured well enough yet or the evidence could not be opened; each is in report.json with the reason, so this report does not say the surfaces agree.`;
}

/** 4: nothing shown, and at least 60 percent of the checks measured. `held` counts the candidates the show rule or the evidence check held back. */
export function storyNothingShown(input: { operations: number; sdks: number; held: number }): string {
  const head = `We compared ${counted(input.operations, "operation")} across ${counted(input.sdks, "SDK")} and found no difference we can state with measured confidence.`;
  return input.held ? `${head} ${heldBackSentence(input.held)}` : head;
}

/** 5: too little could be read or measured. Never says "no difference" for a run that held candidates back or left a source unread. */
export function storyTooLittle(input: { read: number; sources: number; held: number }): string {
  if (input.held) return `We could read ${input.read} of ${counted(input.sources, "source")}, and none of what was found is shown. ${heldBackSentence(input.held)}`;
  if (input.read < input.sources) return `We could read ${input.read} of ${counted(input.sources, "source")}, so this report states no difference. The section on what could not be read says why for each one.`;
  return `We read ${input.read} of ${counted(input.sources, "source")} and found no candidate difference, but too few checks could be measured to say the surfaces agree.`;
}

// ------------------------------------------------------------------------------------------------
// Page labels, the method page's fixed lines, and the dashboard.
// ------------------------------------------------------------------------------------------------

export const JUDGED_LABELS = Object.freeze({
  privateBanner: "Private report. Made for its owner; not for publication. Every difference below names its evidence and how often this kind of finding was right when checked by hand.",
  eyebrow: "Lockstep judged report",
  input: "Input",
  scanned: "Scanned",
  version: "Lockstep",
  judgeVersion: "Judge version",
  scoreAlgorithm: "Score algorithm",
  measured: "Checks measured",
  complete: "Complete",
  repositories: "Repositories read, at commit",
  references: "Compared with",
  score: "Score",
  noScore: "No score",
  story: "In short",
  found: "What was found",
  facts: "Facts",
  topFixes: "Differences, and how to fix each",
  noShown: "No difference clears the measured bar in this report.",
  notRead: "What could not be read",
  nothing: "Nothing.",
  notYetReliable: "Not yet reliable",
  notYetReliableIntro: "These findings are not shown: their kind is not measured well enough yet, or their evidence could not be opened. They are in the JSON report with the reason.",
  hiddenCount: "held back in this report",
  matrix: "Operations by surface",
  matrixSummary: "Show the table",
  present: "sends",
  lacks: "lacks",
  notConfirmed: "not confirmed",
  method: "How this report was made",
  probes: "Questions asked",
  ran: "asked",
  notRan: "not asked",
  showRule: "When a finding is shown",
  omissionRule: "When a missing operation is not counted",
  scoreRule: "The score",
  notReadRule: "What could not be read",
  limits: "Limits",
  corrections: "Corrections",
  noCorrections: "No correction has been made to reports of this org.",
  footer: "Report data",
  generated: "Generated",
  digest: "Digest",
  evidence: "Evidence",
  fix: "Fix",
  behind: "Behind",
  severity: "Severity",
  yes: "yes",
  no: "no",
});

/** The headline of a not-yet-reliable kind: what it has and what it needs. */
export function notYetReliableLine(kind: JudgedKind, need: string, hidden: number): string {
  const why = cleanQuote(need);
  return `${JUDGED_KIND_TITLES[kind]}: ${counted(hidden, "finding")} ${JUDGED_LABELS.hiddenCount}.${why ? ` Needs ${why}.` : ""}`;
}

/** The line of a kind whose findings were held back because a side's evidence could not be opened at a file and line. */
export function evidenceHeldLine(kind: JudgedKind, hidden: number): string {
  return `${JUDGED_KIND_TITLES[kind]}: ${counted(hidden, "finding")} ${JUDGED_LABELS.hiddenCount}, because a side's evidence could not be opened at a file and line that carry the route.`;
}

export function measuredLine(share: number): string {
  return `${Math.round(share * 100)} percent of the check weight`;
}

export function scoreLine(value: number | null, share: number, nullBecause: string | undefined): string {
  if (value === null) return `${JUDGED_LABELS.noScore}: ${cleanQuote(nullBecause) ?? "too little could be measured"}.`;
  return `${value.toFixed(1)} of 100, based on ${measuredLine(share)}.`;
}

/** The run's status line. `judged` of `sources` were read and judged; a run that finished may still have left some unjudged. */
export function completeLine(complete: boolean, stoppedBy: string | undefined, counts?: { judged: number; sources: number }): string {
  if (!complete) return `The run stopped early (${stoppedBy ?? "incomplete"}); this report is partial.`;
  if (counts && counts.judged < counts.sources) return `The run finished, and ${counts.judged} of ${counted(counts.sources, "source")} could be read and judged; the section on what could not be read says why for each other one.`;
  return "Every source the run chose was read and judged.";
}

/** The method page's rule lines. Numbers are passed in from the ledger and the score so they cannot drift. */
export function showRuleLines(rules: { high: { minLabels: number; minPoint?: number; minLower: number }; medium: { minLabels: number; minLower: number } }, own: { minLabels: number; minShare: number }): string[] {
  return [
    "A finding is shown only when its kind was measured: a sample of findings of that kind was checked by hand, and enough of them were real differences.",
    `Shown at high: at least ${rules.high.minLabels} checked findings of the kind, at least ${Math.round((rules.high.minPoint ?? 0) * 100)} percent real, and a lower bound of at least ${rules.high.minLower.toFixed(2)}.`,
    `Shown at medium: at least ${rules.medium.minLabels} checked findings and a lower bound of at least ${rules.medium.minLower.toFixed(2)}. A kind that meets only this bar is shown at medium even when its producer said high.`,
    "Checks made with weaker evidence count toward a stronger class only from below: a finding read from source text never borrows the record of findings seen on the wire.",
    `When the class asked for holds ${own.minLabels} or more checked findings of its own and fewer than ${Math.round(own.minShare * 100)} percent were real, the kind is not shown at that class.`,
    "A kind below the bar is listed under \"not yet reliable\" with what it needs. No setting shows it on this page; the JSON report keeps every finding with the reason it was held back.",
  ];
}

export const OMISSION_RULE_LINES: readonly string[] = [
  "An operation an SDK does not send is not counted as a difference when the spec marks it internal, beta or preview, or deprecated; when every SDK of the API was read and none sends it; when the SDK's own list of operations leaves it out, no other SDK sends it and no newer input is known; or when the owner's annotation file says so.",
  "Each such operation never reaches the score. It is listed under the facts with the reason only when a missing operation of that kind clears the bar for being shown; otherwise it is held back like any other finding, with the reason in the JSON report.",
];

export const SCORE_RULE_LINES: readonly string[] = [
  "The score is a weighted share of thirteen checks that pass. A check that could not be measured leaves the score and is counted in the measured share.",
  "There is no score when less than 60 percent of the check weight could be measured. There is never a letter grade or a band.",
  "The score is always in the JSON report. It is printed on this page only when the report is made with --show-score.",
];

export const NOT_READ_LINES: readonly string[] = [
  `"${SIDE_TITLES.source}": the source is a generic client, GraphQL, compiled, or builds its routes at run time. Reading it better would not help.`,
  `"${SIDE_TITLES.reader}": the source can be read in principle, and our reader could not. These are limits of Lockstep.`,
  `"${SIDE_TITLES.input}": a spec, readable docs, a sandbox URL or recorded data was missing. Giving it makes the check possible.`,
];

export const LIMIT_LINES: readonly string[] = [
  "No language model is used to find, judge, word, score or plan anything in this report.",
  "Generated tests run against a published SDK only with --prove, inside a container with no network.",
  "No request is sent to the API without --probe or a sandbox URL typed by the person who ran the report.",
  "This page is private and marked noindex. Nothing in it was sent to anyone.",
];

/** Why a probe was not asked, when the caller gave no reason. */
export const PROBE_NOT_RUN = "not asked in this run";

export const DASHBOARD_TITLES = Object.freeze({
  title: "Lockstep dashboard",
  intro: "Tick a box and the next run acts on it. This issue is rewritten on every run; the state at the top keeps what was ticked.",
  sections: {
    broken: "Confirmed by running the SDK",
    drifting: "Differences found",
    "pending-approval": "Fixes ready for approval",
    "open-fixes": "Fixes open",
    "hand-edited": "Generated files edited by hand",
    "cannot-judge": "Could not be read",
    healthy: "No difference found",
  },
  commands: {
    "approve-fix": "approve the fix",
    "rerun-live": "run again against the sandbox",
    "ignore-finding": "ignore this finding",
  },
  more: (count: number): string => `${counted(count, "more item")} of this section ${count === 1 ? "is" : "are"} in report.json.`,
  report: "Report",
  durable: "An ignore made here lives in this issue only. To keep it in every report, add this to .lockstep/annotations.yml:",
});

export function healthyLine(input: { family: string; sdks: number; operations: number }): string {
  return `${input.family ? `The ${input.family} API` : "The API"}: 0 differences across ${counted(input.sdks, "SDK")}, ${counted(input.operations, "operation")} compared.`;
}

export function openFixLine(input: { title: string; repo: string; number: number; ageDays?: number }): string {
  return `${input.repo}#${input.number}: ${input.title}${input.ageDays !== undefined ? ` (open ${counted(input.ageDays, "day")})` : ""}`;
}

export function handEditedLine(input: { surface: string; files: number }): string {
  return `${surfaceName(input.surface)}: ${counted(input.files, "generated file")} edited by hand since the last generation.`;
}

/** One kernel evidence item as text: "src/orders.ts:42" or the excerpt. */
export function evidenceText(row: Evidence): string {
  if (row.file) return `${row.file}${row.line ? `:${row.line}` : ""}`;
  return cleanQuote(row.excerpt) ?? row.source;
}

// ------------------------------------------------------------------------------------------------
// The fleet view's summary and notes (lockstep.fleet/v1).
// ------------------------------------------------------------------------------------------------

/**
 * The view's one-line reason. `held` counts every hidden candidate; `heldBack` those the show rule or the evidence check
 * held back (not the user's baseline or floor): with nothing shown they keep the run from saying the surfaces agree.
 */
export function verdictReason(input: { verdict: "no-drift" | "drift" | "cannot-judge"; complete: boolean; stoppedBy?: string; shown: number; high: number; held: number; heldBack?: number; unread?: readonly string[] }): string {
  if (input.verdict === "cannot-judge" && !input.complete) return `The run stopped early (${input.stoppedBy ?? "incomplete"}); the report is partial.`;
  if (input.verdict === "cannot-judge" && input.unread?.length) return `No difference clears the measured bar, but ${listed(input.unread.map(surfaceName))} could not be judged, so the run cannot say the surfaces agree. Fix or drop ${input.unread.length === 1 ? "that source" : "those sources"} and run again.`;
  if (input.verdict === "cannot-judge" && input.heldBack) return `No difference clears the measured bar, but ${heldBackSentence(input.heldBack)}`;
  if (input.verdict === "cannot-judge") return "No surface could be read and compared with a reference.";
  if (input.verdict === "drift") return `${counted(input.shown, "difference")} can be stated with measured confidence; ${input.high} at high.`;
  return `No difference clears the measured bar; ${counted(input.held, "candidate")} ${input.held === 1 ? "is" : "are"} held back with the reason in report.json.`;
}

export const VIEW_NOTES: readonly string[] = [
  "Only findings that clear the measured bar are listed here. Hidden findings and fact rows are in report.json, each with the reason.",
];
