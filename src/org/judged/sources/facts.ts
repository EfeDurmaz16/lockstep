// PR 2's org facts to candidates, with the artifact that is behind named where one can be (design PR 10 section 1,
// stage J1). PR 2 already decided each fact and gave it two links; this adapter only picks the facts of one probe and
// one family, says which surface each is about, and asks the ledger at the kind's own ceiling: PR 2 writes every fact
// at severity info (a fact is not a judgment), and a judged kind such as api-version-lag would never clear the low
// floor at info. Severity is not part of a fingerprint, so labels and baselines keyed by PR 2's fingerprints still hold.
import { makeFinding, type Finding } from "../../../findings/index.js";
import type { OperationKey } from "../../../match/key.js";
import type { FactDetail, OrgFact } from "../../facts.js";
import type { ApiFamily } from "../../types.js";
import { judgedKindOf, kindRow } from "../kinds.js";
import type { SourceAdapter } from "../probes.js";
import type { Candidate, StaleArtifact } from "../types.js";

type Detail<K extends FactDetail["kind"]> = Extract<FactDetail, { kind: K }>;

function numberOf(value: string): number | undefined {
  const parsed = Number(value.replace(/[^0-9.]/g, ""));
  return Number.isFinite(parsed) && value.trim() !== "" ? parsed : undefined;
}

/** "2024-06-01", "v3.2.0", "1.14": compared part by part as numbers; text that is not a version compares as text. */
function compareVersions(a: string, b: string): number {
  const left = a.split(/[^0-9]+/).filter(Boolean).map(Number);
  const right = b.split(/[^0-9]+/).filter(Boolean).map(Number);
  if (!left.length || !right.length) return a < b ? -1 : a > b ? 1 : 0;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/**
 * The surface a generator-input-lag fact is about: the one built from the older input. An endpoint count is behind
 * when it is the smallest, a spec version when it is the lowest; a spec hash has no order, so the surface whose hash
 * differs from the one most surfaces share is taken (the first by id on a tie).
 */
function behindOf(detail: Detail<"generator-input-lag">): { surface: string; value: string; link: string } {
  const values = [...detail.values].sort((a, b) => (a.surface < b.surface ? -1 : a.surface > b.surface ? 1 : 0));
  if (detail.field === "endpointCount") {
    return values.reduce((low, row) => ((numberOf(row.value) ?? Infinity) < (numberOf(low.value) ?? Infinity) ? row : low), values[0]!);
  }
  if (detail.field === "specVersion") return values.reduce((low, row) => (compareVersions(row.value, low.value) < 0 ? row : low), values[0]!);
  const counts = new Map<string, number>();
  for (const row of values) counts.set(row.value, (counts.get(row.value) ?? 0) + 1);
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0];
  return values.find((row) => row.value !== common) ?? values[0]!;
}

/** The newest of a generator-input-lag fact's values: what the behind surface is behind of. */
function aheadOf(detail: Detail<"generator-input-lag">, behind: { surface: string }): { surface: string; value: string; link: string } {
  const others = detail.values.filter((row) => row.surface !== behind.surface);
  if (detail.field === "endpointCount") return others.reduce((high, row) => ((numberOf(row.value) ?? -1) > (numberOf(high.value) ?? -1) ? row : high), others[0]!);
  if (detail.field === "specVersion") return others.reduce((high, row) => (compareVersions(row.value, high.value) > 0 ? row : high), others[0]!);
  return others[0]!;
}

/** The surface a fact is about, or undefined for a fact this adapter does not turn into a candidate. */
export function factSurface(fact: OrgFact): string | undefined {
  const detail = fact.detail;
  switch (detail.kind) {
    case "generator-input-lag":
      return detail.values.length ? behindOf(detail).surface : undefined;
    case "manifest-endpoint-gap":
      return detail.lacks;
    case "endpoint-deprecated-live":
      // The live probe's adapter (J2) owns this kind; it names the calling surfaces itself.
      return undefined;
    default:
      return detail.surface;
  }
}

/** The family a fact belongs to: named in its detail, else the family of the surface it is about. */
function inFamily(fact: OrgFact, family: ApiFamily, surface: string): boolean {
  const detail = fact.detail;
  if ("family" in detail) return detail.family === family.id;
  return family.surfaces.some((row) => row.id === surface);
}

function evidenceLink(finding: Finding, index: number): string {
  return finding.evidence[index]?.file ?? "";
}

/**
 * What is behind, with a link to it and to what it is behind of, read from the fact's detail (PR 2 built every link).
 * undefined for a fact kind that names no artifact.
 */
export function staleArtifactOfFact(fact: OrgFact, role: string): StaleArtifact | undefined {
  const detail = fact.detail;
  switch (detail.kind) {
    case "api-version-lag": {
      const own = detail.values.find((row) => row.surface === detail.surface);
      const newest = detail.values.find((row) => row.apiVersion === detail.newest && row.surface !== detail.surface);
      if (!own) return undefined;
      return { role, surface: detail.surface, what: `built for API version ${own.apiVersion}`, link: own.link, against: { what: `API version ${detail.newest}${newest ? ` (${newest.surface})` : ""}`, link: newest?.link ?? own.link } };
    }
    case "generator-input-lag": {
      if (detail.values.length < 2) return undefined;
      const behind = behindOf(detail);
      const ahead = aheadOf(detail, behind);
      return { role, surface: behind.surface, what: `built from ${detail.field} ${behind.value}`, link: behind.link, against: { what: `${detail.field} ${ahead.value} (${ahead.surface})`, link: ahead.link } };
    }
    case "manifest-endpoint-gap":
      return {
        role,
        surface: detail.lacks,
        what: `${detail.lacksFile} lacks ${detail.count} of the ${detail.total} operations ${detail.has} lists`,
        link: evidenceLink(fact.finding, 1),
        against: { what: `${detail.hasFile} in ${detail.has}`, link: evidenceLink(fact.finding, 0) },
      };
    case "surface-pins-old-sdk":
      return { role, surface: detail.surface, what: `pins ${detail.sdk.name} ${detail.range} (${detail.pinned}) in ${detail.manifest}`, link: detail.manifestLink, against: { what: `${detail.sdk.name} ${detail.latest} on the registry`, link: detail.registryLink } };
    case "release-lag":
      return {
        role,
        surface: detail.surface,
        what: `${detail.package.name} ${detail.version} published ${detail.publishedAt.slice(0, 10)}${detail.codeCommitsSince !== undefined ? `, ${detail.codeCommitsSince} code commits since` : ""}`,
        link: detail.registryLink,
        against: { what: detail.tag ? `the commits after ${detail.tag}` : "the default branch", link: detail.compareLink ?? detail.registryLink },
      };
    case "registry-vs-repo-mismatch":
      return { role, surface: detail.surface, what: `${detail.manifest} declares ${detail.declared}`, link: detail.manifestLink, against: { what: `${detail.package.name} ${detail.published} on the registry`, link: detail.registryLink } };
    case "dead-package-pointer":
      return { role, surface: detail.surface, what: `${detail.package.name} ${detail.version} points to ${detail.pointsTo}`, link: detail.registryLink, against: { what: `${detail.pointsTo} answers ${detail.status}`, link: detail.pointsTo } };
    case "deprecated-or-archived-still-installable":
      return { role, surface: detail.surface, what: `${detail.repo} is ${detail.state}`, link: detail.stateLink, against: { what: `${detail.package.name} ${detail.version} is still installable`, link: detail.registryLink } };
    case "endpoint-deprecated-live":
      return undefined;
  }
}

/** The fact's finding as the ledger is asked about it: at the kind's ceiling when it is a judgment, as PR 2 wrote it otherwise. */
function askedFinding(fact: OrgFact): Finding | undefined {
  const kind = judgedKindOf(fact.finding);
  if (!kind) return undefined;
  const row = kindRow(kind);
  if (row.basis === "fact" || fact.finding.severity === row.maxSeverity) return fact.finding;
  const { fingerprint: _print, evidenceClass: _class, ...rest } = fact.finding;
  void _print;
  void _class;
  return makeFinding({ ...rest, severity: row.maxSeverity });
}

/**
 * The generator-input-current, surface-pins-current-sdk and release-state probes: PR 2's facts of the probe's kinds that
 * belong to the family and that PR 2 showed, one candidate each. A fact PR 2 held back (fewer than two links, a
 * show rule) stays only in PR 2's own report.
 */
export const adapter: SourceAdapter = async (ctx, probe) => {
  const kinds = new Set<string>(probe.kinds);
  const candidates: Candidate[] = [];
  for (const fact of ctx.facts.facts) {
    if (!fact.shown) continue;
    const kind = judgedKindOf(fact.finding);
    if (!kind || !kinds.has(kind)) continue;
    const surface = factSurface(fact);
    if (surface === undefined || !inFamily(fact, ctx.family, surface)) continue;
    const finding = askedFinding(fact);
    if (!finding) continue;
    candidates.push({ finding, family: ctx.family.id, surface, ...(finding.operationKey ? { operationKey: finding.operationKey as OperationKey } : {}), detail: { kind: "fact", fact } });
  }
  candidates.sort((a, b) => (a.finding.fingerprint < b.finding.fingerprint ? -1 : a.finding.fingerprint > b.finding.fingerprint ? 1 : 0));
  return { candidates, notJudged: [] };
};
