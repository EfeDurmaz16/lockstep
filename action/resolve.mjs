#!/usr/bin/env node
// Install the Lockstep that generated the kit, and refuse any other (design-pr8 2.12, hard part 5).
//
// The kit's artifact-manifest.json records its generator: { version, contract, tree }. This step reads that
// record, fetches that version's tarball from the registry (or takes the tarball input), checks the registry's
// integrity digest (or tarball-sha256), unpacks it, recomputes the generator tree digest and refuses with one
// line naming both digests when it differs from the kit's. Then it installs the checked tarball with its
// dependencies under $RUNNER_TEMP/lockstep/<version>, writes a `lockstep` wrapper and puts it on PATH.
//
// Node built-ins only: the action installs nothing for itself. Every input arrives in the environment
// (action.yml maps inputs to LOCKSTEP_INPUT_*), never inside the script text.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

class Refused extends Error {}

/** The version a checkout build records (src/generator-identity.ts). */
const DEV_VERSION = "0.0.0-dev";

/**
 * The oldest generator contract this action runs. The kit under check picks the generator version, and on a pull
 * request that kit is the head, which its author controls: without a floor, a pull request could name an older
 * release whose gates are weaker. The floor is read from the installed package itself (its GENERATOR_CONTRACT),
 * never from the record. Raise it with every release that tightens a gate.
 */
const MIN_CONTRACT = 2;

/** GENERATOR_CONTRACT as the package's own build declares it (dist/src/generator-identity.js), or undefined. */
function contractOf(pkgDir) {
  const file = join(pkgDir, "dist", "src", "generator-identity.js");
  if (!existsSync(file)) return undefined;
  const match = /export const GENERATOR_CONTRACT = (\d+);/.exec(readFileSync(file, "utf8"));
  return match ? Number(match[1]) : undefined;
}

/** Refuses a build below the floor, and a record whose contract is not the one the build it names declares. */
function checkContract(pkgDir, label, recorded) {
  const contract = contractOf(pkgDir);
  if (contract === undefined || contract < MIN_CONTRACT) {
    refuse(`refused: ${label} declares generator contract ${contract ?? "none"}, below this action's minimum ${MIN_CONTRACT}; regenerate the kit with a newer Lockstep`);
  }
  if (recorded && typeof recorded.contract === "number" && recorded.contract !== contract) {
    refuse(`refused: the kit's record says generator contract ${recorded.contract}, but ${label}, whose tree the record names, declares ${contract}; the record was edited`);
  }
  return contract;
}

const env = process.env;
const input = (name, fallback = "") => (env[`LOCKSTEP_INPUT_${name}`] ?? "").trim() || fallback;

function refuse(message) {
  throw new Refused(message);
}

/** The gates run on `inputs.<name> == 'true'`: any other spelling would skip a gate and leave the job green. */
function checkBooleans() {
  for (const name of ["VERIFY", "CHECK", "UPLOAD_REPORT"]) {
    const value = env[`LOCKSTEP_INPUT_${name}`];
    if (value === undefined) continue;
    if (value !== "true" && value !== "false") refuse(`input ${name.toLowerCase().replace("_", "-")} must be exactly true or false, got '${value}'`);
  }
}

/** sha256 over "<sha256 of file>  <path>\n" for package.json and every regular file under dist/src, sorted by path.
 *  The same function as packageTreeDigest in src/generator-identity.ts (scripts/action-pin-parity.mjs checks both agree). */
function treeDigest(root) {
  const files = [];
  const pkg = join(root, "package.json");
  if (existsSync(pkg) && lstatSync(pkg).isFile()) files.push("package.json");
  const walk = (rel) => {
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
  const hash = createHash("sha256");
  for (const path of files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    hash.update(`${createHash("sha256").update(readFileSync(join(root, path))).digest("hex")}  ${path}\n`);
  }
  return `sha256:${hash.digest("hex")}`;
}

/** The kit folder, or undefined when neither the working directory nor its generate.out holds a record. */
function findKit(workdir, config) {
  if (existsSync(join(workdir, "artifact-manifest.json"))) return workdir;
  const project = join(workdir, config || "lockstep.yaml");
  const text = existsSync(project) ? readFileSync(project, "utf8") : "";
  const block = /^generate:[ \t]*\r?\n((?:[ \t]+.*\r?\n?)*)/m.exec(text)?.[1] ?? "";
  const out = /^[ \t]+out:[ \t]*["']?([^"'\s#]+)/m.exec(block)?.[1] ?? "generated";
  const dir = resolve(workdir, out);
  return existsSync(join(dir, "artifact-manifest.json")) ? dir : undefined;
}

/** The registry's latest dist-tag of `name`. */
async function latestVersion(registry, name) {
  const root = registryRoot(registry);
  const packument = JSON.parse((await get(`${root}/${name.replace("/", "%2f")}`, "packument")).toString("utf8"));
  const latest = packument?.["dist-tags"]?.latest;
  if (typeof latest !== "string") refuse(`${name} has no latest version on ${root}`);
  return latest;
}

/** The kit folder, or a refusal naming where it looked. */
function kitDir(workdir, config) {
  const dir = findKit(workdir, config);
  if (!dir) refuse(`no artifact-manifest.json in ${workdir} or in its generate.out: run lockstep generate and commit the kit`);
  return dir;
}

function recordedGenerator(dir) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "artifact-manifest.json"), "utf8"));
  } catch (error) {
    refuse(`artifact-manifest.json in ${dir} is not JSON: ${error.message}`);
  }
  const generator = manifest?.generator;
  if (!generator || generator.name !== "lockstep" || typeof generator.version !== "string") refuse(`artifact-manifest.json in ${dir} names no Lockstep generator`);
  if (manifest.format !== 2 || typeof generator.tree !== "string") {
    refuse(`artifact-manifest.json in ${dir} is format ${manifest.format ?? 1} and records no generator tree, so the generator cannot be checked. Run lockstep generate once to rewrite it as format 2.`);
  }
  return generator;
}

function registryRoot(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    refuse(`registry ${value} is not a URL`);
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) refuse(`registry must be an https URL (http only to a loopback address), got ${value}`);
  if (url.username || url.password || url.search || url.hash) refuse("registry must not carry credentials, a query or a fragment");
  return url.href.replace(/\/+$/, "");
}

async function get(url, what) {
  const response = await fetch(url, { redirect: "error", headers: { accept: what === "packument" ? "application/json" : "application/octet-stream" }, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) refuse(`${url} answered HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** The tarball of `version` from an npm registry, checked against the registry's integrity digest. */
async function fromRegistry(registry, name, version, dest) {
  const root = registryRoot(registry);
  const packument = JSON.parse((await get(`${root}/${name.replace("/", "%2f")}`, "packument")).toString("utf8"));
  const dist = packument?.versions?.[version]?.dist;
  if (!dist || typeof dist.tarball !== "string") refuse(`${name}@${version}, the generator the kit records, is not on ${root}`);
  if (new URL(dist.tarball).origin !== new URL(root).origin) refuse(`${name}@${version}: the registry points the tarball at another origin (${new URL(dist.tarball).origin})`);
  const bytes = await get(dist.tarball, "tarball");
  const [algorithm, digest] = typeof dist.integrity === "string" ? dist.integrity.split("-", 2) : [];
  if (algorithm !== "sha512" || !digest) refuse(`${name}@${version} has no sha512 integrity digest on ${root}`);
  const actual = createHash("sha512").update(bytes).digest("base64");
  if (actual !== digest) refuse(`${name}@${version} tarball does not match the registry's integrity digest`);
  writeFileSync(dest, bytes);
  return `${root} (integrity sha512 checked)`;
}

/** The tarball input: a workspace path, or an https URL with its sha256. */
async function fromTarball(value, expected, dest) {
  if (expected && !/^[0-9a-f]{64}$/.test(expected)) refuse("tarball-sha256 must be 64 lowercase hex characters");
  let bytes;
  if (value.startsWith("https://")) {
    if (!expected) refuse("tarball-sha256 is required when tarball is a URL");
    bytes = await get(value, "tarball");
  } else if (/^[a-z]+:\/\//i.test(value)) {
    refuse("tarball must be a workspace path or an https URL");
  } else {
    const path = isAbsolute(value) ? value : resolve(value);
    if (!existsSync(path)) refuse(`tarball not found: ${value}`);
    bytes = readFileSync(path);
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (expected && actual !== expected) refuse(`tarball SHA-256 is ${actual}, expected ${expected}`);
  writeFileSync(dest, bytes);
  return `tarball ${value}${expected ? " (sha256 checked)" : ""}`;
}

function run(step, command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options });
  if (result.error || result.status !== 0) {
    const said = `${result.stderr ?? ""}${result.stdout ?? ""}`.trim().split("\n").slice(-4).join("\n");
    refuse(`${step} failed${result.error ? `: ${result.error.message}` : ` (exit ${result.status})`}${said ? `\n${said}` : ""}`);
  }
  return result;
}

async function main() {
  checkBooleans();
  const temp = env.RUNNER_TEMP;
  const githubPath = env.GITHUB_PATH;
  if (!temp || !githubPath) refuse("RUNNER_TEMP and GITHUB_PATH must be set (this script runs as a GitHub Actions step)");
  const name = input("PACKAGE", "lockstep");
  if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) refuse(`package ${name} is not an npm package name`);
  const workdir = resolve(input("WORKING_DIRECTORY", "."));
  const override = input("VERSION");
  const gates = input("VERIFY", "true") === "true" || input("CHECK", "true") === "true";
  // A job that runs no gate (the nightly trust and audit jobs) may run where no kit is committed. Then nothing records
  // a generator: the version input, a built action checkout (a development run), or the registry's latest, said aloud.
  if (!gates && !findKit(workdir, input("CONFIG"))) {
    const checkout = env.GITHUB_ACTION_PATH;
    if (!override && checkout && existsSync(join(checkout, "dist", "src", "cli.js")) && existsSync(join(checkout, "node_modules"))) {
      const tree = treeDigest(checkout);
      return installWrapper(temp, githubPath, join(checkout, "bin", "lockstep.mjs"), DEV_VERSION, tree, {}, "the action checkout (no kit here records a generator)");
    }
    const latest = override || (await latestVersion(input("REGISTRY", "https://registry.npmjs.org"), name));
    process.stderr.write(`::warning title=Lockstep install::no kit here records a generator; installing ${name}@${latest}. Set the version input to pin it.\n`);
    return installFromRegistry(temp, githubPath, name, latest, undefined);
  }
  const kit = kitDir(workdir, input("CONFIG"));
  const recorded = recordedGenerator(kit);
  const version = override || recorded.version;
  if (!/^[0-9A-Za-z.+-]{1,64}$/.test(version)) refuse(`version ${version} is not a version`);

  // A kit generated by a development build (a checkout, version 0.0.0-dev) can only be checked by that same tree. When
  // the action's own checkout is built and its tree equals the record, it runs; otherwise there is nothing to install.
  if (!override && recorded.version === DEV_VERSION) {
    const checkout = env.GITHUB_ACTION_PATH;
    const usable = checkout && existsSync(join(checkout, "dist", "src", "cli.js")) && existsSync(join(checkout, "node_modules"));
    const tree = usable ? treeDigest(checkout) : undefined;
    if (!usable || tree !== recorded.tree) {
      refuse(`the kit was generated by a development build of Lockstep (${DEV_VERSION}, tree ${recorded.tree}), which no registry holds${tree ? `; the action checkout's tree is ${tree}` : ""}. Regenerate the kit with a released Lockstep.`);
    }
    checkContract(checkout, "the action checkout", recorded);
    return installWrapper(temp, githubPath, join(checkout, "bin", "lockstep.mjs"), version, tree, recorded, "the action checkout (a development build whose tree matches the kit's record)");
  }

  return installFromRegistry(temp, githubPath, name, version, override ? undefined : recorded, recorded);
}

/** Fetch (registry or tarball input), check, unpack, compare the tree with `expected` when given, install, put on PATH. */
async function installFromRegistry(temp, githubPath, name, version, expected, recorded = {}) {
  const home = join(temp, "lockstep", version);
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  const tarball = join(home, "lockstep.tgz");
  const tarballInput = input("TARBALL");
  const source = tarballInput || input("SOURCE", "registry") === "tarball"
    ? await fromTarball(tarballInput || refuse("source is tarball but the tarball input is empty"), input("TARBALL_SHA256"), tarball)
    : await fromRegistry(input("REGISTRY", "https://registry.npmjs.org"), name, version, tarball);

  // Unpack and check what is inside before anything from it runs.
  const unpacked = mkdtempSync(join(home, "unpacked-"));
  run("unpack the tarball", "tar", ["-xzf", tarball, "-C", unpacked]);
  const pkgDir = join(unpacked, "package");
  const pkg = existsSync(join(pkgDir, "package.json")) ? JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) : {};
  if (pkg.name !== name) refuse(`the tarball holds ${pkg.name ?? "no package"}, not ${name}`);
  if (pkg.version !== version) refuse(`the tarball holds ${name}@${pkg.version}, not ${version}`);
  const tree = treeDigest(pkgDir);
  if (!expected) {
    if (recorded.version) process.stderr.write(`::warning title=Lockstep install::version ${version} is an override; the kit records ${recorded.version} (${recorded.tree}), so the generator tree is not compared\n`);
  } else if (tree !== expected.tree) {
    refuse(`refused: ${name}@${version} from ${source} has generator tree ${tree}, but the kit records ${expected.tree}`);
  }
  checkContract(pkgDir, `${name}@${version}`, expected);

  // Install the checked tarball and its dependencies. Install scripts never run.
  const prefix = join(home, "install");
  mkdirSync(prefix, { recursive: true });
  run("npm install", "npm", ["install", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", "--prefer-offline", "--no-save", tarball], { cwd: home, env: { ...env, npm_config_update_notifier: "false" } });
  const installed = join(prefix, "node_modules", ...name.split("/"));
  const installedTree = treeDigest(installed);
  if (installedTree !== tree) refuse(`refused: the installed ${name}@${version} has generator tree ${installedTree}, but the checked tarball has ${tree}`);

  installWrapper(temp, githubPath, join(installed, "bin", "lockstep.mjs"), version, tree, recorded, source);
}

/** Writes $RUNNER_TEMP/lockstep/bin/lockstep for `entry`, checks it runs and says `version`, and puts it on PATH. */
function installWrapper(temp, githubPath, entry, version, tree, recorded, source) {
  const bin = join(temp, "lockstep", "bin");
  mkdirSync(bin, { recursive: true });
  if (!existsSync(entry)) refuse(`lockstep ${version} has no bin/lockstep.mjs`);
  const wrapper = join(bin, "lockstep");
  writeFileSync(wrapper, `#!/usr/bin/env bash\nexec node ${JSON.stringify(entry)} "$@"\n`);
  chmodSync(wrapper, 0o755);
  const printed = run("lockstep --version", wrapper, ["--version"]).stdout.trim();
  if (!printed.includes(version) && version !== DEV_VERSION) refuse(`the installed lockstep says ${printed}, not ${version}`);
  appendFileSync(githubPath, `${bin}\n`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `version=${version}\ncommit=${recorded.commit ?? ""}\ntree=${tree}\npath=${wrapper}\n`);
  process.stdout.write(`Installed Lockstep ${version} from ${source}: generator tree ${tree} matches the kit's record\n`);
}

main().catch((error) => {
  const message = error instanceof Refused ? error.message : `unexpected error: ${error instanceof Error ? error.stack ?? error.message : String(error)}`;
  const [first, ...rest] = message.split("\n");
  process.stderr.write(`::error title=Lockstep install::${first}\n${rest.length ? `${rest.join("\n")}\n` : ""}`);
  process.exit(1);
});
