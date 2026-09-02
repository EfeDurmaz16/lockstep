import { describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRegularFile, writeImmutableGenerated } from "../src/safe-write.js";
import { writeGenerated } from "../src/write.js";

function fixture(): { root: string; kit: string; outside: string } {
  const root = mkdtempSync(join(tmpdir(), "lockstep-safe-write-"));
  const kit = join(root, "kit");
  const outside = join(root, "outside");
  mkdirSync(kit);
  mkdirSync(outside);
  return { root, kit, outside };
}

describe("safe generated writes", () => {
  it("atomically creates and replaces nested regular files", () => {
    const { kit } = fixture();
    writeGenerated(kit, { "dist/sdk.mjs": "first\n" });
    writeGenerated(kit, { "dist/sdk.mjs": "second\n" });
    expect(readFileSync(join(kit, "dist/sdk.mjs"), "utf8")).toBe("second\n");
    expect(readdirSync(join(kit, "dist")).some((name) => name.includes(".lockstep-") && name.endsWith(".tmp"))).toBe(false);
  });

  it("rejects a generated-file symlink without changing its target", () => {
    const { kit, outside } = fixture();
    mkdirSync(join(kit, "dist"));
    const target = join(outside, "victim.mjs");
    writeFileSync(target, "safe\n");
    symlinkSync(target, join(kit, "dist/sdk.mjs"));

    expect(() => writeGenerated(kit, { "dist/sdk.mjs": "overwritten\n" })).toThrow(/must not be a symlink/);
    expect(readFileSync(target, "utf8")).toBe("safe\n");
  });

  it("rejects a symlink in a generated directory component", () => {
    const { kit, outside } = fixture();
    symlinkSync(outside, join(kit, "dist"), "dir");

    expect(() => writeGenerated(kit, { "dist/sdk.mjs": "escape\n" })).toThrow(/must not be a symlink/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("rejects unsafe relative paths and a symlinked output root", () => {
    const { root, kit, outside } = fixture();
    expect(() => writeGenerated(kit, { "../escape": "no\n" })).toThrow(/unsafe generated path/);
    const linkedRoot = join(root, "linked-kit");
    symlinkSync(outside, linkedRoot, "dir");
    expect(() => writeGenerated(linkedRoot, { "sdk.ts": "no\n" })).toThrow(/generated root must not be a symlink/);
  });

  it("materializes only immutable regular files in safe directories", () => {
    const { kit, outside } = fixture();
    writeImmutableGenerated(kit, "release/pkg.tgz", Buffer.from("proved"), "changed artifact");
    writeImmutableGenerated(kit, "release/pkg.tgz", Buffer.from("proved"), "changed artifact");
    expect(() => writeImmutableGenerated(kit, "release/pkg.tgz", Buffer.from("changed"), "changed artifact")).toThrow("changed artifact");

    const victim = join(outside, "sum");
    writeFileSync(victim, "safe");
    symlinkSync(victim, join(kit, "release/SHA256SUMS"));
    expect(() => writeImmutableGenerated(kit, "release/SHA256SUMS", "hash", "changed sums")).toThrow(/must not be a symlink/);
    expect(readFileSync(victim, "utf8")).toBe("safe");
  });

  it("refuses to hash a symlink as a proved regular file", () => {
    const { kit, outside } = fixture();
    const target = join(outside, "artifact.tgz");
    writeFileSync(target, "bytes");
    const link = join(kit, "artifact.tgz");
    symlinkSync(target, link);
    expect(() => readRegularFile(link, "proved source")).toThrow(/must not be a symlink/);
  });
});
