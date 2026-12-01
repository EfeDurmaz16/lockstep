import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeSet } from "../src/change/model.js";
import { renderNotes } from "../src/change/render/changelog.js";
import { RELEASE_FILE, RELEASE_SCHEMA, parseRelease, renderChangelog, type ReleaseState } from "../src/kit/release.js";
import { applyRelease, nextRelease } from "../src/kit/release-write.js";

const fixture = (name: string): ChangeSet => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/change/changeset", `${name}.json`), "utf8")) as ChangeSet;
const empty = (version: string): ReleaseState => ({ schema: RELEASE_SCHEMA, version, entries: [] });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function kitDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-release-write-"));
  dirs.push(dir);
  return dir;
}

describe("nextRelease", () => {
  it("appends an entry keyed by the spec pair and moves the version", () => {
    const set = fixture("acme");
    const { state, entry, changed } = nextRelease(empty("1.4.2"), set, { changelog: renderNotes(set) }, "2026-12-01");
    expect(changed).toBe(true);
    expect(state.version).toBe("2.0.0");
    expect(entry).toMatchObject({ version: "2.0.0", date: "2026-12-01", level: "major", base: set.base.digest, head: set.head.digest });
    expect(entry.changeSet).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(entry.packages).toEqual({ "go:github.com/acme/acme-go": "major", "python:acme": "major", "ts:@acme/sdk": "major" });
    expect(entry.migration).toBeUndefined();
  });

  it("is idempotent per spec pair, whatever the date", () => {
    const set = fixture("acme");
    const notes = { changelog: renderNotes(set) };
    const first = nextRelease(empty("1.4.2"), set, notes, "2026-12-01");
    const again = nextRelease(first.state, set, notes, "2026-12-09");
    expect(again.changed).toBe(false);
    expect(again.state).toBe(first.state);
    expect(again.entry.date).toBe("2026-12-01");
  });

  it("replaces its own entry in place when the notes change, never duplicating it", () => {
    const set = fixture("acme");
    const first = nextRelease(empty("1.4.2"), set, { changelog: "old" }, "2026-12-01");
    const second = nextRelease(first.state, set, { changelog: "new", migration: "### Go SDK\n\nchange it" }, "2026-12-02");
    expect(second.changed).toBe(true);
    expect(second.state.entries).toHaveLength(1);
    expect(second.state.entries[0]).toMatchObject({ version: "2.0.0", notes: "new", migration: "### Go SDK\n\nchange it", date: "2026-12-02" });
  });

  it("uses the pre-1.0 version the change set decided", () => {
    const set = fixture("pre-one");
    const { state, entry } = nextRelease(empty("0.3.1"), set, { changelog: renderNotes(set) }, "2026-12-01");
    expect(state.version).toBe("0.4.0");
    expect(entry.level).toBe("minor");
  });

  it("replaces the unreleased entry of an earlier push of the same change (same base, another head), and removes it when nothing is left", () => {
    const set = fixture("acme");
    const earlier = nextRelease(empty("1.4.2"), { ...set, head: { ...set.head, digest: `sha256:${"e".repeat(64)}` }, kit: { ...set.kit, level: "minor", to: "1.5.0" } }, { changelog: "minor" }, "2026-12-01");
    expect(earlier.state.entries.map((entry) => entry.version)).toEqual(["1.5.0"]);
    const grown = nextRelease(earlier.state, set, { changelog: renderNotes(set) }, "2026-12-02");
    expect(grown).toMatchObject({ changed: true, dropped: { version: "1.5.0" } });
    expect(grown.state.entries.map((entry) => entry.version)).toEqual(["2.0.0"]);
    expect(grown.state.version).toBe("2.0.0");
    const none = fixture("no-change");
    const shrunk = nextRelease(grown.state, { ...none, base: { ...none.base, digest: set.base.digest } }, { changelog: "" }, "2026-12-03");
    expect(shrunk).toMatchObject({ changed: true, dropped: { version: "2.0.0" } });
    expect(shrunk.state.entries).toEqual([]);
    expect(shrunk.state.version).toBe(none.kit.from);
    // An older entry with the same base was released before: it stays.
    const released = { ...grown.state, entries: [{ version: "2.1.0", notes: "", base: `sha256:${"a".repeat(64)}`, head: `sha256:${"b".repeat(64)}` }, ...grown.state.entries] } as ReleaseState;
    expect(nextRelease(released, { ...set, head: { ...set.head, digest: `sha256:${"c".repeat(64)}` } }, { changelog: "x" }, "2026-12-04").dropped).toBeUndefined();
  });

  it("writes nothing for a change set with nothing to release", () => {
    const set = fixture("no-change");
    const before = empty("1.4.2");
    const result = nextRelease(before, set, { changelog: renderNotes(set) }, "2026-12-01");
    expect(result.changed).toBe(false);
    expect(result.state).toBe(before);
  });
});

describe("applyRelease", () => {
  it("writes release.json once; the second run on the same pair says Already bumped and leaves the file alone", () => {
    const dir = kitDir();
    const set = fixture("acme");
    const notes = { changelog: renderNotes(set) };
    const first = applyRelease(dir, set, notes, "2026-12-01");
    expect(first).toMatchObject({ changed: true, path: join(dir, RELEASE_FILE), note: `Wrote 2.0.0 to ${RELEASE_FILE}` });
    const text = readFileSync(first.path, "utf8");
    expect(parseRelease(text).version).toBe("2.0.0");
    const mtime = statSync(first.path).mtimeMs;
    const second = applyRelease(dir, set, notes, "2026-12-03");
    expect(second).toMatchObject({ changed: false, note: "Already bumped to 2.0.0 for this spec pair" });
    expect(readFileSync(first.path, "utf8")).toBe(text);
    expect(statSync(first.path).mtimeMs).toBe(mtime);
  });

  it("keeps the sections of an existing CHANGELOG.md when release.json does not exist yet", () => {
    const dir = kitDir();
    writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## [1.4.2] - 2026-10-01\n\n- Fixed a thing.\n");
    const set = fixture("acme");
    const written = applyRelease(dir, set, { changelog: renderNotes(set) }, "2026-12-01");
    expect(written.state.entries.map((entry) => entry.version)).toEqual(["2.0.0", "1.4.2"]);
    expect(renderChangelog(written.state, "Acme")).toContain("## [1.4.2] - 2026-10-01\n\n- Fixed a thing.");
  });

  it("writes nothing and says so when nothing changed", () => {
    const dir = kitDir();
    const set = fixture("no-change");
    const result = applyRelease(dir, set, { changelog: renderNotes(set) }, "2026-12-01");
    expect(result.changed).toBe(false);
    expect(result.note).toMatch(/^No release/);
    expect(existsSync(join(dir, RELEASE_FILE))).toBe(false);
  });

  it("refuses to write through a link in place of the .lockstep folder", () => {
    const dir = kitDir();
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), join(dir, ".lockstep"));
    const set = fixture("acme");
    expect(() => applyRelease(dir, set, { changelog: "x" }, "2026-12-01")).toThrow(/symlink/);
  });
});
