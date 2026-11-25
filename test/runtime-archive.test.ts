import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { ArchiveRefused, untarGz, unzip, type ArchiveLimits } from "../src/runtime/archive.js";
import { deflatedZeros, listTree, tarGz, writeManyEmptyEntries, zipBytes } from "./helpers/runtime-archives.js";

const MiB = 1024 * 1024;
const LIMITS: ArchiveLimits = { maxBytes: 500 * MiB, maxFiles: 200_000, maxFileBytes: 100 * MiB, maxPathLength: 4096 };
const root = mkdtempSync(join(tmpdir(), "lockstep-runtime-archive-"));
let counter = 0;

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A fresh parent dir holding the archive and a sibling marker; `out` is the target. */
function stage(file: string, bytes: Buffer): { parent: string; archive: string; out: string } {
  const parent = join(root, `case-${(counter += 1)}`);
  mkdirSync(parent);
  writeFileSync(join(parent, "sibling.txt"), "untouched");
  const archive = join(parent, file);
  writeFileSync(archive, bytes);
  return { parent, archive, out: join(parent, "out") };
}

/** Everything in the parent outside `out/` is the same before and after. */
function outsideOut(parent: string): string[] {
  return listTree(parent).filter((path) => !path.startsWith("out/"));
}

async function refused(run: Promise<unknown>): Promise<ArchiveRefused> {
  try {
    await run;
  } catch (error) {
    if (error instanceof ArchiveRefused) return error;
    throw error;
  }
  throw new Error("the archive was not refused");
}

describe("runtime tar.gz reader", () => {
  it("writes files and directories and skips ../, absolute paths, symlinks and hardlinks", async () => {
    const { parent, archive, out } = stage("a.tgz", tarGz([
      { name: "package/", type: "5" },
      { name: "package/index.js", data: Buffer.from("export {};\n") },
      { name: "../escape.txt", data: Buffer.from("escaped") },
      { name: "package/../../escape2.txt", data: Buffer.from("escaped") },
      { name: "/tmp/lockstep-absolute-escape.txt", data: Buffer.from("escaped") },
      { name: "package/link", type: "2", linkname: "/etc" },
      { name: "package/link/passwd", data: Buffer.from("not through the link") },
      { name: "package/hard", type: "1", linkname: "/etc/passwd" },
      { name: "package/fifo", type: "6" },
      { name: "package/sparse", type: "S", data: Buffer.from("sparse map") },
      { name: "package/run.sh", data: Buffer.from("#!/bin/sh\n"), mode: 0o755 },
    ]));
    const before = outsideOut(parent);
    const result = await untarGz(archive, out, LIMITS);
    expect(outsideOut(parent)).toEqual(before);
    expect(existsSync("/tmp/lockstep-absolute-escape.txt")).toBe(false);
    expect(listTree(out)).toEqual(["package/", "package/index.js", "package/link/", "package/link/passwd", "package/run.sh"]);
    expect(readFileSync(join(out, "package/index.js"), "utf8")).toBe("export {};\n");
    expect(result.files).toBe(3);
    expect(result.skipped).toEqual([
      { path: "../escape.txt", why: "outside" },
      { path: "package/../../escape2.txt", why: "outside" },
      { path: "/tmp/lockstep-absolute-escape.txt", why: "outside" },
      { path: "package/link", why: "symlink" },
      { path: "package/hard", why: "hardlink" },
      { path: "package/fifo", why: "device" },
      { path: "package/sparse", why: "unsupported" },
    ]);
  });

  it("refuses a 2 GiB declared entry before reading its data, and writes nothing", async () => {
    const { parent, archive, out } = stage("big.tgz", tarGz([{ name: "big.bin", declaredSize: 2 * 1024 * MiB }], { end: false }));
    const before = outsideOut(parent);
    const error = await refused(untarGz(archive, out, LIMITS));
    expect(error.code).toBe("too-large");
    expect(error.message).toMatch(/^refused: /);
    expect(existsSync(out)).toBe(false);
    expect(outsideOut(parent)).toEqual(before);
  });

  it("refuses 300,000 empty entries at the file limit, and writes nothing", async () => {
    const parent = join(root, `case-${(counter += 1)}`);
    mkdirSync(parent);
    const archive = join(parent, "many.tgz");
    await writeManyEmptyEntries(archive, 300_000);
    const before = listTree(parent);
    const error = await refused(untarGz(archive, join(parent, "out"), LIMITS));
    expect(error.code).toBe("too-many");
    expect(listTree(parent)).toEqual(before);
  });

  it("refuses a path over the length limit, data past the byte limit, and a truncated archive", async () => {
    const long = stage("long.tgz", tarGz([{ name: "a".repeat(90), data: Buffer.from("x") }]));
    expect((await refused(untarGz(long.archive, long.out, { ...LIMITS, maxPathLength: 64 }))).code).toBe("path");
    const total = stage("total.tgz", tarGz([{ name: "a", data: Buffer.alloc(4096) }, { name: "b", data: Buffer.alloc(4096) }]));
    expect((await refused(untarGz(total.archive, total.out, { ...LIMITS, maxBytes: 6000 }))).code).toBe("too-large");
    expect(existsSync(total.out)).toBe(false);
    const cut = tarGz([{ name: "a", data: Buffer.alloc(4096, 1) }], { end: false });
    const truncated = stage("cut.tgz", gzipPrefix(cut));
    expect((await refused(untarGz(truncated.archive, truncated.out, LIMITS))).code).toBe("format");
  });
});

/** A gzip of the first 1,000 bytes of the tar inside `full`: an entry cut in the middle. */
function gzipPrefix(full: Buffer): Buffer {
  return gzipSync(gunzipSync(full).subarray(0, 1000));
}

describe("runtime zip reader", () => {
  it("writes stored and deflated entries and skips ../, absolute paths and symlinks", async () => {
    const { parent, archive, out } = stage("a.whl", zipBytes([
      { name: "pkg/", method: 0 },
      { name: "pkg/__init__.py", data: Buffer.from("VERSION = '1'\n") },
      { name: "pkg/stored.txt", data: Buffer.from("stored"), method: 0 },
      { name: "../evil.py", data: Buffer.from("escaped") },
      { name: "/abs/evil.py", data: Buffer.from("escaped") },
      { name: "pkg\\..\\..\\evil2.py", data: Buffer.from("escaped") },
      { name: "pkg/link", data: Buffer.from("/etc/passwd"), method: 0, unixMode: 0o120777 },
    ]));
    const before = outsideOut(parent);
    const result = await unzip(archive, out, LIMITS);
    expect(outsideOut(parent)).toEqual(before);
    expect(listTree(out)).toEqual(["pkg/", "pkg/__init__.py", "pkg/stored.txt"]);
    expect(readFileSync(join(out, "pkg/__init__.py"), "utf8")).toBe("VERSION = '1'\n");
    expect(result).toMatchObject({ files: 2, bytes: 20 });
    expect(result.skipped).toEqual([
      { path: "../evil.py", why: "outside" },
      { path: "/abs/evil.py", why: "outside" },
      { path: "pkg\\..\\..\\evil2.py", why: "outside" },
      { path: "pkg/link", why: "symlink" },
    ]);
  });

  it("stops an entry that declares 1 KiB and inflates to 1 GiB at its declared size", async () => {
    const bomb = await deflatedZeros(1024 * MiB);
    const { parent, archive, out } = stage("bomb.zip", zipBytes([{ name: "bomb.bin", compressed: bomb, declaredSize: 1024, crc: 0 }]));
    const before = outsideOut(parent);
    const started = Date.now();
    const error = await refused(unzip(archive, out, LIMITS));
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(error.code).toBe("too-large");
    expect(error.message).toMatch(/^refused: bomb\.bin declares 1024 bytes and inflates to more/);
    expect(outsideOut(parent)).toEqual(before);
  });

  it("refuses too many entries, an unknown method and a bad CRC before or while writing", async () => {
    const many = stage("many.zip", zipBytes(Array.from({ length: 11 }, (_, index) => ({ name: `f${index}`, data: Buffer.from("x") }))));
    expect((await refused(unzip(many.archive, many.out, { ...LIMITS, maxFiles: 10 }))).code).toBe("too-many");
    expect(existsSync(many.out)).toBe(false);
    const bzip = stage("bz.zip", zipBytes([{ name: "a", data: Buffer.from("x"), method: 12, compressed: Buffer.from("x") }]));
    expect((await refused(unzip(bzip.archive, bzip.out, LIMITS))).code).toBe("format");
    const bad = stage("crc.zip", zipBytes([{ name: "a", data: Buffer.from("hello"), crc: 1234 }]));
    expect((await refused(unzip(bad.archive, bad.out, LIMITS))).code).toBe("format");
    const declared = stage("declared.zip", zipBytes([{ name: "a", data: Buffer.alloc(10), declaredSize: 200 * MiB }]));
    expect((await refused(unzip(declared.archive, declared.out, LIMITS))).code).toBe("too-large");
  });
});
