#!/usr/bin/env node
// Cut a Lockstep npm tarball from a git tag, with the version taken from the tag. Nothing is
// published: the tarball is written to --out and its sha256 is printed.
//
//   node release/pack.mjs --tag v0.3.0-rc.0 [--out <dir>] [--keep] [--json]
//   node release/pack.mjs --source <dir> --version 0.3.0-rc.0 [--out <dir>] [--keep] [--json]
//
// --tag exports the tagged tree with `git archive` (tracked files only). --source copies a directory
// that has no git, leaving out .git, node_modules and the top-level dist. Both then run the same
// steps in a scratch folder: stamp the version into the exported package.json (and drop its prepare script,
// which only builds a git checkout), build there with the
// toolchain of the checkout that holds this script (node_modules is linked in for the build and
// unlinked before packing), check that `lockstep --version` prints the stamped version, write
// dist/src/build-info.json ({ version, commit }: what a kit's artifact-manifest.json records as its
// generator, design-pr8 2.8), run `npm pack --ignore-scripts`, unpack the tarball and check that its
// generator tree digest equals the packed folder's, and print the tarball path, its sha256 and the tree
// digest. SHA256SUMS beside the tarball lists the tarball's sha256.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TOOLCHAIN = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "usage: node release/pack.mjs --tag <vX.Y.Z[-pre]> | --source <dir> --version <X.Y.Z[-pre]> [--out <dir>] [--keep] [--json]";
// Semantic version without build metadata: npm keeps a `+build` suffix out of the file name.
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
// The only environment the build and npm see: no token of any kind reaches them.
const ENV_KEEP = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "SOURCE_DATE_EPOCH", "SYSTEMROOT", "COMSPEC", "PATHEXT"];

class UsageError extends Error {}

function parseArgs(argv) {
  // `pnpm release:pack -- --tag v1.2.3` passes the `--` through.
  const args = argv.filter((arg) => arg !== "--");
  const options = { out: process.cwd(), keep: false, json: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = () => {
      const next = args[index + 1];
      if (next === undefined || next.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      index += 1;
      return next;
    };
    if (arg === "--tag") options.tag = value();
    else if (arg === "--source") options.source = resolve(value());
    else if (arg === "--version") options.version = value();
    else if (arg === "--out") options.out = resolve(value());
    else if (arg === "--keep") options.keep = true;
    else if (arg === "--json") options.json = true;
    else throw new UsageError(`unknown option ${arg}`);
  }
  if ((options.tag === undefined) === (options.source === undefined)) throw new UsageError("give exactly one of --tag or --source");
  if (options.tag !== undefined) {
    if (options.version !== undefined) throw new UsageError("--version comes from the tag; drop it");
    if (!options.tag.startsWith("v") || !VERSION.test(options.tag.slice(1))) throw new UsageError(`--tag ${options.tag} is not v<major>.<minor>.<patch>[-<prerelease>]`);
    options.version = options.tag.slice(1);
  } else {
    if (options.version === undefined) throw new UsageError("--source needs --version");
    if (!VERSION.test(options.version)) throw new UsageError(`--version ${options.version} is not <major>.<minor>.<patch>[-<prerelease>]`);
    if (!existsSync(join(options.source, "package.json"))) throw new UsageError(`--source ${options.source} has no package.json`);
  }
  return options;
}

function childEnv(work) {
  const env = {};
  for (const name of ENV_KEEP) if (process.env[name] !== undefined) env[name] = process.env[name];
  // An empty user config: a token in ~/.npmrc is never read, and npm prints no nags.
  const userconfig = join(work, "npmrc");
  if (!existsSync(userconfig)) writeFileSync(userconfig, "");
  return {
    ...env,
    npm_config_userconfig: userconfig,
    npm_config_cache: join(work, "npm-cache"),
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
  };
}

function run(step, command, args, options) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options });
  if (result.error || result.status !== 0) {
    const tail = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim().split("\n").slice(-20).join("\n");
    throw new Error(`${step} failed (${result.error ? result.error.message : `exit ${result.status}`}): ${command} ${args.join(" ")}\n${tail}`);
  }
  return result;
}

/** The tagged tree, exported with git archive into <work>/pkg. */
function exportTag(tag, pkg, work, env) {
  const commit = run(`find tag ${tag}`, "git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`], { cwd: TOOLCHAIN, env }).stdout.trim();
  const tar = join(work, "tree.tar");
  run("git archive", "git", ["archive", "--format=tar", `--output=${tar}`, commit], { cwd: TOOLCHAIN, env });
  mkdirSync(pkg);
  run("unpack archive", "tar", ["-xf", tar, "-C", pkg], { env });
  rmSync(tar);
  return commit;
}

/** A directory with no git: copied whole, without .git, node_modules and the top-level dist. */
function copySource(source, pkg) {
  cpSync(source, pkg, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => {
      const rel = relative(source, path);
      if (rel === "") return true;
      const parts = rel.split(sep);
      return !parts.includes(".git") && !parts.includes("node_modules") && parts[0] !== "dist";
    },
  });
}

function stampVersion(pkg, version) {
  const file = join(pkg, "package.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  if (manifest.name !== "lockstep") throw new Error(`${file} names package ${manifest.name}, not lockstep`);
  const was = manifest.version;
  manifest.version = version;
  // prepare builds a git checkout of the package. The tarball ships dist/ built, and npm 10 runs prepare on
  // `npm pack` even with --ignore-scripts, where node_modules is already unlinked and tsc is missing.
  if (manifest.scripts?.prepare !== undefined) delete manifest.scripts.prepare;
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return was;
}

function build(pkg, version, env) {
  const modules = join(TOOLCHAIN, "node_modules");
  if (!existsSync(join(modules, "typescript"))) throw new Error(`${modules} has no typescript; run pnpm install in ${TOOLCHAIN} first`);
  const link = join(pkg, "node_modules");
  if (existsSync(link)) throw new Error(`${link} already exists in the exported tree`);
  symlinkSync(modules, link, "dir");
  try {
    run("build", "npm", ["run", "--silent", "build"], { cwd: pkg, env });
    if (!existsSync(join(pkg, "dist/src/cli.js"))) throw new Error("the build wrote no dist/src/cli.js");
    const printed = run("version check", process.execPath, [join(pkg, "bin/lockstep.mjs"), "--version"], { cwd: pkg, env }).stdout.trim();
    if (printed !== `lockstep ${version}`) throw new Error(`the built CLI prints "${printed}", not "lockstep ${version}"`);
  } finally {
    if (lstatSync(link).isSymbolicLink()) unlinkSync(link);
  }
}

/** dist/src/build-info.json: the version and build commit generatorRef() records. A --source pack has no commit. */
function writeBuildInfo(pkg, version, commit) {
  const info = { version, ...(commit ? { commit } : {}) };
  writeFileSync(join(pkg, "dist", "src", "build-info.json"), `${JSON.stringify(info, null, 2)}\n`);
}

/** The generator tree digest, computed by the packed build's own code (src/generator-identity.ts). */
async function treeDigestOf(pkg, root) {
  const { packageTreeDigest } = await import(pathToFileURL(join(pkg, "dist", "src", "generator-identity.js")).href);
  return packageTreeDigest(root);
}

/** The tree digest of the tarball as an installer sees it: unpacked, package/ as the root. */
async function tarballTreeDigest(pkg, tarball, work, env) {
  const unpacked = join(work, "unpacked");
  rmSync(unpacked, { recursive: true, force: true });
  mkdirSync(unpacked);
  run("unpack tarball", "tar", ["-xzf", tarball, "-C", unpacked], { env });
  return treeDigestOf(pkg, join(unpacked, "package"));
}

function pack(pkg, out, version, env) {
  mkdirSync(out, { recursive: true });
  const packed = run("npm pack", "npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", out], { cwd: pkg, env });
  // npm 10 prints an array of results; npm 11.19 prints an object keyed by package name.
  const parsed = JSON.parse(packed.stdout);
  const [result] = Array.isArray(parsed) ? parsed : Object.values(parsed ?? {});
  if (!result || typeof result.filename !== "string") throw new Error(`npm pack printed no file name: ${packed.stdout.slice(0, 400)}`);
  const tarball = join(out, result.filename);
  const inside = JSON.parse(run("read packed package.json", "tar", ["-xzOf", tarball, "package/package.json"], { env }).stdout);
  if (inside.version !== version) throw new Error(`${tarball} carries version ${inside.version}, not ${version}`);
  const bytes = readFileSync(tarball);
  return { tarball, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: statSync(tarball).size, files: Array.isArray(result.files) ? result.files.length : undefined, integrity: result.integrity };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    return 2;
  }
  const work = mkdtempSync(join(tmpdir(), "lockstep-pack-"));
  try {
    const env = childEnv(work);
    const pkg = join(work, "pkg");
    const commit = options.tag !== undefined ? exportTag(options.tag, pkg, work, env) : (copySource(options.source, pkg), undefined);
    const was = stampVersion(pkg, options.version);
    build(pkg, options.version, env);
    writeBuildInfo(pkg, options.version, commit);
    const tree = await treeDigestOf(pkg, pkg);
    const result = pack(pkg, options.out, options.version, env);
    const packedTree = await tarballTreeDigest(pkg, result.tarball, work, env);
    if (packedTree !== tree) throw new Error(`the tarball's generator tree ${packedTree} differs from the packed folder's ${tree}`);
    const sums = join(options.out, "SHA256SUMS");
    writeFileSync(sums, `${result.sha256}  ${basename(result.tarball)}\n`);
    const report = {
      ...(options.tag !== undefined ? { tag: options.tag, commit } : { source: options.source }),
      version: options.version,
      stampedOver: was,
      ...result,
      tree,
      sha256sums: sums,
      ...(options.keep ? { work } : {}),
    };
    if (options.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else {
      const from = options.tag !== undefined ? `tag ${options.tag} (${commit})` : options.source;
      process.stdout.write(`packed ${from}\nversion ${options.version} (package.json said ${was})\ntarball ${result.tarball}\nsha256 ${result.sha256}\ntree ${tree}\nsums ${sums}\n`);
      if (options.keep) process.stdout.write(`kept ${work}\n`);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`pack: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    if (!options.keep) rmSync(work, { recursive: true, force: true });
  }
}

process.exitCode = await main();
