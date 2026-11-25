#!/usr/bin/env node
// Build the one local Lockstep image from an npm tarball (release/pack.mjs makes it). The build
// context is a scratch folder that holds release/Dockerfile and the tarball, nothing else. The image
// is tagged lockstep:<version>, for the local architecture only, and is never pushed.
//
//   node release/image.mjs --tarball <lockstep-X.Y.Z.tgz> [--tag <name:tag>] [--json]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const USAGE = "usage: node release/image.mjs --tarball <lockstep-X.Y.Z.tgz> [--tag <name:tag>] [--json]";
const TARBALL_NAME = /^lockstep-[0-9A-Za-z.-]+\.tgz$/;
const IMAGE_NAME = /^[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function fail(message, code = 1) {
  process.stderr.write(`image: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = argv.filter((arg) => arg !== "--");
  const options = { json: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = () => {
      const next = args[index + 1];
      if (next === undefined || next.startsWith("--")) fail(`${arg} needs a value\n${USAGE}`, 2);
      index += 1;
      return next;
    };
    if (arg === "--tarball") options.tarball = resolve(value());
    else if (arg === "--tag") options.tag = value();
    else if (arg === "--json") options.json = true;
    else fail(`unknown option ${arg}\n${USAGE}`, 2);
  }
  if (!options.tarball) fail(`--tarball is required\n${USAGE}`, 2);
  if (!existsSync(options.tarball)) fail(`${options.tarball} does not exist`, 2);
  if (!TARBALL_NAME.test(basename(options.tarball))) fail(`${basename(options.tarball)} is not named lockstep-<version>.tgz`, 2);
  if (options.tag !== undefined && !IMAGE_NAME.test(options.tag)) fail(`--tag ${options.tag} is not <name>:<tag>`, 2);
  return options;
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 26, ...options });
}

const options = parseArgs(process.argv.slice(2));
const docker = run("docker", ["info", "--format", "{{.ServerVersion}} {{.Architecture}}"]);
if (docker.status !== 0) fail(`docker is not available: ${(docker.stderr || docker.error?.message || "").trim().split("\n")[0]}`);

const manifest = run("tar", ["-xzOf", options.tarball, "package/package.json"]);
if (manifest.status !== 0) fail(`${options.tarball} has no package/package.json`);
const { name, version } = JSON.parse(manifest.stdout);
if (name !== "lockstep" || typeof version !== "string") fail(`${options.tarball} is package ${name}@${version}, not lockstep`);
const sha256 = createHash("sha256").update(readFileSync(options.tarball)).digest("hex");
const image = options.tag ?? `lockstep:${version}`;

const context = mkdtempSync(join(tmpdir(), "lockstep-image-"));
let result;
try {
  copyFileSync(join(HERE, "Dockerfile"), join(context, "Dockerfile"));
  const file = basename(options.tarball);
  copyFileSync(options.tarball, join(context, file));
  // docker writes its progress to stderr, so stdout stays the report.
  const build = run(
    "docker",
    ["build", "--tag", image, "--build-arg", `LOCKSTEP_TARBALL=${file}`, "--build-arg", `LOCKSTEP_TARBALL_SHA256=${sha256}`, "--build-arg", `LOCKSTEP_VERSION=${version}`, context],
    { stdio: ["ignore", 2, 2] },
  );
  if (build.status !== 0) throw new Error(`docker build exited ${build.status}`);
  const printed = run("docker", ["run", "--rm", "--network", "none", image, "--version"]);
  if (printed.status !== 0 || printed.stdout.trim() !== `lockstep ${version}`) throw new Error(`${image} --version printed "${printed.stdout.trim()}" (exit ${printed.status}), not "lockstep ${version}"`);
  const inspect = run("docker", ["image", "inspect", "--format", "{{.Id}} {{.Architecture}} {{.Size}}", image]);
  const [id, architecture, size] = inspect.stdout.trim().split(" ");
  result = { image, version, id, architecture, bytes: Number(size), tarball: options.tarball, tarballSha256: sha256 };
} catch (error) {
  result = error instanceof Error ? error : new Error(String(error));
} finally {
  rmSync(context, { recursive: true, force: true });
}
if (result instanceof Error) fail(result.message);
if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
else process.stdout.write(`image ${result.image}\nid ${result.id}\narchitecture ${result.architecture}\nversion ${result.version}\n`);
