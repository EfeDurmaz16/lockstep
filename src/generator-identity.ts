import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Digest } from "./source/document.js";

/**
 * Which Lockstep wrote a kit (design-pr8 2.8, decision F10). `artifact-manifest.json` records it, so
 * `lockstep verify` can tell "a person or an input changed something" from "another generator wrote
 * this", and the action can install exactly the generator a kit names.
 *
 * The record is the generator's, never the machine's: the package version, a contract number, the
 * commit the generator was built from and a digest of the generator's own file tree. Everyone who
 * installs one version records the same four values, so a kit's bytes still do not depend on where it
 * was generated. Earlier the record held no commit at all ("never a build path or a git commit"): a
 * kit cannot pin the commit that holds it, and the action pin moved with every generator change. F10
 * reverses that for the generator's own build commit, which is fixed per release and is not the kit's.
 *
 * The version string appears in a kit only inside artifact-manifest.json (test/kit-manifest.test.ts).
 */

/**
 * Bumped by hand, in the same commit, whenever unchanged inputs give different kit bytes.
 * scripts/contract-guard.mjs fails a diff that changes test/fixtures/quality/golden.json without
 * changing this number. Contract 0 is a record written before the contract existed.
 *
 * 1: artifact-manifest.json format 2 (this record, input digests, git blob ids).
 * 2: kit hygiene files (SECURITY.md, sbom.cdx.json, package-lock.json, ci/requirements-build.txt) and the release
 *    workflow that uses them (npm ci, hashed build toolchain, SBOM attached, timeout-minutes on every job).
 * 3: the release workflow builds the Python package from a copy of the files the sdist lists, outside the work
 *    tree (hatchling adds the nearest .gitignore), and kits pin the thin action at its own commit.
 */
export const GENERATOR_CONTRACT = 3;

export interface GeneratorRef {
  name: "lockstep";
  /** Package version; "0.0.0-dev" for a checkout build (no dist/src/build-info.json). */
  version: string;
  contract: number;
  /**
   * 40 hex build commit: dist/src/build-info.json, which release/pack.mjs writes. A checkout build
   * reads its checkout's HEAD instead, so a laptop's message still names the build (CG-09).
   */
  commit?: string;
  /**
   * sha256 over "<sha256 of file>  <path>\n" for package.json and every file under dist/src, sorted by
   * path. The action recomputes it. Absent only in a record read from the format 1 shape.
   */
  tree?: Digest;
}

/** @deprecated The format 1 name of GeneratorRef; src/legacy-emit/kit.ts still names it. */
export type GeneratorIdentity = GeneratorRef;

/** What release/pack.mjs writes into the packed tree before `npm pack`. */
export const BUILD_INFO_FILE = "build-info.json";

const DEV_VERSION = "0.0.0-dev";
const VERSION = /^[0-9A-Za-z.+-]{1,64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** The folder of the running Lockstep package: the nearest package.json named lockstep above this module. */
function packageRoot(): string | undefined {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const path = join(dir, "package.json");
    if (existsSync(path)) {
      try {
        const pkg = JSON.parse(readFileSync(path, "utf8")) as { name?: unknown };
        if (pkg.name === "lockstep") return dir;
      } catch {
        // keep walking
      }
    }
    dir = dirname(dir);
  }
  return undefined;
}

let cachedVersion: string | undefined;

/** The running Lockstep's package version (package.json), for --version and the user agent. */
export function lockstepVersion(): string {
  if (cachedVersion) return cachedVersion;
  const root = packageRoot();
  try {
    const version = root ? (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: unknown }).version : undefined;
    cachedVersion = typeof version === "string" ? version : "unknown";
  } catch {
    cachedVersion = "unknown";
  }
  return cachedVersion;
}

function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function byPath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The digest of a Lockstep package tree: package.json and every regular file under dist/src, as the
 * packed tarball holds them. A link is not followed. The same for a packed tarball and its unpacked
 * folder (test/generator-identity.test.ts).
 */
export function packageTreeDigest(root: string): Digest {
  return digestOfFiles(root, treeFiles(root));
}

/** The files packageTreeDigest reads, sorted by path. */
function treeFiles(root: string): string[] {
  const files: string[] = [];
  const pkg = join(root, "package.json");
  if (existsSync(pkg) && lstatSync(pkg).isFile()) files.push("package.json");
  const walk = (rel: string): void => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  walk("dist/src");
  return files.sort(byPath);
}

function digestOfFiles(root: string, files: readonly string[]): Digest {
  const hash = createHash("sha256");
  for (const path of files) hash.update(`${sha256Hex(readFileSync(join(root, path)))}  ${path}\n`);
  return `sha256:${hash.digest("hex")}`;
}

/** Where cachedTreeDigest keeps its record: beside dist/src, outside the files the digest covers. */
export function treeDigestCachePath(root: string): string {
  return join(root, "dist", ".tree-digest.json");
}

/**
 * packageTreeDigest, remembered across processes. Reading and hashing the 11 MB of dist/src costs about 20 ms a
 * start; a stat of each file costs about 8. The record is keyed on every file's path, device, inode, size, mtime
 * and ctime (nanoseconds): a write to any file moves its ctime, and an added or removed file changes the list,
 * so a changed tree is always hashed again. The key is the stat taken before the read, so a file rewritten while
 * it is hashed leaves a key that no longer matches. A record that cannot be written (a read-only install) only
 * means the next start hashes again.
 */
export function cachedTreeDigest(root: string): Digest {
  const files = treeFiles(root);
  const stamp = createHash("sha256");
  for (const path of files) {
    const stat = lstatSync(join(root, path), { bigint: true });
    stamp.update(`${path}\u0000${stat.dev}\u0000${stat.ino}\u0000${stat.size}\u0000${stat.mtimeNs}\u0000${stat.ctimeNs}\n`);
  }
  const key = stamp.digest("hex");
  const cache = treeDigestCachePath(root);
  try {
    const record = JSON.parse(readFileSync(cache, "utf8")) as { key?: unknown; tree?: unknown };
    if (record.key === key && typeof record.tree === "string" && DIGEST.test(record.tree)) return record.tree as Digest;
  } catch {
    // No record, or not one we wrote: hash.
  }
  const tree = digestOfFiles(root, files);
  const tmp = `${cache}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ key, tree })}\n`);
    renameSync(tmp, cache);
  } catch {
    rmSync(tmp, { force: true });
  }
  return tree;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** HEAD of the git checkout at `root`, read from the files (no git process). Undefined outside a checkout. */
function checkoutCommit(root: string): string | undefined {
  const dotGit = join(root, ".git");
  let gitDir: string;
  try {
    if (lstatSync(dotGit).isDirectory()) gitDir = dotGit;
    else {
      // A worktree: ".git" is a file that names the real git dir.
      const named = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) ?? "")?.[1]?.trim();
      if (!named) return undefined;
      gitDir = resolve(root, named);
    }
  } catch {
    return undefined;
  }
  const head = readText(join(gitDir, "HEAD"))?.trim();
  if (!head) return undefined;
  if (COMMIT.test(head)) return head;
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  if (!ref) return undefined;
  const commonText = readText(join(gitDir, "commondir"))?.trim();
  const common = commonText ? resolve(gitDir, commonText) : gitDir;
  for (const dir of [gitDir, common]) {
    const loose = readText(join(dir, ref))?.trim();
    if (loose && COMMIT.test(loose)) return loose;
  }
  for (const line of (readText(join(common, "packed-refs")) ?? "").split("\n")) {
    const [sha, name] = line.trim().split(" ");
    if (name === ref && sha && COMMIT.test(sha)) return sha;
  }
  return undefined;
}

/** dist/src/build-info.json of a packed build: { version, commit }. */
function buildInfo(root: string): { version?: string; commit?: string } | undefined {
  const text = readText(join(root, "dist", "src", BUILD_INFO_FILE));
  if (text === undefined) return undefined;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    return {
      ...(typeof raw.version === "string" && VERSION.test(raw.version) ? { version: raw.version } : {}),
      ...(typeof raw.commit === "string" && COMMIT.test(raw.commit) ? { commit: raw.commit } : {}),
    };
  } catch {
    return undefined;
  }
}

let cachedRef: GeneratorRef | undefined;

/** The running generator. Reads build-info.json and the tree digest (cachedTreeDigest) once per process. */
export function generatorRef(): GeneratorRef {
  if (cachedRef) return cachedRef;
  const root = packageRoot();
  const info = root ? buildInfo(root) : undefined;
  const commit = info ? info.commit : root ? checkoutCommit(root) : undefined;
  cachedRef = {
    name: "lockstep",
    version: info?.version ?? DEV_VERSION,
    contract: GENERATOR_CONTRACT,
    ...(commit ? { commit } : {}),
    tree: root ? cachedTreeDigest(root) : `sha256:${sha256Hex("")}`,
  };
  return cachedRef;
}

/**
 * A record that does not depend on the build, for kits whose bytes are compared across builds (the
 * quality golden): golden.json then moves only when kit bytes or GENERATOR_CONTRACT move.
 */
export function fixedGeneratorRef(version = "0.0.0-golden"): GeneratorRef {
  return { name: "lockstep", version, contract: GENERATOR_CONTRACT, tree: `sha256:${"0".repeat(64)}` };
}

/** @deprecated generatorRef(). The action pin is an input of the record now (inputs.pins), not part of the generator. */
export function generatorIdentity(_action?: string): GeneratorRef {
  return generatorRef();
}

/**
 * Parse the `generator` field of an artifact manifest. Undefined when absent. The format 1 shape
 * ({ name, version, action? }) reads as contract 0 with no tree. A malformed value throws: a forged
 * record must not read as a real one.
 */
export function parseGeneratorRef(raw: unknown): GeneratorRef | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("artifact manifest generator must be an object");
  const record = raw as Record<string, unknown>;
  if (record.name !== "lockstep") throw new Error("artifact manifest generator name must be lockstep");
  if (typeof record.version !== "string" || !VERSION.test(record.version)) throw new Error("artifact manifest generator version is invalid");
  if (record.contract === undefined) {
    // Format 1: { name, version, action? }. The action pin was the kit's CI pin, not the generator's.
    if (record.action !== undefined && typeof record.action !== "string") throw new Error("artifact manifest generator action is invalid");
    return { name: "lockstep", version: record.version, contract: 0 };
  }
  if (!Number.isSafeInteger(record.contract) || (record.contract as number) < 0) throw new Error("artifact manifest generator contract is invalid");
  if (record.commit !== undefined && (typeof record.commit !== "string" || !COMMIT.test(record.commit))) throw new Error("artifact manifest generator commit must be 40 hex");
  if (typeof record.tree !== "string" || !DIGEST.test(record.tree)) throw new Error("artifact manifest generator tree must be a sha256 digest");
  return {
    name: "lockstep",
    version: record.version,
    contract: record.contract as number,
    ...(typeof record.commit === "string" ? { commit: record.commit } : {}),
    tree: record.tree as Digest,
  };
}

/** "Lockstep 0.4.1 (contract 7, build 6f9db3e)"; a build with no commit names its tree digest instead. */
export function describeGenerator(ref: GeneratorRef): string {
  const build = ref.commit ? `, build ${ref.commit.slice(0, 7)}` : ref.tree ? `, tree ${ref.tree.slice("sha256:".length, "sha256:".length + 12)}` : "";
  return `Lockstep ${ref.version} (contract ${ref.contract}${build})`;
}

function majorMinor(version: string): string {
  const match = /^(\d+)\.(\d+)\./.exec(version);
  return match ? `${match[1]}.${match[2]}` : version;
}

/** Whether two generators are expected to write the same bytes from the same inputs: equal contract and equal major.minor. */
export function sameOutput(a: GeneratorRef, b: GeneratorRef): boolean {
  return a.contract === b.contract && majorMinor(a.version) === majorMinor(b.version);
}
