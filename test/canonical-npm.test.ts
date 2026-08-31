import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { renderCanonicalNpmScript } from "../src/canonical-npm.js";

interface TestEntry {
  name: string;
  body: string;
  type?: number;
  paxSize?: number;
}

function octal(header: Buffer, start: number, length: number, value: number): void {
  header.write(value.toString(8).padStart(length - 1, "0"), start, length - 1, "ascii");
}

function testTar(entries: TestEntry[], variant: number): Buffer {
  const chunks: Buffer[] = [];
  const append = (name: string, body: Buffer, type: number, prefix = ""): void => {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, "utf8");
    header.write(prefix, 345, 155, "utf8");
    octal(header, 100, 8, variant ? 0o600 : 0o644);
    octal(header, 108, 8, variant ? 501 : 0);
    octal(header, 116, 8, variant ? 20 : 0);
    octal(header, 124, 12, body.length);
    octal(header, 136, 12, variant ? 1_800_000_000 : 1);
    header.fill(32, 148, 156);
    header[156] = type;
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    header.write(variant ? "developer" : "", 265, 32, "ascii");
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(checksum.toString(8).padStart(6, "0"), 148, 6, "ascii");
    header[154] = 0;
    header[155] = 32;
    chunks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  };
  const paxRecord = (key: string, value: string): Buffer => {
    const payload = ` ${key}=${value}\n`;
    let length = Buffer.byteLength(payload) + 1;
    while (Buffer.byteLength(payload) + String(length).length !== length) length = Buffer.byteLength(payload) + String(length).length;
    return Buffer.from(String(length) + payload);
  };
  for (const entry of entries) {
    const body = Buffer.from(entry.body);
    const slash = entry.name.lastIndexOf("/");
    const prefix = slash > 0 ? entry.name.slice(0, slash) : "";
    const name = slash > 0 ? entry.name.slice(slash + 1) : entry.name;
    if (Buffer.byteLength(entry.name) <= 100) {
      append(entry.name, body, entry.type ?? 48);
    } else if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) {
      append(name, body, entry.type ?? 48, prefix);
    } else {
      const pax = Buffer.concat([
        paxRecord("path", entry.name),
        paxRecord("mtime", "499162500"),
        paxRecord("size", String(entry.paxSize ?? body.length)),
      ]);
      append("package/pax", pax, 120);
      append("package/placeholder", body, entry.type ?? 48);
    }
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

function runCanonicalizer(script: string, archive: string): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [script, archive], { encoding: "utf8" });
}

describe("canonical npm archives", () => {
  it("normalizes tar order, metadata, and gzip bytes", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-canonical-npm-"));
    const script = join(root, "canonicalize.mjs");
    const left = join(root, "left.tgz");
    const right = join(root, "right.tgz");
    writeFileSync(script, renderCanonicalNpmScript(), { mode: 0o600 });
    const files = [
      { name: "package/package.json", body: "{}\n" },
      { name: "package/bin/tool.mjs", body: "console.log('ok')\n" },
      { name: `package/src/${"a".repeat(80)}/${"b".repeat(40)}.js`, body: "export {}\n" },
      { name: `package/bin/${"c".repeat(105)}.mjs`, body: "process.exit(0)\n" },
    ];
    writeFileSync(left, gzipSync(testTar(files, 0), { level: 1, mtime: 0 }));
    writeFileSync(right, gzipSync(testTar([...files].reverse(), 1), { level: 9, mtime: 0 }));

    expect(runCanonicalizer(script, left).status).toBe(0);
    expect(runCanonicalizer(script, right).status).toBe(0);
    expect(readFileSync(left)).toEqual(readFileSync(right));
    const once = readFileSync(left);
    expect(runCanonicalizer(script, left).status).toBe(0);
    expect(readFileSync(left)).toEqual(once);
    const tar = gunzipSync(readFileSync(left));
    expect(tar.toString("utf8")).toContain(`path=package/bin/${"c".repeat(105)}.mjs\n`);
    expect(tar.toString("utf8")).toContain("a".repeat(80));
  });

  it("rejects links and traversal instead of changing package meaning", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-canonical-npm-reject-"));
    const script = join(root, "canonicalize.mjs");
    writeFileSync(script, renderCanonicalNpmScript(), { mode: 0o600 });
    for (const [name, type] of [["package/../secret", 48], ["package/link", 50]] as const) {
      const archive = join(root, `${type}.tgz`);
      writeFileSync(archive, gzipSync(testTar([{ name, body: "x", type }], 0), { mtime: 0 }));
      const result = runCanonicalizer(script, archive);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("cannot canonicalize npm archive");
    }
    const mismatched = join(root, "pax-size.tgz");
    writeFileSync(mismatched, gzipSync(testTar([{
      name: `package/bin/${"x".repeat(105)}.mjs`,
      body: "x",
      paxSize: 2,
    }], 0), { mtime: 0 }));
    const result = runCanonicalizer(script, mismatched);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("PAX size differs");
  });
});
