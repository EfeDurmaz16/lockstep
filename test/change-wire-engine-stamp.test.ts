// The cached oasdiff binary is hashed once and then trusted by its stat; a rewrite of the file is hashed again
// and refused, even one that keeps the size and puts the mtime back.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const hashes = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/kit/manifest.js", async (original) => {
  const real = await original<typeof import("../src/kit/manifest.js")>();
  return {
    ...real,
    sha256Hex: (bytes: Parameters<typeof real.sha256Hex>[0]) => {
      hashes.count += 1;
      return real.sha256Hex(bytes);
    },
  };
});

const { cachedBinaryPath, resolveEngine, verifiedStampPath } = await import("../src/change/wire/engine.js");
const { OASDIFF_PIN } = await import("../src/change/wire/pin.js");
const { createRuntimeContext } = await import("../src/runtime/context.js");

const STUB = join(import.meta.dirname, "helpers/oasdiff-stub.mjs");
const PLATFORM = "darwin-arm64" as const;
// A whole second, so utimes can put it back exactly.
const MTIME = 1_700_000_000;

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  hashes.count = 0;
});

function cachedStub(): { runtime: ReturnType<typeof createRuntimeContext>; bin: string; pin: typeof OASDIFF_PIN } {
  const root = mkdtempSync(join(tmpdir(), "lockstep-wire-stamp-"));
  roots.push(root);
  const runtime = createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(root, "cache") });
  const bin = cachedBinaryPath(runtime, PLATFORM);
  mkdirSync(join(bin, ".."), { recursive: true });
  copyFileSync(STUB, bin);
  chmodSync(bin, 0o755);
  utimesSync(bin, MTIME, MTIME);
  const sha = createHash("sha256").update(readFileSync(bin)).digest("hex");
  return { runtime, bin, pin: { ...OASDIFF_PIN, binarySha256: { ...OASDIFF_PIN.binarySha256, [PLATFORM]: sha } } };
}

describe("the verified stamp of the cached oasdiff binary", () => {
  it("hashes the binary on the first start only while its stat is unchanged", async () => {
    const { runtime, bin, pin } = cachedStub();
    const first = await resolveEngine(runtime, { platform: PLATFORM, offline: true }, pin);
    expect(first).toMatchObject({ kind: "oasdiff", info: { from: "cache", sha256: pin.binarySha256[PLATFORM] } });
    expect(hashes.count).toBe(1);
    expect(existsSync(verifiedStampPath(bin))).toBe(true);
    for (let start = 0; start < 3; start += 1) {
      const again = await resolveEngine(runtime, { platform: PLATFORM, offline: true }, pin);
      expect(again).toMatchObject({ kind: "oasdiff", path: bin, info: { from: "cache", sha256: pin.binarySha256[PLATFORM] } });
    }
    expect(hashes.count).toBe(1);
  });

  it("refuses a binary rewritten in place with the same size and its mtime put back: ctime moved, so it is hashed again", async () => {
    const { runtime, bin, pin } = cachedStub();
    expect((await resolveEngine(runtime, { platform: PLATFORM, offline: true }, pin)).kind).toBe("oasdiff");
    const before = lstatSync(bin, { bigint: true });
    // Coarse ctime clocks (some Linux file systems tick every few ms) must see a later time.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const bytes = readFileSync(bin);
    const tampered = Buffer.from(bytes);
    tampered[tampered.length - 2] = tampered[tampered.length - 2] === 0x20 ? 0x09 : 0x20;
    writeFileSync(bin, tampered);
    utimesSync(bin, MTIME, MTIME);
    const after = lstatSync(bin, { bigint: true });
    // Everything a cheap key could read is the same except ctime.
    expect([after.dev, after.ino, after.size, after.mtimeNs]).toEqual([before.dev, before.ino, before.size, before.mtimeNs]);
    expect(after.ctimeNs).not.toBe(before.ctimeNs);

    hashes.count = 0;
    const engine = await resolveEngine(runtime, { platform: PLATFORM, offline: true }, pin);
    expect(hashes.count).toBe(1);
    expect(engine).toMatchObject({ kind: "native", info: { why: "no-binary" } });
    expect(existsSync(bin)).toBe(false);
    expect(existsSync(verifiedStampPath(bin))).toBe(false);
    await expect(resolveEngine(runtime, { platform: PLATFORM, offline: true, engine: "oasdiff" }, pin)).rejects.toMatchObject({ name: "EngineRefused", code: "download" });
  });

  it("hashes again when the stamp names another sha256 than the pin", async () => {
    const { runtime, bin, pin } = cachedStub();
    expect((await resolveEngine(runtime, { platform: PLATFORM, offline: true }, pin)).kind).toBe("oasdiff");
    const stamp = JSON.parse(readFileSync(verifiedStampPath(bin), "utf8")) as { key: string; sha256: string };
    writeFileSync(verifiedStampPath(bin), JSON.stringify({ ...stamp, sha256: "0".repeat(64) }));
    hashes.count = 0;
    expect((await resolveEngine(runtime, { platform: PLATFORM, offline: true }, pin)).kind).toBe("oasdiff");
    expect(hashes.count).toBe(1);
  });
});
