import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Change, ChangeCategory } from "../impact.js";
import { explainChange } from "./explain.js";

/**
 * Semver bump and changelog entry, derived from the spec diff.
 *
 * Rules, in one place:
 *   breaking change            -> major
 *   new operation, field, etc. -> minor
 *   anything else that changes generated code -> patch
 *   nothing changed            -> none
 * Below 1.0.0 the first two shift down one step (breaking -> minor, additive
 * -> patch), the common reading of "0.x may break in a minor".
 */

export type BumpLevel = "major" | "minor" | "patch" | "none";

const ORDER: Record<BumpLevel, number> = { none: 0, patch: 1, minor: 2, major: 3 };

export function maxLevel(a: BumpLevel, b: BumpLevel): BumpLevel {
  return ORDER[a] >= ORDER[b] ? a : b;
}

const ADDITIVE: ReadonlySet<ChangeCategory> = new Set<ChangeCategory>([
  "added-operation",
  "field-added",
  "enum-added",
  "error-status-added",
  "required-removed",
]);

/** The level one change asks for, before the pre-1.0 shift. */
export function levelOfChange(change: Change): BumpLevel {
  if (change.kind === "breaking") return "major";
  if (ADDITIVE.has(change.category)) return "minor";
  return "patch";
}

export function levelOfChanges(changes: readonly Change[]): BumpLevel {
  return changes.reduce<BumpLevel>((level, change) => maxLevel(level, levelOfChange(change)), "none");
}

const PLAIN_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * The next version for a level. Pre-release and build suffixes are refused:
 * what "next" means after 1.0.0-rc.1 is a release decision, not arithmetic.
 */
export function nextVersion(current: string, level: BumpLevel): string {
  if (level === "none") return current;
  const match = PLAIN_SEMVER.exec(current);
  if (!match) {
    throw new Error(`cannot bump ${current}: only plain MAJOR.MINOR.PATCH versions are bumped. Set publish.version by hand.`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const effective: BumpLevel = major === 0 ? (level === "major" ? "minor" : "patch") : level;
  if (effective === "major") return `${major + 1}.0.0`;
  if (effective === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

export interface BumpDecision {
  /** What the diff asks for under semver, before the pre-1.0 shift. */
  level: BumpLevel;
  from: string;
  to: string;
  /** Ids of the changes that set the level. */
  because: string[];
  /** Why the level is lower than the diff alone suggests, when it is. */
  note?: string;
}

/**
 * `codeChanged` is whether regeneration actually changed this SDK's files. A
 * predicted hit that leaves the code byte-identical (the untyped Go SDK on a
 * field change, for one) is not a release.
 */
export function decideBump(current: string, changes: readonly Change[], codeChanged: boolean): BumpDecision {
  const wanted = levelOfChanges(changes);
  if (!codeChanged) {
    return {
      level: "none",
      from: current,
      to: current,
      because: [],
      ...(wanted !== "none" ? { note: "the spec change touches this SDK on paper, but its generated code is unchanged" } : {}),
    };
  }
  const level = wanted === "none" ? "patch" : wanted;
  const because = changes.filter((change) => levelOfChange(change) === level).map((change) => change.id);
  return {
    level,
    from: current,
    to: nextVersion(current, level),
    because,
    ...(wanted === "none" ? { note: "generated code changed with no API change in the diff" } : {}),
  };
}

/** How to say a decision in one phrase. Below 1.0.0 the level and the digit that moves differ, so both are named. */
export function bumpLabel(decision: BumpDecision): string {
  if (decision.level === "none") return "no release";
  const zero = decision.from.startsWith("0.");
  if (decision.level === "major") return zero ? "breaking; below 1.0 that moves the minor" : "major";
  if (decision.level === "minor") return zero ? "additive; below 1.0 that moves the patch" : "minor";
  return "patch";
}

/** First line of a changelog that Lockstep owns. Generate carries such a file forward instead of resetting it. */
export const CHANGELOG_MARKER = "<!-- lockstep:changelog -->";

function bullets(changes: readonly Change[]): string[] {
  return changes.map((change) => `- ${explainChange(change)} (${change.id})`);
}

/** Which release a bump section was measured from, and against which base spec. */
export interface BumpOrigin {
  /** The version on the base side. */
  from: string;
  /** First 16 hex of the sha256 of the base spec text. */
  base: string;
}

/** Hidden line under a section heading. It is how a rerun knows the section is its own, not a release. */
export function bumpMarker(origin: BumpOrigin): string {
  return `<!-- lockstep:bump from=${origin.from} base=${origin.base} -->`;
}

const BUMP_MARKER = /<!-- lockstep:bump from=(\S+) base=([0-9a-f]+) -->/;

/** The origin recorded in the newest section of a changelog, if a bump wrote it. */
export function latestBumpOrigin(changelog: string | undefined): (BumpOrigin & { version: string }) | undefined {
  const top = changelog ? sections(changelog)[0] : undefined;
  const match = top ? BUMP_MARKER.exec(top.body) : null;
  return top && match?.[1] && match[2] ? { version: top.version, from: match[1], base: match[2] } : undefined;
}

/** -1, 0 or 1 for plain MAJOR.MINOR.PATCH. Undefined when either side is not plain semver. */
export function compareVersions(a: string, b: string): number | undefined {
  const left = PLAIN_SEMVER.exec(a);
  const right = PLAIN_SEMVER.exec(b);
  if (!left || !right) return undefined;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(left[i]) - Number(right[i]);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

/** One release section. No date: the same diff must give the same bytes on every rerun. */
export function changelogEntry(version: string, changes: readonly Change[], note?: string, origin?: BumpOrigin): string {
  const breaking = changes.filter((change) => change.kind === "breaking");
  const added = changes.filter((change) => change.kind !== "breaking" && ADDITIVE.has(change.category));
  const other = changes.filter((change) => change.kind !== "breaking" && !ADDITIVE.has(change.category));
  const lines = [`## [${version}]`, ...(origin ? [bumpMarker(origin)] : []), ""];
  if (breaking.length) lines.push("### Breaking", "", ...bullets(breaking), "");
  if (added.length) lines.push("### Added", "", ...bullets(added), "");
  if (other.length) lines.push("### Changed", "", ...bullets(other), "");
  if (!changes.length) lines.push(`- ${note ?? "Regenerated from the API spec. No API change."}`, "");
  return lines.join("\n");
}

function sections(text: string): { version: string; body: string }[] {
  const out: { version: string; body: string }[] = [];
  const pattern = /^## \[?([^\]\s]+)\]?.*$/gm;
  const heads = [...text.matchAll(pattern)];
  heads.forEach((head, index) => {
    const start = head.index ?? 0;
    const end = heads[index + 1]?.index ?? text.length;
    out.push({ version: head[1] ?? "", body: text.slice(start, end).trimEnd() });
  });
  return out;
}

/**
 * Put `entry` at the top of a changelog. An existing section for the same
 * version is replaced, so running bump twice leaves one section, not two.
 *
 * `released` is the version on the base side. A section above it was written
 * by an earlier bump of this same change and never shipped, so it is dropped:
 * a change that grows from additive to breaking leaves one section, not two.
 */
export function mergeChangelog(existing: string | undefined, version: string, entry: string, released?: string): string {
  const unreleased = (section: { version: string }): boolean => released !== undefined && (compareVersions(section.version, released) ?? 0) > 0;
  const kept = existing ? sections(existing).filter((section) => section.version !== version && !unreleased(section)) : [];
  const parts = [CHANGELOG_MARKER, "# Changelog", "", entry.trimEnd(), ...kept.flatMap((section) => ["", section.body])];
  return `${parts.join("\n")}\n`;
}

/** The changelog text generate should keep: only a file Lockstep bump wrote. */
export function carriedChangelogText(text: string | undefined): string | undefined {
  return text && text.startsWith(CHANGELOG_MARKER) ? text : undefined;
}

export function carriedChangelog(dir: string): string | undefined {
  const path = join(dir, "CHANGELOG.md");
  if (!existsSync(path)) return undefined;
  return carriedChangelogText(readFileSync(path, "utf8"));
}
