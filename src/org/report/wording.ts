/**
 * Every sentence the org report shows, in one file, so the founder can read all of it in one sitting before a
 * report goes to anyone (design-pr2.md decisions 6 and 7). A sentence states what two files or answers say. It
 * never says who is right, and never uses a word in FORBIDDEN_WORDS: test/org-report.test.ts checks every
 * template against that list.
 *
 * To change the wording, change it here and nowhere else.
 */
import type { FactDetail, FactKind, NotCompared, NotComparedReason, OrgFact } from "../facts.js";
import type { PackageRef, PackageSystem, ProbeObservation } from "../types.js";

/** Judgment words. No sentence of the report may hold one, whole or as the start of a longer word. */
export const FORBIDDEN_WORDS: readonly string[] = ["stale", "broken", "bug", "wrong", "outdated", "neglected", "abandoned", "bad", "poor", "fail"];

const FORBIDDEN_RE = new RegExp(`\\b(${FORBIDDEN_WORDS.join("|")})`, "i");

/** The forbidden word a text holds, if any. */
export function forbiddenWordIn(text: string): string | undefined {
  return FORBIDDEN_RE.exec(text)?.[1]?.toLowerCase();
}

/** Text from outside (an error message, a README line) only when it holds no judgment word; else a neutral pointer. */
function quoted(text: string | undefined, fallback = "see the JSON report"): string {
  return cleanQuote(text) ?? fallback;
}

/** The text as it may be quoted, or undefined when it is empty or holds a judgment word. */
function cleanQuote(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 200);
  return clean && !forbiddenWordIn(clean) ? clean : undefined;
}

/** What this report does not contain. Fixed sentences, shown in every report. */
export const REPORT_NOTES: readonly string[] = [
  "No source code was read for call sites. An operation an SDK does not list in its answer key may still be callable through it.",
  "A difference between two surfaces is a statement about two files. It does not say which one is right.",
  "Registry data comes from deps.dev and the registries' own APIs and may be up to a day behind.",
  "A count is a count of what a file lists, not of what the API serves.",
  "There is no score and no verdict here. Every fact has two links: open both to check it.",
  "A repository that was left out is listed with the reason. Leaving it out says nothing about it.",
];

export const SECTION_TITLES = {
  found: "What was found",
  facts: "Facts",
  notCompared: "What was not compared, and why",
  notes: "What this report is not",
  footer: "How this report was made",
  check: "Check it yourself",
  skipped: "Repositories left out",
} as const;

/** Labels and fixed lines of the HTML and text reports. */
export const LABELS = {
  eyebrow: "Lockstep facts report",
  scanned: "Scanned",
  input: "Input",
  version: "Lockstep",
  logins: "GitHub logins, and how each was found",
  family: "API",
  specs: "Specs found in the org",
  columns: ["Surface", "Kind", "Language", "Repository at commit", "Package", "Default version", "Published", "How it is built", "Provenance"],
  noPackage: "none matched",
  noFacts: "No fact was found among the surfaces that were read.",
  noSurfaces: "No SDK, CLI or MCP server was found in the repositories that were read.",
  nothingSkipped: "Every compared pair was compared.",
  limits: "Requests",
  command: "Command",
  generated: "Generated",
  curl: "Run",
} as const;

export function hiddenFactsLine(count: number): string {
  return `${counted(count, "more fact")} ${count === 1 ? "is" : "are"} in the JSON report, held back by a show rule (each says why).`;
}

export function skippedSummary(count: number): string {
  return `${counted(count, "repository", "repositories")} left out, with the reason`;
}

export function limitsLine(limits: { restCalls: number; rawFetches: number; registryCalls: number; gitFetches: number; wallMs: number; offline: boolean }): string {
  if (limits.offline) return "Read from a recorded fact store, with no network.";
  return `${counted(limits.restCalls, "GitHub REST call")}, ${counted(limits.rawFetches, "raw file read")}, ${counted(limits.registryCalls, "registry call")}, ${counted(limits.gitFetches, "git fetch", "git fetches")}, ${(limits.wallMs / 1000).toFixed(1)} s.`;
}

/** One heading per fact kind, for grouping. */
export const KIND_TITLES: Record<FactKind, string> = {
  "api-version-lag": "API version differs between surfaces",
  "generator-input-lag": "Generator inputs differ between surfaces",
  "manifest-endpoint-gap": "Operations one answer key lists and another does not",
  "release-lag": "Time and commits since the last release",
  "registry-vs-repo-mismatch": "Version in the repository and on the registry",
  "dead-package-pointer": "Package points to a repository that answers 404",
  "deprecated-or-archived-still-installable": "Archived or deprecated, still installable",
  "surface-pins-old-sdk": "A CLI or MCP server and the company's own SDK version",
  "endpoint-deprecated-live": "The live API answers with a deprecation signal",
};

const REGISTRY_NAMES: Record<PackageSystem, string> = { npm: "npm", pypi: "PyPI", go: "the Go module proxy", maven: "Maven Central", rubygems: "RubyGems", nuget: "NuGet", packagist: "Packagist" };

const FIELD_NAMES: Record<"specHash" | "endpointCount" | "specVersion", string> = { specHash: "spec hashes", endpointCount: "endpoint counts", specVersion: "spec versions" };

const SIGNAL_NAMES: Record<NonNullable<ProbeObservation["signal"]>, string> = {
  "deprecation-header": "a Deprecation header",
  "sunset-header": "a Sunset header",
  "link-rel": "a Link header that names a deprecation, sunset or successor",
  "body-text": "a body that says",
};

function pkg(ref: PackageRef): string {
  return `${ref.name}`;
}

function day(iso: string | undefined): string {
  return iso ? iso.slice(0, 10) : "an unknown date";
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function counted(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The one sentence a fact shows. Built from the detail only, so the claim and the report never disagree. */
export function detailSentence(detail: FactDetail): string {
  switch (detail.kind) {
    case "api-version-lag": {
      const own = detail.values.find((row) => row.surface === detail.surface);
      const holders = detail.values.filter((row) => row.apiVersion === detail.newest).map((row) => row.surface);
      return `${detail.surface} targets API version ${own?.apiVersion ?? "?"}${detail.scope ? ` of ${detail.scope}` : ""}, and ${list(holders)} ${holders.length === 1 ? "targets" : "target"} ${detail.newest}.`;
    }
    case "generator-input-lag":
      return `The ${detail.generator} answer keys of ${counted(detail.values.length, "surface")} record different ${FIELD_NAMES[detail.field]}${detail.scope ? ` for ${detail.scope}` : ""}: ${list(detail.values.map((row) => `${row.surface} has ${detail.field === "specHash" ? row.value.slice(0, 12) : row.value}`))}.`;
    case "manifest-endpoint-gap": {
      const groups = detail.byPrefix.slice(0, 4).map((row) => `${row.count} under ${row.prefix}`);
      const more = detail.byPrefix.length > 4 ? ` and ${counted(detail.byPrefix.length - 4, "more prefix", "more prefixes")}` : "";
      return `${detail.has} lists ${counted(detail.count, "operation")} in ${detail.hasFile} that ${detail.lacks} does not list in ${detail.lacksFile} (${groups.join(", ")}${more}).`;
    }
    case "release-lag": {
      const head = `${pkg(detail.package)} ${detail.version} on ${REGISTRY_NAMES[detail.package.system]} was published on ${day(detail.publishedAt)}, ${counted(detail.ageDays, "day")} before this scan`;
      if (detail.tagSkipped) return `${head}. ${detail.surface} has the tag ${detail.tagSkipped}, but the repository publishes more than one package and the tag names only the version, so it was not taken as this release and commits since were not counted.`;
      if (detail.codeCommitsSince === undefined) return `${head}. No release tag for it was found in ${detail.surface}, so commits since were not counted.`;
      if (detail.commitsListed !== undefined) return `${head}, and ${detail.surface} has at least ${counted(detail.codeCommitsSince, "commit")} that change code after tag ${detail.tag ?? detail.version} (counted among the newest ${detail.commitsListed} commits after it).`;
      return `${head}, and ${detail.surface} has ${counted(detail.codeCommitsSince, "commit")} that change code after tag ${detail.tag ?? detail.version}${detail.oldestCodeCommitAt ? `, the oldest from ${day(detail.oldestCodeCommitAt)}` : ""}.`;
    }
    case "registry-vs-repo-mismatch":
      return `${detail.surface} declares version ${detail.declared} in ${detail.manifest} on its default branch, and the default version of ${pkg(detail.package)} on ${REGISTRY_NAMES[detail.package.system]} is ${detail.published}.`;
    case "dead-package-pointer":
      return `${pkg(detail.package)} ${detail.version} on ${REGISTRY_NAMES[detail.package.system]} names ${detail.pointsTo} as its source repository, and that page answers ${detail.status} to a reader who is not signed in.`;
    case "deprecated-or-archived-still-installable": {
      // The quote is the line, or only the part that says it when the rest of the line holds a judgment word; a
      // quote is never made up ("deprecated" is not quoted from a line that says "no longer supported").
      const said = cleanQuote(detail.stateText) ?? cleanQuote(detail.statePhrase);
      const where = detail.stateFrom === "description" ? `The GitHub description of ${detail.repo}` : `The README of ${detail.repo}`;
      const line = detail.stateFrom === "readme" && detail.stateLine ? ` (line ${detail.stateLine})` : "";
      const state =
        detail.stateFrom === "archive-flag"
          ? `${detail.repo} is archived on GitHub`
          : said
            ? `${where} says "${said}"${line}`
            : `${where} has a deprecation notice${line}; its text is in the JSON report`;
      return `${state}, and ${pkg(detail.package)} ${detail.version} is the default version on ${REGISTRY_NAMES[detail.package.system]} with no deprecation mark.`;
    }
    case "surface-pins-old-sdk":
      return `${detail.surface} declares ${pkg(detail.sdk)} ${detail.range} in ${detail.manifest}; the lowest version that allows is ${detail.pinned}${detail.pinnedAt ? ` (published ${day(detail.pinnedAt)})` : ""}, and the default version of ${pkg(detail.sdk)} on ${REGISTRY_NAMES[detail.sdk.system]} is ${detail.latest}${detail.latestAt ? ` (published ${day(detail.latestAt)})` : ""}.`;
    case "endpoint-deprecated-live": {
      const header = quoted(detail.text, "");
      const said = detail.signal === "body-text" ? `${SIGNAL_NAMES[detail.signal]} "${quoted(detail.text, "deprecated")}"` : `${SIGNAL_NAMES[detail.signal]}${header ? ` (${header})` : ""}`;
      const replacement = detail.replacement ? ` The answer points to ${quoted(detail.replacement, "another endpoint")}.` : "";
      return `${detail.operationKey} sent without credentials to ${detail.url} answered ${detail.status} with ${said}.${replacement}`;
    }
  }
}

export function factSentence(fact: OrgFact): string {
  return detailSentence(fact.detail);
}

const WHAT_NAMES: Record<FactKind, string> = {
  "api-version-lag": "API versions",
  "generator-input-lag": "generator inputs",
  "manifest-endpoint-gap": "operation lists",
  "release-lag": "the release",
  "registry-vs-repo-mismatch": "the declared and published versions",
  "dead-package-pointer": "the package's source repository",
  "deprecated-or-archived-still-installable": "the registry state",
  "surface-pins-old-sdk": "the SDK version",
  "endpoint-deprecated-live": "live deprecation signals",
};

const REASON_SENTENCES: Record<NotComparedReason, (row: NotCompared, who: string, detail: string) => string> = {
  "single-surface": (_row, who) => `${who} is the only surface of its API, so no two surfaces were compared.`,
  "no-answer-key": (row, who, detail) => `${WHAT_NAMES[row.what]} of ${who} were not compared: ${detail}.`,
  "different-generators": (row, who, detail) => `${WHAT_NAMES[row.what]} of ${who} were not compared, because they are built with different generators (${detail}).`,
  "different-scope": (row, who, detail) =>
    row.what === "manifest-endpoint-gap" ? `${WHAT_NAMES[row.what]} of ${who} were not compared, because they look like different parts of the API: ${detail}.` : `${WHAT_NAMES[row.what]} of ${who} were not compared: ${detail}.`,
  "prefix-unresolved": (row, who, detail) => `${WHAT_NAMES[row.what]} of ${who} were not compared, because the paths sit under different prefixes: ${detail}.`,
  "manifest-unreadable": (_row, who, detail) => `An answer key of ${who} could not be read (${detail}).`,
  "package-unresolved": (_row, who, detail) => `No published package was matched for ${who} (${detail}), so its release was not compared.`,
  "registry-unknown": (row, who, detail) => `The registry gave no clear answer for ${who} (${detail}), so ${WHAT_NAMES[row.what]} was not compared.`,
  budget: (_row, _who, detail) => `The run did not read everything (${detail}). Facts about what was not read are not in this report.`,
  "no-base-url": () => "The probe did not run: no API base URL was found in a spec or in two READMEs. Pass --api-base-url to set one.",
  "probe-off": () => "No request was sent to the live API. The probe runs only with --probe.",
};

export function notComparedSentence(row: NotCompared): string {
  const who = row.surfaces.length ? list(row.surfaces) : "this org";
  const sentence = REASON_SENTENCES[row.reason](row, who, quoted(row.detail));
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}

/** Header lines. */
export function completeLine(complete: boolean, stoppedBy: string | undefined, networkErrors?: number): string {
  if (complete) return "The run read every repository it chose.";
  if (stoppedBy || !networkErrors) return `The run stopped early (${stoppedBy ?? "incomplete"}); this report is partial.`;
  return `${networkLine(networkErrors)}; this report is partial.`;
}

/** "2 repositories could not be read because of a network error": the run went on, and a second run may read them. */
export function networkLine(networkErrors: number): string {
  return `${counted(networkErrors, "repository", "repositories")} could not be read because of a network error`;
}

export function probeLine(probe: { sent: number; baseUrl: string; stoppedBy?: string } | undefined): string {
  return probe
    ? `The probe sent ${counted(probe.sent, "GET request")} without credentials to ${probe.baseUrl}${probe.stoppedBy ? ` and stopped (${probe.stoppedBy})` : ""}.`
    : "No request was sent to the company's API.";
}

/** "jotform: GitHub organization named jotform" from a resolution step. */
export function loginLine(row: { login: string; how: string; url?: string }): string {
  return `${row.login}: ${quoted(row.how, "found")}${row.url ? ` (${row.url})` : ""}`;
}

export function provenanceWord(provenance: string): string {
  return provenance.replace(/-/g, " ");
}

export function generatorWord(generator: { generator: string; confidence: string; version?: string }): string {
  if (generator.generator === "none") return "no generator marker";
  if (generator.generator === "unknown") return "not determined";
  return `${generator.generator}${generator.version ? ` ${generator.version}` : ""}${generator.confidence === "likely" ? " (from headers)" : ""}`;
}

export function skippedLine(row: { repo: string; reason: string; detail?: string }): string {
  return `${row.repo}: ${row.reason.replace(/-/g, " ")}${row.detail ? ` (${quoted(row.detail, "")})` : ""}`.replace(/ \(\)$/, "");
}
