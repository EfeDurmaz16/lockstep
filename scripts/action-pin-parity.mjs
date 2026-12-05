#!/usr/bin/env node
// The first CI run of a fresh kit, simulated step by step (design-pr8 4.5, D1; bench row ci-github/CG-01).
//
// 1. Pack this tree as an npm tarball (release/pack.mjs), the way a release is cut.
// 2. Generate fixture kits with that packed build, so each kit records it as its generator.
// 3. Serve the tarball from a loopback recording server (src/wirekit) that answers as an npm registry.
// 4. For each kit, run action/resolve.mjs and action/run.mjs verify under `env -i`, with only node and the
//    system tools on PATH, the way a hosted runner starts. The kit's own record decides which Lockstep runs.
// 5. Serve a tarball whose generator tree differs under the same version and check that resolve.mjs refuses it
//    with one line that names both digests.
// 6. Check that the commit generated workflows pin (LOCKSTEP_ACTION_SHA) holds this tree's action files: the
//    action is thin, so its pin moves only when action.yml or action/*.mjs move.
//
// Usage: pnpm build && node scripts/action-pin-parity.mjs [--source <dir>] [--tarball <tgz>] [--spec <file>]... [--keep]
//   --source   pack this directory instead of the repository (a snapshot of it)
//   --tarball  use this packed tarball instead of packing (it must be a pack of this tree)
//   --spec     fixture specs to use instead of the default six (repeatable)
// Exit 0 all green; 1 a kit drifted, the tampered tarball was accepted, or the pin holds another action.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_FIXTURES = [
  "examples/harbor/openapi.yaml",
  "examples/widget/openapi.yaml",
  "examples/customer/openapi.yaml",
  "examples/jikan/openapi.yaml",
  "examples/linear/schema.graphql",
  "test/fixtures/polar-slice.yaml",
];
const ACTION_FILES = ["action.yml", "action/resolve.mjs", "action/run.mjs"];

function fail(message) {
  process.stderr.write(`action-pin-parity: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { specs: [], keep: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) fail(`${arg} needs a value`);
      index += 1;
      return resolve(next);
    };
    if (arg === "--source") options.source = value();
    else if (arg === "--tarball") options.tarball = value();
    else if (arg === "--spec") options.specs.push(value());
    else if (arg === "--keep") options.keep = true;
    else fail(`unknown option ${arg}`);
  }
  return options;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 30, ...options });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error };
}

/**
 * `env -i` with exactly these variables: nothing from this shell reaches the step. Asynchronous, because the
 * loopback registry answers from this process's event loop while the step runs.
 */
function clean(vars, command, args, cwd) {
  return new Promise((done) => {
    const child = spawn("/usr/bin/env", ["-i", ...Object.entries(vars).map(([key, value]) => `${key}=${value}`), command, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => done({ status: code ?? 1, stdout, stderr }));
  });
}

/** A kit folder name from a spec path: examples/harbor/openapi.yaml is harbor, test/fixtures/polar-slice.yaml is polar-slice. */
function kitName(spec) {
  const stem = basename(spec).replace(/\.[^.]+$/, "");
  return /^(openapi|schema|swagger|api)$/i.test(stem) ? basename(dirname(spec)) : stem;
}

const options = parseArgs(process.argv.slice(2));
if (!existsSync(join(root, "dist/src/cli.js"))) fail("dist/src/cli.js is missing; run pnpm build first");
const { LOCKSTEP_ACTION_SHA: sha, LOCKSTEP_ACTION_REPOSITORY: repository } = await import(pathToFileURL(join(root, "dist/src/ci-workflow.js")).href);
const { startRecordingServer } = await import(pathToFileURL(join(root, "dist/src/wirekit/index.js")).href);
const head = run("git", ["rev-parse", "HEAD"], { cwd: root }).stdout.trim();
process.stdout.write(`pinned ${repository}@${sha}\nthis tree ${head || "(not a git checkout)"}\n`);

const fixtures = options.specs.length ? options.specs : DEFAULT_FIXTURES.map((file) => join(root, file));
for (const spec of fixtures) if (!existsSync(spec)) fail(`fixture ${spec} is missing`);

const work = mkdtempSync(join(tmpdir(), "lockstep-pin-parity-"));
// Only node (with npm) and the system tools, as on a runner after actions/setup-node.
const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
// The npm cache the steps share: dependencies only. The generator itself comes from the loopback registry.
const npmCache = process.env.npm_config_cache || join(process.env.HOME ?? work, ".npm");
let server;
let failed = false;
try {
  // 1. The tarball.
  const version = `${JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version}-parity.0`;
  let tarball = options.tarball;
  if (!tarball) {
    const packed = run(process.execPath, [join(root, "release/pack.mjs"), "--source", options.source ?? root, "--version", version, "--out", work, "--json"], { cwd: root });
    if (packed.status !== 0) fail(`release/pack.mjs could not pack this tree:\n${packed.stdout}${packed.stderr}`);
    tarball = JSON.parse(packed.stdout).tarball;
  }
  const inside = JSON.parse(run("tar", ["-xzOf", tarball, "package/package.json"]).stdout);
  process.stdout.write(`packed ${inside.name}@${inside.version}: ${basename(tarball)}\n`);

  // 2. Kits generated by the packed build.
  const gen = join(work, "gen");
  const installed = run("npm", ["install", "--prefix", gen, "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", "--prefer-offline", tarball], { env: { ...process.env, npm_config_cache: npmCache } });
  if (installed.status !== 0) fail(`npm could not install the packed tarball:\n${installed.stderr}`);
  const packedCli = join(gen, "node_modules", inside.name, "bin", "lockstep.mjs");
  const kits = [];
  for (const spec of fixtures) {
    const kit = join(work, "kits", kitName(spec));
    const generated = await clean({ PATH, HOME: work }, process.execPath, [packedCli, "generate", spec, "--out", kit], work);
    if (generated.status !== 0) fail(`the packed build could not generate ${spec}:\n${generated.stdout}${generated.stderr}`);
    kits.push({ spec, kit });
  }

  // 3. The registry.
  const tampered = tamperedTarball(tarball, work);
  server = await startRecordingServer();
  server.load(npmRegistry(server.url, inside.name, [{ version: inside.version, bytes: readFileSync(tarball), file: "good.tgz" }]));

  // 4. The first CI run of each kit.
  const resolveScript = join(root, "action/resolve.mjs");
  const runScript = join(root, "action/run.mjs");
  const step = async (kit) => {
    const temp = mkdtempSync(join(work, "runner-"));
    const files = { path: join(temp, "github_path"), output: join(temp, "github_output"), summary: join(temp, "summary.md") };
    for (const file of Object.values(files)) writeFileSync(file, "");
    mkdirSync(join(temp, "home"));
    const vars = {
      PATH,
      HOME: join(temp, "home"),
      RUNNER_TEMP: temp,
      GITHUB_PATH: files.path,
      GITHUB_OUTPUT: files.output,
      GITHUB_STEP_SUMMARY: files.summary,
      npm_config_cache: npmCache,
      LOCKSTEP_INPUT_REGISTRY: server.url,
      LOCKSTEP_INPUT_PACKAGE: inside.name,
      LOCKSTEP_INPUT_WORKING_DIRECTORY: kit,
      LOCKSTEP_INPUT_VERIFY: "true",
      LOCKSTEP_INPUT_CHECK: "false",
    };
    const install = await clean(vars, process.execPath, [resolveScript], kit);
    if (install.status !== 0) return { install, verify: undefined };
    const added = readFileSync(files.path, "utf8").split("\n").filter(Boolean);
    const verify = await clean({ ...vars, PATH: [...added, PATH].join(":"), LOCKSTEP_REPORT_DIR: join(temp, "report") }, process.execPath, [runScript, "verify"], kit);
    return { install, verify };
  };
  const failures = [];
  for (const { spec, kit } of kits) {
    const { install, verify } = await step(kit);
    const label = spec.startsWith(root) ? spec.slice(root.length + 1) : spec;
    const verdict = !verify ? `INSTALL FAILED (exit ${install.status})` : verify.status === 0 ? "in sync" : `DRIFT (exit ${verify.status})`;
    process.stdout.write(`  ${label.padEnd(44)} ${verdict}\n`);
    if (!verify || verify.status !== 0) failures.push({ label, output: `${install.stdout}${install.stderr}${verify ? `${verify.stdout}${verify.stderr}` : ""}` });
  }

  // 5. A tarball whose tree differs, served under the same version.
  server.load(npmRegistry(server.url, inside.name, [{ version: inside.version, bytes: tampered, file: "tampered.tgz" }]));
  const refused = await step(kits[0].kit);
  const refusal = `${refused.install.stdout}${refused.install.stderr}`.split("\n").find((line) => line.includes("::error"));
  const named = Boolean(refusal) && (refusal.match(/sha256:[0-9a-f]{64}/g) ?? []).length === 2;
  process.stdout.write(`  ${"tampered tarball (one dist/src file changed)".padEnd(44)} ${refused.install.status !== 0 && named ? "refused" : "ACCEPTED"}\n`);
  if (refusal) process.stdout.write(`    ${refusal}\n`);
  if (refused.install.status === 0 || !named) failures.push({ label: "tampered tarball", output: `${refused.install.stdout}${refused.install.stderr}` });

  // 6. The pin holds this action.
  const pinProblems = pinnedActionProblems();
  for (const problem of pinProblems) process.stdout.write(`  pin: ${problem}\n`);

  if (failures.length) {
    for (const { label, output } of failures) process.stdout.write(`\n--- ${label}\n${output}`);
    process.stderr.write(`action-pin-parity: ${failures.length} of ${kits.length + 1} first CI runs failed\n`);
    failed = true;
  }
  if (pinProblems.length) {
    process.stderr.write([
      `action-pin-parity: the pinned commit ${sha.slice(0, 12)} does not hold this tree's action (${ACTION_FILES.join(", ")}).`,
      "Kits pin the thin action, not a generator. Bump LOCKSTEP_ACTION_SHA in src/ci-workflow.ts to the commit that",
      "holds these action files, then regenerate the rendered workflows and the quality golden.",
      "",
    ].join("\n"));
    failed = true;
  }
  if (!failed) process.stdout.write(`\nall ${kits.length} first CI runs are green with the generator each kit records, the tampered tarball is refused, and the pin holds this action\n`);
} finally {
  await server?.close();
  if (options.keep) process.stdout.write(`kept ${work}\n`);
  else rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

/** The packument and tarballs of an npm registry, as a wirekit script. */
function npmRegistry(url, name, releases) {
  const versions = {};
  for (const release of releases) {
    versions[release.version] = {
      name,
      version: release.version,
      dist: {
        tarball: `${url}/${name}/-/${release.file}`,
        integrity: `sha512-${createHash("sha512").update(release.bytes).digest("base64")}`,
        shasum: createHash("sha1").update(release.bytes).digest("hex"),
      },
    };
  }
  return {
    name: `npm registry for ${name}`,
    steps: [
      ...releases.map((release) => ({
        match: { method: "GET", pathPattern: `/-/${release.file.replace(/\./g, "\\.")}$` },
        respond: [{ status: 200, headers: { "content-type": "application/octet-stream" }, body: { base64: release.bytes.toString("base64") } }],
      })),
      {
        match: { method: "GET", pathPattern: `^/${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/?$` },
        respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name, "dist-tags": { latest: releases.at(-1).version }, versions } } }],
      },
    ],
  };
}

/** The same package with one line appended to one dist/src file: a tree the kit does not record. */
function tamperedTarball(tarball, dir) {
  const into = mkdtempSync(join(dir, "tamper-"));
  if (run("tar", ["-xzf", tarball, "-C", into]).status !== 0) fail("could not unpack the tarball to tamper with it");
  const target = join(into, "package", "dist", "src", "cli.js");
  writeFileSync(target, `${readFileSync(target, "utf8")}\n// changed after the build\n`);
  const out = join(dir, "tampered.tgz");
  if (run("tar", ["-czf", out, "-C", into, "package"]).status !== 0) fail("could not pack the tampered tarball");
  return readFileSync(out);
}

/** Each action file at the pinned commit against this tree. Empty when they agree. */
function pinnedActionProblems() {
  if (run("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: root }).status !== 0) {
    run("git", ["fetch", "--quiet", "--no-tags", "--depth=1", "origin", sha], { cwd: root });
    if (run("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: root }).status !== 0) return [`${sha} is not in this clone and could not be fetched`];
  }
  const problems = [];
  for (const file of ACTION_FILES) {
    const pinned = run("git", ["show", `${sha}:${file}`], { cwd: root });
    if (pinned.status !== 0) problems.push(`${file} is not in the pinned commit`);
    else if (pinned.stdout !== readFileSync(join(root, file), "utf8")) problems.push(`${file} differs from the pinned commit`);
  }
  return problems;
}
