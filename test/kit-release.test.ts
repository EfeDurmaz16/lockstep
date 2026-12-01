// Release state as data (design-pr3 3.12, cut C4): renderChangelog writes CHANGELOG.md byte for byte as today's
// writers do (generateSurfaces' release notes for a fresh kit, a kept history and a --previous entry, and the
// changelog `lockstep bump` writes), and readRelease reads release.json when it exists and the legacy sources
// (publish.version, info.version, CHANGELOG.md) when it does not. Nothing writes release.json. No HTTP: this is a
// file format; the kits are generated in process and written to a temporary folder.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { changelogEntry, mergeChangelog as bumpMerge } from "../src/github/bump.js";
import type { ApiIR } from "../src/ir.js";
import { renderInitialChangelogEntry } from "../src/kit-changelog.js";
import { formatRelease, parseChangelog, parseRelease, readRelease, RELEASE_FILE, RELEASE_SCHEMA, renderChangelog, renderMigration, withEntry, type ReleaseState } from "../src/kit/release.js";
import type { ProjectConfig } from "../src/project.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";

const HARBOR = resolve("examples/harbor/openapi.yaml");
const HARBOR_V2 = resolve("examples/harbor/openapi-v2.yaml");
const WIDGET = resolve("examples/widget/openapi.yaml");
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function kitDir(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-kit-release-"));
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function api(path: string): ApiIR {
  return parseOpenApi(path, readFileSync(path, "utf8"));
}

/** CHANGELOG.md as today's generate writes it, with the options the generate command passes. */
function todays(current: ApiIR, options: { history?: string; previous?: string } = {}): string {
  const previous = options.previous ? { api: api(options.previous), specText: readFileSync(options.previous, "utf8") } : undefined;
  return generateSurfaces(current, { sanitizeIds: true, ...(options.history ? { changelogHistory: options.history } : {}), ...(previous ? { previous } : {}) }).files["CHANGELOG.md"]!;
}

/** What the new path renders for a kit folder: the legacy state, plus the entry generation adds on top. */
function rendered(dir: string, current: ApiIR, entry?: string): string {
  const { state, from } = readRelease(dir, undefined, current.version);
  expect(from).toBe("legacy");
  // Generation's rule: the first-release entry goes only on a state that came from no changelog at all.
  const added = entry ?? (state.entries.length || state.preamble !== undefined ? undefined : renderInitialChangelogEntry(current, state.version));
  return renderChangelog(added ? withEntry(state, parseChangelog(added).entries[0]!) : state, current.name);
}

const BUMPED = bumpMerge(
  bumpMerge(undefined, "0.1.0", changelogEntry("0.1.0", [], "First cut.")),
  "0.2.0",
  changelogEntry("0.2.0", [], undefined, { from: "0.1.0", base: "0123456789abcdef" }),
  "0.1.0",
);
const KEEP_A_CHANGELOG = [
  "# Changelog",
  "",
  "All notable changes to this project are documented in this file.",
  "",
  "## [1.1.0] - 2026-10-02",
  "### Added",
  "- Refunds.",
  "",
  "",
  "## [1.0.0] - 2026-09-01",
  "### Added",
  "- First release.  ",
  "",
].join("\n");

describe("renderChangelog equals today's CHANGELOG.md", () => {
  it.each([["harbor", HARBOR], ["widget", WIDGET]])("for a fresh %s kit", (_id, path) => {
    const current = api(path);
    const today = todays(current);
    expect(today).toContain("First release of the");
    expect(rendered(kitDir(), current)).toBe(today);
  });

  it.each([["harbor", HARBOR], ["widget", WIDGET]])("for a %s kit regenerated over the changelog generate wrote", (_id, path) => {
    const current = api(path);
    const first = todays(current);
    expect(rendered(kitDir({ "CHANGELOG.md": first }), current)).toBe(todays(current, { history: first }));
  });

  it.each([
    ["the changelog lockstep bump writes", BUMPED],
    ["a Keep a Changelog file with a paragraph, dates, no blank line after headings and two between sections", KEEP_A_CHANGELOG],
    ["a file with trailing blank lines", "# Changelog\n\n## [0.3.0]\n\nNotes.\n\n\n\n"],
    ["a file with no title", "## [0.3.0]\n\nNotes.\n"],
    ["a file with no section", "# Changelog\n\nNothing released yet.\n"],
  ])("for a kit that holds %s", (_label, history) => {
    const current = api(HARBOR);
    const today = todays(current, { history });
    expect(rendered(kitDir({ "CHANGELOG.md": history }), current)).toBe(today);
  });

  it("for a --previous entry on top of the kit's history, the same version's old entry replaced", () => {
    const v2 = api(HARBOR_V2);
    const history = todays(api(HARBOR));
    const today = todays(v2, { history, previous: HARBOR });
    // The entry --previous adds comes from kit-changelog, as today; the new path puts it on the state and renders.
    const newest = (text: string): string => {
      const sections = text.replace(/^# Changelog\n\n/, "");
      return sections.slice(0, sections.indexOf("\n## [") + 1);
    };
    expect(newest(today)).toContain("Compared with");
    expect(rendered(kitDir({ "CHANGELOG.md": history }), v2, newest(today))).toBe(today);
    // A second run over that output heads its entry with the kit version and replaces the old entry of that version.
    const again = todays(v2, { history: today, previous: HARBOR });
    expect(again.match(/^## \[0\.1\.0\]/gm)?.length).toBe(1);
    expect(rendered(kitDir({ "CHANGELOG.md": today }), v2, newest(again))).toBe(again);
  });

  it("keeps the bump marker title above a --previous entry (today's merge wrote a second title under it)", () => {
    const state = readRelease(kitDir({ "CHANGELOG.md": BUMPED }), undefined, "1").state;
    const text = renderChangelog(withEntry(state, { version: "0.3.0", notes: "New things." }), "Harbor");
    expect(text.startsWith("<!-- lockstep:changelog -->\n# Changelog\n\n## [0.3.0]\n\nNew things.\n\n## [0.2.0]\n<!-- lockstep:bump from=0.1.0 base=0123456789abcdef -->")).toBe(true);
    expect(text.match(/^# Changelog$/gm)?.length).toBe(1);
  });
});

describe("parseChangelog", () => {
  it("keeps a section's own text only when the plain rendering would differ", () => {
    const { preamble, entries } = parseChangelog(KEEP_A_CHANGELOG);
    expect(preamble).toBe("# Changelog\n\nAll notable changes to this project are documented in this file.");
    expect(entries.map((entry) => [entry.version, entry.date])).toEqual([["1.1.0", "2026-10-02"], ["1.0.0", "2026-09-01"]]);
    expect(entries[0]!.notes).toBe("### Added\n- Refunds.");
    expect(entries.every((entry) => entry.text !== undefined)).toBe(true);
    const plain = parseChangelog("# Changelog\n\n## [1.0.0] - 2026-09-01\n\nFirst.\n");
    expect(plain).toEqual({ preamble: "# Changelog", entries: [{ version: "1.0.0", date: "2026-09-01", notes: "First." }] });
  });
});

describe("release.json", () => {
  const state: ReleaseState = {
    schema: RELEASE_SCHEMA,
    version: "1.2.0",
    entries: [
      { version: "1.2.0", date: "2026-11-01", level: "minor", base: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", notes: "### Added\n\n- Refunds." },
      { version: "1.0.0", level: "initial", notes: "" },
    ],
  };

  it("round trips through formatRelease and parseRelease", () => {
    const text = formatRelease(state);
    expect(text.endsWith("}\n")).toBe(true);
    expect(parseRelease(text)).toEqual(state);
    expect(formatRelease(parseRelease(text))).toBe(text);
  });

  it("refuses another schema and a bad level", () => {
    expect(() => parseRelease(JSON.stringify({ ...state, schema: "lockstep.release/v2" }))).toThrow(/schema/);
    expect(() => parseRelease(JSON.stringify({ ...state, entries: [{ version: "1.0.0", level: "huge", notes: "" }] }))).toThrow(/level/);
  });

  it("renders entries newest first; an initial entry with no notes names the product", () => {
    expect(renderChangelog(state, "Harbor")).toBe("# Changelog\n\n## [1.2.0] - 2026-11-01\n\n### Added\n\n- Refunds.\n\n## [1.0.0]\n\nFirst release of the Harbor SDKs.\n");
  });
});

describe("readRelease", () => {
  const project = (version?: string): ProjectConfig => ({ path: "/kit/lockstep.yaml", tokenEnv: "HARBOR_API_KEY", generateOut: "/kit", pythonFloor: "3.9", mcpMode: "code", ...(version ? { publish: { version } } : {}) });

  it("reads release.json when it exists, whatever CHANGELOG.md and the project say", () => {
    const state: ReleaseState = { schema: RELEASE_SCHEMA, version: "3.0.0", entries: [{ version: "3.0.0", notes: "Big." }] };
    const dir = kitDir({ [RELEASE_FILE]: formatRelease(state), "CHANGELOG.md": BUMPED });
    expect(readRelease(dir, project("9.9.9"), "1.0.0")).toEqual({ state, from: "release.json" });
  });

  it("reads publish.version, else a portable info.version, else 0.1.0, and the CHANGELOG.md entries", () => {
    const dir = kitDir({ "CHANGELOG.md": BUMPED });
    expect(readRelease(dir, project("2.0.0"), "1.0.0").state.version).toBe("2.0.0");
    expect(readRelease(dir, project(), "1.0.0").state.version).toBe("1.0.0");
    expect(readRelease(dir, undefined, "2026-08").state.version).toBe("0.1.0");
    // The kit identity's rule: a publish.version npm and Python cannot both carry is refused, as generate refuses it.
    expect(() => readRelease(dir, project("2026-08"), "1.0.0")).toThrow("publish version 2026-08 is not portable across npm and Python");
    const legacy = readRelease(dir, undefined, "1.0.0");
    expect(legacy.from).toBe("legacy");
    expect(legacy.state.entries.map((entry) => entry.version)).toEqual(["0.2.0", "0.1.0"]);
    expect(legacy.state.preamble).toBe("<!-- lockstep:changelog -->\n# Changelog");
  });

  it("counts a changelog of only whitespace as none, and a kit with neither file has no entries", () => {
    expect(readRelease(kitDir({ "CHANGELOG.md": "\n  \n" }), undefined, "1.0.0").state).toEqual({ schema: RELEASE_SCHEMA, version: "1.0.0", entries: [] });
    expect(readRelease(kitDir(), undefined, "1.0.0").state).toEqual({ schema: RELEASE_SCHEMA, version: "1.0.0", entries: [] });
    // A changelog with a title and no section is still a changelog the kit had.
    expect(readRelease(kitDir({ "CHANGELOG.md": "# Changelog\n" }), undefined, "1.0.0").state.preamble).toBe("# Changelog");
  });

  it("matches the version the kit is generated with", () => {
    const current = api(HARBOR);
    const files = generateSurfaces(current, { sanitizeIds: true }).files;
    expect(JSON.parse(files["package.json"]!).version).toBe(readRelease(kitDir(), undefined, current.version).state.version);
  });
});

const ENTRY_DIGEST_A = `sha256:${"a".repeat(64)}` as const;
const ENTRY_DIGEST_B = `sha256:${"b".repeat(64)}` as const;

describe("release.json entries carry the change engine's fields", () => {
  const state: ReleaseState = {
    schema: RELEASE_SCHEMA,
    version: "2.0.0",
    entries: [
      {
        version: "2.0.0",
        date: "2026-12-01",
        level: "major",
        base: ENTRY_DIGEST_A,
        head: ENTRY_DIGEST_B,
        changeSet: ENTRY_DIGEST_A,
        packages: { "ts:notes": "major", "cli:notes": "minor", "go:example.com/notes": "none" },
        notes: "### Breaking\n\n- `client.notes.list` now requires `limit`.",
        migration: "### client.notes.list\n\nBefore:\n\n    client.notes.list()\n\nAfter:\n\n    client.notes.list({ limit: 10 })",
      },
      { version: "1.1.0", level: "minor", notes: "### Features\n\n- `client.notes.get`." },
    ],
  };

  it("round-trips head, changeSet, packages and migration, with package keys sorted", () => {
    const text = formatRelease(state);
    expect(parseRelease(text)).toEqual(state);
    expect(formatRelease(parseRelease(text))).toBe(text);
    expect(Object.keys((JSON.parse(text) as { entries: { packages: Record<string, string> }[] }).entries[0]!.packages)).toEqual(["cli:notes", "go:example.com/notes", "ts:notes"]);
  });

  it("refuses a package level that is not a level and a head that is not a digest", () => {
    const bad = (entry: Record<string, unknown>) => () => parseRelease(JSON.stringify({ schema: RELEASE_SCHEMA, version: "1.0.0", entries: [{ version: "1.0.0", notes: "", ...entry }] }));
    expect(bad({ packages: { "ts:notes": "huge" } })).toThrow(/packages\.ts:notes must be major, minor, patch or none/);
    expect(bad({ packages: ["ts:notes"] })).toThrow(/packages must map/);
    expect(bad({ head: "abc" })).toThrow(/head must be a sha256 digest/);
    expect(bad({ changeSet: 3 })).toThrow(/changeSet must be a sha256 digest/);
    expect(bad({ migration: 3 })).toThrow(/migration must be a string/);
  });

  it("renders MIGRATION.md from the entries that carry migration text, newest first", () => {
    const older = { version: "1.0.0", date: "2026-01-02", notes: "", migration: "\n### old\n\nchange it\n\n" };
    const text = renderMigration({ ...state, entries: [...state.entries, older] }, "Notes");
    expect(text).toBe([
      "# Migrating Notes",
      "",
      "Each section lists what a release breaks and the code to change, newest release first.",
      "",
      "## [2.0.0] - 2026-12-01",
      "",
      state.entries[0]!.migration,
      "",
      "## [1.0.0] - 2026-01-02",
      "",
      "### old\n\nchange it",
      "",
    ].join("\n"));
  });

  it("renders nothing when no entry carries migration text, so the kit has no MIGRATION.md", () => {
    expect(renderMigration({ schema: RELEASE_SCHEMA, version: "0.1.0", entries: [] }, "Notes")).toBe("");
    expect(renderMigration({ schema: RELEASE_SCHEMA, version: "1.1.0", entries: [state.entries[1]!, { version: "1.0.0", notes: "", migration: "  \n" }] }, "Notes")).toBe("");
  });
});
