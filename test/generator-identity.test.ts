// The generator record (design-pr8 2.8, stage K1).
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  describeGenerator,
  fixedGeneratorRef,
  GENERATOR_CONTRACT,
  generatorRef,
  cachedTreeDigest,
  packageTreeDigest,
  parseGeneratorRef,
  sameOutput,
  treeDigestCachePath,
  type GeneratorRef,
} from "../src/generator-identity.js";
import { treeDigest } from "../src/kit/manifest.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-generator-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("GeneratorRef", () => {
  it("names the running build: version, contract, the checkout's commit and the tree digest", () => {
    const ref = generatorRef();
    expect(ref).toMatchObject({ name: "lockstep", contract: GENERATOR_CONTRACT });
    expect(ref.tree).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(generatorRef()).toBe(ref);
    // This checkout has no dist/src/build-info.json: a checkout build, version 0.0.0-dev, commit from HEAD.
    expect(ref.version).toBe("0.0.0-dev");
    const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
    if (head.status === 0) expect(ref.commit).toBe(head.stdout.trim());
  });

  it("reads the format 1 shape as contract 0 with no tree, and refuses a forged record", () => {
    expect(parseGeneratorRef(undefined)).toBeUndefined();
    expect(parseGeneratorRef({ name: "lockstep", version: "0.2.0", action: `EfeDurmaz16/lockstep@${"a".repeat(40)}` })).toEqual({ name: "lockstep", version: "0.2.0", contract: 0 });
    const ref: GeneratorRef = { name: "lockstep", version: "0.4.1", contract: 7, commit: "6f9db3e".padEnd(40, "0"), tree: `sha256:${"1".repeat(64)}` };
    expect(parseGeneratorRef(JSON.parse(JSON.stringify(ref)))).toEqual(ref);
    expect(() => parseGeneratorRef({ ...ref, name: "other" })).toThrow(/name/);
    expect(() => parseGeneratorRef({ ...ref, commit: "main" })).toThrow(/commit/);
    expect(() => parseGeneratorRef({ ...ref, tree: undefined })).toThrow(/tree/);
    expect(() => parseGeneratorRef({ ...ref, contract: -1 })).toThrow(/contract/);
  });

  it("describes a build by its commit, or its tree when it has none", () => {
    expect(describeGenerator({ name: "lockstep", version: "0.4.1", contract: 7, commit: "6f9db3e".padEnd(40, "0"), tree: `sha256:${"1".repeat(64)}` })).toBe("Lockstep 0.4.1 (contract 7, build 6f9db3e)");
    expect(describeGenerator({ name: "lockstep", version: "0.4.1", contract: 7, tree: `sha256:${"ab".repeat(32)}` })).toBe("Lockstep 0.4.1 (contract 7, tree abababababab)");
    expect(describeGenerator({ name: "lockstep", version: "0.2.0", contract: 0 })).toBe("Lockstep 0.2.0 (contract 0)");
  });

  it("expects the same output from an equal contract and an equal major.minor", () => {
    const base: GeneratorRef = { name: "lockstep", version: "0.4.1", contract: 7 };
    expect(sameOutput(base, { ...base, version: "0.4.9", commit: "f".repeat(40) })).toBe(true);
    expect(sameOutput(base, { ...base, version: "0.5.0" })).toBe(false);
    expect(sameOutput(base, { ...base, contract: 8 })).toBe(false);
    expect(fixedGeneratorRef().contract).toBe(GENERATOR_CONTRACT);
  });

  it("gives a packed tarball and its unpacked tree the same tree digest", () => {
    const pkg = join(scratch, "pkg");
    mkdirSync(join(pkg, "dist", "src", "kit"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), `${JSON.stringify({ name: "lockstep", version: "0.4.1", files: ["dist/src"] }, null, 2)}\n`);
    writeFileSync(join(pkg, "dist", "src", "cli.js"), "export {};\n");
    writeFileSync(join(pkg, "dist", "src", "kit", "verify.js"), "export const x = 1;\n");
    writeFileSync(join(pkg, "dist", "src", "build-info.json"), `${JSON.stringify({ version: "0.4.1", commit: "a".repeat(40) })}\n`);
    writeFileSync(join(pkg, "README.md"), "not in the tree\n");
    const out = join(scratch, "out");
    mkdirSync(out);
    const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", out], {
      cwd: pkg,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: scratch, npm_config_userconfig: join(scratch, "npmrc"), npm_config_cache: join(scratch, "npm-cache"), npm_config_update_notifier: "false" },
    });
    expect(packed.status, packed.stderr).toBe(0);
    // npm 10 prints an array of results; npm 11.19 prints an object keyed by package name.
    const parsed = JSON.parse(packed.stdout) as Array<{ filename: string }> | Record<string, { filename: string }>;
    const [result] = Array.isArray(parsed) ? parsed : Object.values(parsed);
    const unpacked = join(scratch, "unpacked");
    mkdirSync(unpacked);
    expect(spawnSync("tar", ["-xzf", join(out, result!.filename), "-C", unpacked]).status).toBe(0);
    const inTarball = join(unpacked, "package");
    expect(readFileSync(join(inTarball, "dist", "src", "build-info.json"), "utf8")).toContain("a".repeat(40));
    expect(packageTreeDigest(inTarball)).toBe(packageTreeDigest(pkg));
    expect(treeDigest(inTarball)).toBe(packageTreeDigest(pkg));
    // The README is not part of the generator tree; a byte under dist/src is.
    writeFileSync(join(pkg, "README.md"), "changed\n");
    expect(packageTreeDigest(pkg)).toBe(packageTreeDigest(inTarball));
    writeFileSync(join(pkg, "dist", "src", "cli.js"), "export {}; \n");
    expect(packageTreeDigest(pkg)).not.toBe(packageTreeDigest(inTarball));
  }, 60_000);

  describe("cachedTreeDigest", () => {
    // A whole second, so utimes can put it back exactly.
    const MTIME = 1_700_000_000;
    function tree(name: string): string {
      const root = join(scratch, name);
      mkdirSync(join(root, "dist", "src"), { recursive: true });
      writeFileSync(join(root, "package.json"), `${JSON.stringify({ name: "lockstep", version: "0.4.1" })}\n`);
      writeFileSync(join(root, "dist", "src", "cli.js"), "export const a = 1;\n");
      utimesSync(join(root, "dist", "src", "cli.js"), MTIME, MTIME);
      return root;
    }
    const forged = `sha256:${"f".repeat(64)}`;
    function forge(root: string): void {
      const record = JSON.parse(readFileSync(treeDigestCachePath(root), "utf8")) as { key: string; tree: string };
      writeFileSync(treeDigestCachePath(root), JSON.stringify({ ...record, tree: forged }));
    }

    it("is packageTreeDigest, and a later start with the same stat reads the record instead of hashing", () => {
      const root = tree("cached-same");
      expect(cachedTreeDigest(root)).toBe(packageTreeDigest(root));
      expect(existsSync(treeDigestCachePath(root))).toBe(true);
      // The record is what answers: a record with another digest under the same key is returned as is.
      forge(root);
      expect(cachedTreeDigest(root)).toBe(forged);
    });

    it("hashes again when a file is rewritten with the same size and its mtime put back (ctime moved), or a file is added", async () => {
      const root = tree("cached-moved");
      const file = join(root, "dist", "src", "cli.js");
      cachedTreeDigest(root);
      forge(root);
      const before = lstatSync(file, { bigint: true });
      // Coarse ctime clocks (some Linux file systems tick every few ms) must see a later time.
      await new Promise((resolve) => setTimeout(resolve, 30));
      writeFileSync(file, "export const b = 1;\n");
      utimesSync(file, MTIME, MTIME);
      const after = lstatSync(file, { bigint: true });
      expect([after.dev, after.ino, after.size, after.mtimeNs]).toEqual([before.dev, before.ino, before.size, before.mtimeNs]);
      expect(after.ctimeNs).not.toBe(before.ctimeNs);
      expect(cachedTreeDigest(root)).toBe(packageTreeDigest(root));
      forge(root);
      writeFileSync(join(root, "dist", "src", "more.js"), "export {};\n");
      expect(cachedTreeDigest(root)).toBe(packageTreeDigest(root));
      expect(cachedTreeDigest(root)).not.toBe(forged);
    });
  });
});
