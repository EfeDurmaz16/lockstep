/**
 * Release state as data (design-pr3 3.12, cut C4): the kit's version and its
 * changelog entries. `.lockstep/release.json` is the format; nothing in this PR
 * writes it (PR 8's `bump --write` will). When it is absent, readRelease reads
 * the legacy sources once, here and nowhere else: `publish.version`, the
 * spec's `info.version`, and the entries of an existing CHANGELOG.md.
 *
 * renderChangelog is the only writer of CHANGELOG.md text. A changelog read
 * from a kit renders back byte for byte as `lockstep generate` keeps it today
 * (the text with its trailing whitespace trimmed and one newline), as long as
 * the title and every section are separated by at least one blank line, which
 * is true of every changelog Lockstep writes. Sections with no blank line
 * between them come back with one.
 *
 * Pure except readRelease, which reads the kit folder.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectConfig, ReleaseLevel } from "../project.js";
import { versionOf } from "../client/identity.js";
import type { Digest } from "../source/document.js";
import { isRecord } from "../source/json.js";

export const RELEASE_FILE = ".lockstep/release.json";
export const RELEASE_SCHEMA = "lockstep.release/v1" as const;
export const CHANGELOG_FILE = "CHANGELOG.md";
export const MIGRATION_FILE = "MIGRATION.md";

/** The title a changelog gets when it has none of its own. */
const DEFAULT_TITLE = "# Changelog";
const SECTIONS = /^## \[/gm;
const HEADING = /^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/;
const DIGEST = /^sha256:[0-9a-f]+$/;
const LEVELS: ReadonlySet<string> = new Set(["major", "minor", "patch", "initial"]);
const PACKAGE_LEVELS: ReadonlySet<string> = new Set<ReleaseLevel>(["major", "minor", "patch", "none"]);

export interface ReleaseEntry {
  version: string;
  date?: string;
  level?: "major" | "minor" | "patch" | "initial";
  /** Spec digest the release was cut from, when known. */
  base?: Digest;
  /** Spec digest the release was cut at (the head of the diff). With `changeSet`, the key that makes `bump --write` idempotent. */
  head?: Digest;
  /** Digest of the ChangeSet JSON the entry was decided from. */
  changeSet?: Digest;
  /** The level each package required, by package key ("ts:@acme/sdk"). The kit version satisfies the highest. */
  packages?: Record<string, ReleaseLevel>;
  /** Markdown, already rendered: the section body below its heading. */
  notes: string;
  /** Markdown for MIGRATION.md: before and after code for what this release breaks. Absent when nothing breaks. */
  migration?: string;
  /**
   * The section exactly as an existing CHANGELOG.md wrote it, heading included, kept only when it differs from
   * what renderChangelog would write for the entry (a bump origin line under the heading, no blank line after
   * the heading, extra blank lines below it). Set by the legacy reader only.
   */
  text?: string;
}

export interface ReleaseState {
  schema: typeof RELEASE_SCHEMA;
  version: string;
  /** Newest first. */
  entries: ReleaseEntry[];
  /**
   * The text above the first entry as an existing CHANGELOG.md wrote it (`# Changelog`, the marker line
   * `lockstep bump` writes above it, a paragraph under it). An empty string is a changelog with no title.
   * Set by the legacy reader only, so its presence says the kit already had a CHANGELOG.md; absent,
   * renderChangelog writes `# Changelog`.
   */
  preamble?: string;
}

/* ------------------------------------------------------------------------
 * CHANGELOG.md text.
 * --------------------------------------------------------------------- */

/** The heading and body renderChangelog writes for an entry that carries no text of its own. */
function sectionOf(entry: ReleaseEntry, product: string): string {
  const heading = `## [${entry.version}]${entry.date ? ` - ${entry.date}` : ""}`;
  const notes = entry.notes.replace(/^\n+/, "").trimEnd() || (entry.level === "initial" ? `First release of the ${product} SDKs.` : "");
  return notes ? `${heading}\n\n${notes}` : heading;
}

/** A piece of text as it sits before the next piece: one blank line is the separator renderChangelog puts back. */
function beforeSeparator(piece: string): string {
  return piece.endsWith("\n\n") ? piece.slice(0, -2) : piece.trimEnd();
}

/**
 * CHANGELOG.md text cut into the title above the first `## [` section and the
 * sections, newest first, as renderChangelog writes them back. A section keeps
 * its own text only when the plain rendering of its version, date and notes
 * would differ. A text with no section is all title. The title is always
 * returned, `# Changelog` included, so a state read from a kit says that the
 * kit had a changelog (generation adds the first-release entry only to a state
 * with no entry and no preamble).
 */
export function parseChangelog(text: string): { preamble: string; entries: ReleaseEntry[] } {
  const body = text.trimEnd();
  const starts = [...body.matchAll(SECTIONS)].map((match) => match.index ?? 0);
  const title = starts.length ? beforeSeparator(body.slice(0, starts[0])) : body;
  const entries = starts.map((start, position): ReleaseEntry => {
    const end = starts[position + 1];
    const raw = end === undefined ? body.slice(start) : beforeSeparator(body.slice(start, end));
    const newline = raw.indexOf("\n");
    const heading = newline < 0 ? raw : raw.slice(0, newline);
    const found = HEADING.exec(heading);
    const version = found?.[1] ?? /^## \[([^\]]+)\]/.exec(heading)?.[1] ?? "";
    const entry: ReleaseEntry = {
      version,
      ...(found?.[2] ? { date: found[2] } : {}),
      notes: newline < 0 ? "" : raw.slice(newline + 1).replace(/^\n+/, "").trimEnd(),
    };
    return found && sectionOf(entry, "") === raw ? entry : { ...entry, text: raw };
  });
  return { preamble: title, entries };
}

/** The only writer of CHANGELOG.md text: the title, then each entry newest first, one blank line apart. */
export function renderChangelog(state: ReleaseState, product: string): string {
  const title = state.preamble ?? DEFAULT_TITLE;
  const parts = [...(title ? [title] : []), ...state.entries.map((entry) => entry.text ?? sectionOf(entry, product))];
  return `${parts.join("\n\n").trimEnd()}\n`;
}

/**
 * The only writer of MIGRATION.md text: one section per entry that carries migration text, newest first,
 * under one title. An empty string when no entry carries any: the kit then has no MIGRATION.md.
 */
export function renderMigration(state: ReleaseState, product: string): string {
  const sections = state.entries
    .filter((entry) => entry.migration !== undefined && entry.migration.trim() !== "")
    .map((entry) => `## [${entry.version}]${entry.date ? ` - ${entry.date}` : ""}\n\n${entry.migration!.replace(/^\n+/, "").trimEnd()}`);
  if (!sections.length) return "";
  const title = `# Migrating ${product}`;
  const lead = "Each section lists what a release breaks and the code to change, newest release first.";
  return `${[title, lead, ...sections].join("\n\n")}\n`;
}

/** `entry` on top; an earlier entry for the same version is replaced, so a rerun leaves one section, not two. */
export function withEntry(state: ReleaseState, entry: ReleaseEntry): ReleaseState {
  return { ...state, entries: [entry, ...state.entries.filter((existing) => existing.version !== entry.version)] };
}

/* ------------------------------------------------------------------------
 * release.json.
 * --------------------------------------------------------------------- */

function entryAt(raw: unknown, at: string): ReleaseEntry {
  if (!isRecord(raw)) throw new Error(`${at} must be an object`);
  if (typeof raw.version !== "string" || !raw.version) throw new Error(`${at}.version must be a string`);
  if (typeof raw.notes !== "string") throw new Error(`${at}.notes must be a string`);
  if (raw.date !== undefined && typeof raw.date !== "string") throw new Error(`${at}.date must be a string`);
  if (raw.level !== undefined && (typeof raw.level !== "string" || !LEVELS.has(raw.level))) throw new Error(`${at}.level must be major, minor, patch or initial`);
  if (raw.base !== undefined && (typeof raw.base !== "string" || !DIGEST.test(raw.base))) throw new Error(`${at}.base must be a sha256 digest`);
  if (raw.text !== undefined && typeof raw.text !== "string") throw new Error(`${at}.text must be a string`);
  for (const key of ["head", "changeSet"] as const) {
    if (raw[key] !== undefined && (typeof raw[key] !== "string" || !DIGEST.test(raw[key]))) throw new Error(`${at}.${key} must be a sha256 digest`);
  }
  if (raw.migration !== undefined && typeof raw.migration !== "string") throw new Error(`${at}.migration must be a string`);
  let packages: Record<string, ReleaseLevel> | undefined;
  if (raw.packages !== undefined) {
    if (!isRecord(raw.packages)) throw new Error(`${at}.packages must map a package key to a level`);
    packages = {};
    for (const [key, level] of Object.entries(raw.packages)) {
      if (typeof level !== "string" || !PACKAGE_LEVELS.has(level)) throw new Error(`${at}.packages.${key} must be major, minor, patch or none`);
      packages[key] = level as ReleaseLevel;
    }
  }
  return {
    version: raw.version,
    ...(raw.date !== undefined ? { date: raw.date as string } : {}),
    ...(raw.level !== undefined ? { level: raw.level as ReleaseEntry["level"] } : {}),
    ...(raw.base !== undefined ? { base: raw.base as Digest } : {}),
    ...(raw.head !== undefined ? { head: raw.head as Digest } : {}),
    ...(raw.changeSet !== undefined ? { changeSet: raw.changeSet as Digest } : {}),
    ...(packages ? { packages } : {}),
    notes: raw.notes,
    ...(raw.migration !== undefined ? { migration: raw.migration as string } : {}),
    ...(raw.text !== undefined ? { text: raw.text as string } : {}),
  };
}

export function parseRelease(text: string): ReleaseState {
  const raw = JSON.parse(text) as unknown;
  if (!isRecord(raw)) throw new Error(`${RELEASE_FILE} must be a JSON object`);
  if (raw.schema !== RELEASE_SCHEMA) throw new Error(`${RELEASE_FILE} schema must be ${RELEASE_SCHEMA}, got ${JSON.stringify(raw.schema)}`);
  if (typeof raw.version !== "string" || !raw.version) throw new Error(`${RELEASE_FILE} version must be a string`);
  if (!Array.isArray(raw.entries)) throw new Error(`${RELEASE_FILE} entries must be a list`);
  if (raw.preamble !== undefined && typeof raw.preamble !== "string") throw new Error(`${RELEASE_FILE} preamble must be a string`);
  return {
    schema: RELEASE_SCHEMA,
    version: raw.version,
    entries: raw.entries.map((entry, position) => entryAt(entry, `${RELEASE_FILE} entries[${position}]`)),
    ...(raw.preamble !== undefined ? { preamble: raw.preamble as string } : {}),
  };
}

/** Package keys sorted, so the file does not depend on the order a decision listed them in. */
function packagesInOrder(packages: Record<string, ReleaseLevel>): Record<string, ReleaseLevel> {
  return Object.fromEntries(Object.keys(packages).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)).map((key) => [key, packages[key]!]));
}

/** Fixed key order, 2-space JSON, trailing newline. */
export function formatRelease(state: ReleaseState): string {
  const ordered = {
    schema: RELEASE_SCHEMA,
    version: state.version,
    entries: state.entries.map((entry) => ({
      version: entry.version,
      ...(entry.date !== undefined ? { date: entry.date } : {}),
      ...(entry.level !== undefined ? { level: entry.level } : {}),
      ...(entry.base !== undefined ? { base: entry.base } : {}),
      ...(entry.head !== undefined ? { head: entry.head } : {}),
      ...(entry.changeSet !== undefined ? { changeSet: entry.changeSet } : {}),
      ...(entry.packages !== undefined ? { packages: packagesInOrder(entry.packages) } : {}),
      notes: entry.notes,
      ...(entry.migration !== undefined ? { migration: entry.migration } : {}),
      ...(entry.text !== undefined ? { text: entry.text } : {}),
    })),
    ...(state.preamble !== undefined ? { preamble: state.preamble } : {}),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/* ------------------------------------------------------------------------
 * Reading a kit.
 * --------------------------------------------------------------------- */

/**
 * release.json when present. Otherwise the legacy sources, read once and only
 * here: the version is `publish.version`, else the spec's `info.version` when
 * npm and Python can both carry it, else 0.1.0 (the kit identity's versionOf,
 * which also refuses a `publish.version` that is not portable); the
 * entries are an existing CHANGELOG.md's sections. A CHANGELOG.md of only
 * whitespace counts as none, as generate has always read it.
 */
export function readRelease(kitDir: string, project: ProjectConfig | undefined, specVersion: string): { state: ReleaseState; from: "release.json" | "legacy" } {
  const file = join(kitDir, RELEASE_FILE);
  if (existsSync(file)) return releaseOfTexts({ release: readFileSync(file, "utf8") }, project, specVersion);
  const changelog = join(kitDir, CHANGELOG_FILE);
  return releaseOfTexts(existsSync(changelog) ? { changelog: readFileSync(changelog, "utf8") } : {}, project, specVersion);
}

/** readRelease over the two files' texts already in hand (a kit read from a repository): the same rules. */
export function releaseOfTexts(texts: { release?: string; changelog?: string }, project: ProjectConfig | undefined, specVersion: string): { state: ReleaseState; from: "release.json" | "legacy" } {
  if (texts.release !== undefined) return { state: parseRelease(texts.release), from: "release.json" };
  const version = versionOf(specVersion, project?.publish?.version);
  const text = texts.changelog ?? "";
  const parsed = text.trim() ? parseChangelog(text) : { entries: [] };
  return { state: { schema: RELEASE_SCHEMA, version, ...parsed }, from: "legacy" };
}
