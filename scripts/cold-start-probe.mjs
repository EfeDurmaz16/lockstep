#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const DEADLINE_MS = 15 * 60 * 1000;
const RUN_SCHEMA_VERSION = 3;
const GENERATION_SCHEMA_VERSION = 1;
const GENERATION_MODES = new Set(["producer_owned", "caller_provided_trees"]);
const CALLER_PROVIDED_LIMITATION = "caller-provided kit trees; generator execution was not invoked or observed";
const OWNED_STEPS = ["build_generator", "generate_a", "generate_b"];
const CLOCK_SKEW_MS = 5_000;
const MAX_STRUCTURED_INPUT_BYTES = 1024 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/;
const LANGUAGES = new Set(["typescript", "python"]);
const ORACLE_KINDS = new Set(["independent", "test-fixture"]);
const FINDING_CATEGORIES = new Set([
  "setup.context_and_path",
  "package.runtime_and_identity",
  "configuration.auth_and_environment",
  "surface.naming_and_discovery",
  "required_input.completeness",
  "diagnostic.truth_and_actionability",
  "proof.scope",
  "automation.portability",
]);
const FINDING_SEVERITIES = new Set(["blocker", "workaround", "annoyance"]);
const FINDING_CONFIDENCE = new Set(["low", "medium", "high"]);
const EVENT_KINDS = new Set(["file_read", "command", "stage_result", "failure", "retry", "call_success", "timeout"]);
const CONSUMER_DEPENDENCY_ROOTS = new Set([".venv", "venv", "node_modules"]);
// Standard venv interpreter links, including Python 3.14's UTF-8 alias, may
// point at an interpreter outside the consumer tree. That target is the only
// content read from outside a declared root: it is scanned for the configured
// token and credential patterns, and only its upstream maintainer emails are
// tolerated.
// A kit's vendored MCP server package (agent/runtime/node_modules, design-pr7 decision D2) is upstream package
// files copied byte for byte, whose package.json and license name their maintainers the way any installed
// node_modules does. Only those emails are tolerated there; the configured token and the credential patterns are
// never exempt, and every other kit path is scanned in full.
const KIT_ROOTS = new Set(["kit-a", "kit-b"]);
const KIT_VENDOR_PATH = /^agent\/runtime\/node_modules\//;
const VENV_RUNTIME_PATH = /(?:^|\/)(?:\.venv|venv)\/bin\/(?:python(?:\d+(?:\.\d+)?t?)?|\u{1D70B}thon)$/u;
const VENV_ACTIVATION_PATH = /(?:^|\/)(?:\.venv|venv)\/bin\/(?:activate(?:\.(?:csh|fish))?|Activate\.ps1)$/;
const SITE_PACKAGES_RECORD_PATH = /(?:^|\/)(?:\.venv|venv)\/(?:lib\/python\d+(?:\.\d+)?|Lib)\/site-packages\/[^/]+\.dist-info\/RECORD$/;

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function fail(message) {
  throw new Error(message);
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseArgs(argv) {
  const [phase, ...rest] = argv;
  if (phase !== "prepare" && phase !== "verify") {
    fail("usage: cold-start-probe.mjs <prepare|verify> [options]");
  }
  const values = new Map();
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (!argument?.startsWith("--")) fail(`unexpected argument: ${argument ?? ""}`);
    const value = rest[index + 1];
    if (!value || value.startsWith("--")) fail(`missing value for ${argument}`);
    if (values.has(argument)) fail(`duplicate option: ${argument}`);
    values.set(argument, value);
    index += 1;
  }
  return { phase, values };
}

function option(values, name) {
  const value = values.get(name);
  if (!value) fail(`missing required option: ${name}`);
  return value;
}

function assertNoUnknownOptions(values, allowed) {
  for (const name of values.keys()) {
    if (!allowed.has(name)) fail(`unknown option: ${name}`);
  }
}

function normalizedAbsolute(raw, label, mustExist = true) {
  if (!isAbsolute(raw)) fail(`${label} must be an absolute path`);
  const normalized = resolve(raw);
  if (normalized !== raw) fail(`${label} must not contain traversal or redundant path segments`);
  if (normalized === sep) fail(`${label} must not be the filesystem root`);
  if (mustExist) {
    if (!existsSync(normalized)) fail(`${label} does not exist`);
    if (lstatSync(normalized).isSymbolicLink()) fail(`${label} must not be a symlink`);
    return realpathSync(normalized);
  } else {
    const parent = dirname(normalized);
    if (!existsSync(parent) || lstatSync(parent).isSymbolicLink()) fail(`${label} parent must exist and must not be a symlink`);
    return resolve(realpathSync(parent), relative(parent, normalized));
  }
}

function isInside(parent, child) {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== "..");
}

function assertSeparateRoots(namedPaths) {
  for (let left = 0; left < namedPaths.length; left += 1) {
    for (let right = left + 1; right < namedPaths.length; right += 1) {
      const [leftName, leftPath] = namedPaths[left];
      const [rightName, rightPath] = namedPaths[right];
      if (isInside(leftPath, rightPath) || isInside(rightPath, leftPath)) {
        fail(`${leftName} and ${rightName} must not overlap`);
      }
    }
  }
}

function assertDirectory(path, label) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail(`${label} must be a real directory`);
}

function assertEmptyOutput(path, label = "output") {
  if (!existsSync(path)) {
    mkdirSync(path);
    return;
  }
  assertDirectory(path, label);
  if (readdirSync(path).length !== 0) fail(`${label} directory must be empty`);
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode && left.size === right.size;
}

/** Walk without following links. Package managers legitimately create links,
 * but following them would let an escaping or cyclic link leave the evidence
 * root or hang the verifier. Link payloads remain evidence leaves. */
function* walkEntries(root) {
  const visitedDirectories = new Set();
  function* visit(directory, prefix) {
    const directoryBefore = lstatSync(directory);
    if (!directoryBefore.isDirectory() || directoryBefore.isSymbolicLink()) fail("filesystem tree changed during scan");
    const realDirectory = realpathSync(directory);
    if (!isInside(root, realDirectory)) fail("filesystem tree escaped its evidence root during scan");
    const directoryKey = `${directoryBefore.dev}:${directoryBefore.ino}`;
    if (visitedDirectories.has(directoryKey)) fail("filesystem directory cycle detected during scan");
    visitedDirectories.add(directoryKey);
    const children = readdirSync(directory, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name));
    if (!sameIdentity(directoryBefore, lstatSync(directory))) fail("filesystem tree changed during scan");
    for (const entry of children) {
      if (!sameIdentity(directoryBefore, lstatSync(directory))) fail("filesystem tree changed during scan");
      const absolute = resolve(directory, entry.name);
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const stat = lstatSync(absolute);
      const mode = stat.mode & 0o7777;
      if (stat.isSymbolicLink()) {
        const payload = readlinkSync(absolute, { encoding: "buffer" });
        if (!sameIdentity(stat, lstatSync(absolute))) fail("filesystem tree changed during scan");
        yield { absolute, path, kind: "symlink", mode, stat, payload };
      } else if (stat.isDirectory()) {
        const realEntry = realpathSync(absolute);
        if (!isInside(root, realEntry)) fail("filesystem tree escaped its evidence root during scan");
        yield { absolute, path, kind: "directory", mode, stat };
        yield* visit(absolute, path);
        if (!sameIdentity(stat, lstatSync(absolute))) fail("filesystem tree changed during scan");
      } else if (stat.isFile()) {
        const realEntry = realpathSync(absolute);
        if (!isInside(root, realEntry)) fail("filesystem tree escaped its evidence root during scan");
        yield { absolute, path, kind: "file", mode, stat };
      } else {
        fail("unsupported filesystem entry in scanned tree");
      }
      if (!sameIdentity(directoryBefore, lstatSync(directory))) fail("filesystem tree changed during scan");
    }
    if (!sameIdentity(directoryBefore, lstatSync(directory))) fail("filesystem tree changed during scan");
    visitedDirectories.delete(directoryKey);
  }
  yield* visit(root, "");
}

function readRegularFile(entry, onChunk = () => {}) {
  const noFollow = constants.O_NOFOLLOW ?? 0;
  const descriptor = openSync(entry.absolute, constants.O_RDONLY | noFollow);
  try {
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || !sameIdentity(entry.stat, opened)) fail("filesystem tree changed during scan");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytes = 0;
    for (;;) {
      const count = readSync(descriptor, buffer, 0, buffer.byteLength, null);
      if (count === 0) break;
      const chunk = buffer.subarray(0, count);
      bytes += count;
      hash.update(chunk);
      onChunk(chunk);
    }
    if (!sameIdentity(opened, fstatSync(descriptor))) fail("filesystem tree changed during scan");
    return { bytes, sha256: hash.digest("hex") };
  } finally {
    closeSync(descriptor);
  }
}

function readFileLimited(path, label, maximumBytes = MAX_STRUCTURED_INPUT_BYTES) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) fail(`${label} must be a real file`);
  if (stat.size > maximumBytes) fail(`${label} exceeds the ${maximumBytes}-byte limit`);
  const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(descriptor);
    if (!opened.isFile() || !sameIdentity(stat, opened)) fail(`${label} changed during read`);
    const chunks = [];
    let bytes = 0;
    for (;;) {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, maximumBytes + 1 - bytes));
      const count = readSync(descriptor, buffer, 0, buffer.byteLength, null);
      if (count === 0) break;
      bytes += count;
      if (bytes > maximumBytes) fail(`${label} exceeds the ${maximumBytes}-byte limit`);
      chunks.push(Buffer.from(buffer.subarray(0, count)));
    }
    if (!sameIdentity(opened, fstatSync(descriptor))) fail(`${label} changed during read`);
    return Buffer.concat(chunks, bytes).toString("utf8");
  } finally {
    closeSync(descriptor);
  }
}

function readStdinLimited(maximumBytes = MAX_STRUCTURED_INPUT_BYTES) {
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, maximumBytes + 1 - bytes));
    const count = readSync(0, buffer, 0, buffer.byteLength, null);
    if (count === 0) break;
    bytes += count;
    if (bytes > maximumBytes) fail(`stdin response exceeds the ${maximumBytes}-byte limit`);
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  return Buffer.concat(chunks, bytes).toString("utf8");
}

function sha256File(path, label) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) fail(`${label} must be a real file`);
  return readRegularFile({ absolute: path, stat }).sha256;
}

function gitText(root, args) {
  const env = {
    ...(typeof process.env.PATH === "string" ? { PATH: process.env.PATH } : {}),
    ...(typeof process.env.SystemRoot === "string" ? { SystemRoot: process.env.SystemRoot } : {}),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env });
  if (result.status !== 0) fail(`git ${args.join(" ")} failed for generator checkout`);
  return result.stdout.trim();
}

function assertCleanGeneratorCheckout(root) {
  const top = normalizedAbsolute(gitText(root, ["rev-parse", "--show-toplevel"]), "generator checkout");
  if (top !== root) fail("generator root must be the checkout root");
  const status = gitText(root, ["status", "--porcelain=v1", "--untracked-files=normal"]);
  if (status !== "") fail("generator checkout has tracked, staged, or untracked changes");
  return gitText(root, ["rev-parse", "HEAD"]);
}

/** Digest of the installed dependency tree the generator will execute. Links
 * are leaves, but every link must resolve inside the checkout so no content
 * outside the clean clone can reach the build. */
function installedTreeDigest(generatorRoot, modules) {
  const digest = createHash("sha256");
  for (const entry of walkEntries(modules)) {
    let payload = "";
    if (entry.kind === "symlink") {
      let target;
      try {
        target = realpathSync(entry.absolute);
      } catch {
        fail("generator dependency symlink cannot be resolved");
      }
      if (!isInside(generatorRoot, target)) fail("generator dependency symlink escapes the clean checkout");
      payload = createHash("sha256").update(entry.payload).digest("hex");
    } else if (entry.kind === "file") {
      payload = readRegularFile(entry).sha256;
    }
    digest.update(`${entry.path}\u0000${entry.kind}\u0000${entry.mode}\u0000${payload}\n`);
  }
  return digest.digest("hex");
}

function generationEnvironment() {
  const env = { NO_COLOR: "1", TZ: "UTC", LANG: "C", LC_ALL: "C" };
  for (const name of ["TMPDIR", "TMP", "TEMP", "SystemRoot", "WINDIR"]) {
    if (typeof process.env[name] === "string") env[name] = process.env[name];
  }
  return env;
}

function hashManifest(root) {
  const manifest = [];
  for (const entry of walkEntries(root)) {
    const payloadEvidence = entry.kind === "file"
      ? readRegularFile(entry)
      : entry.kind === "symlink"
        ? {
            bytes: entry.payload.byteLength,
            sha256: createHash("sha256").update(entry.payload).digest("hex"),
          }
        : {
            bytes: 0,
            sha256: createHash("sha256").digest("hex"),
          };
    manifest.push({ path: entry.path, kind: entry.kind, mode: entry.mode, ...payloadEvidence });
  }
  return manifest;
}

function captureTrees(roots) {
  return roots.map(([rootName, root]) => ({ rootName, root, manifest: hashManifest(root) }));
}

function manifestDiff(before, after) {
  const left = new Map(before.map((entry) => [entry.path, entry]));
  const right = new Map(after.map((entry) => [entry.path, entry]));
  const paths = [...new Set([...left.keys(), ...right.keys()])].sort(compareText);
  return paths.flatMap((path) => {
    const oldEntry = left.get(path);
    const newEntry = right.get(path);
    if (!oldEntry) return [{ path, change: "added" }];
    if (!newEntry) return [{ path, change: "removed" }];
    if (
      oldEntry.kind !== newEntry.kind ||
      oldEntry.mode !== newEntry.mode ||
      oldEntry.sha256 !== newEntry.sha256 ||
      oldEntry.bytes !== newEntry.bytes
    ) {
      return [{ path, change: "changed" }];
    }
    return [];
  });
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
}

function replaceText(path, value) {
  if (existsSync(path)) {
    const current = lstatSync(path);
    if (!current.isFile() || current.isSymbolicLink()) fail("verifier output must remain a real file inside the evidence bundle");
  }
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, value, { flag: "wx" });
  const pending = lstatSync(temporary);
  if (!pending.isFile() || pending.isSymbolicLink()) fail("verifier output temporary must remain a real file");
  renameSync(temporary, path);
}

function replaceJson(path, value) {
  replaceText(path, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(path, label) {
  let value;
  try {
    value = JSON.parse(readFileLimited(path, label));
  } catch (error) {
    fail(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return value;
}

function validateOracle(value) {
  if (!isRecord(value) || !ORACLE_KINDS.has(value.kind) || typeof value.base_url !== "string") {
    fail("run input oracle must contain kind and base_url");
  }
  if (Object.keys(value).some((key) => key !== "kind" && key !== "base_url")) {
    fail("run input oracle contains an unknown field");
  }
  let url;
  try {
    url = new URL(value.base_url);
  } catch {
    fail("run input oracle.base_url must be an absolute URL");
  }
  if (url.username || url.password || url.search || url.hash) fail("oracle URL must not contain credentials, query, or fragment");
  if (value.kind === "independent" && url.protocol !== "https:") {
    fail("independent oracle must use HTTPS");
  }
  if (value.kind === "test-fixture" && url.protocol !== "http:" && url.protocol !== "https:") {
    fail("test fixture oracle must use HTTP or HTTPS");
  }
  url.pathname = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/, "");
  return { kind: value.kind, base_url: url.href };
}

function validateRunInput(value) {
  if (!isRecord(value)) fail("run input must be a JSON object");
  const allowed = new Set([
    "run_id",
    "language",
    "human_hints",
    "oracle",
    "generator_commit",
    "spec_sha256",
    "config_sha256",
    "lockfile_sha256",
  ]);
  const preparedAllowed = new Set([
    ...allowed,
    "schema_version",
    "started_at_utc",
    "deadline_ms",
    "kit_a_path",
    "kit_b_path",
    "consumer_path",
    "qualifies_for_real_gate",
    "determinism_evidence",
    "fresh_consumer_at_prepare",
  ]);
  const validKeys = "schema_version" in value ? preparedAllowed : allowed;
  if (Object.keys(value).some((key) => !validKeys.has(key))) fail("run input contains an unknown field");
  if (typeof value.run_id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,79}$/.test(value.run_id)) {
    fail("run input run_id is invalid");
  }
  if (!LANGUAGES.has(value.language)) fail("run input language must be typescript or python");
  if (value.human_hints !== 0) fail("run input human_hints must be exactly 0");
  if (typeof value.generator_commit !== "string" || !COMMIT_PATTERN.test(value.generator_commit)) {
    fail("run input generator_commit must be 40 lowercase hex characters");
  }
  for (const field of ["spec_sha256", "config_sha256"]) {
    if (typeof value[field] !== "string" || !SHA256_PATTERN.test(value[field])) {
      fail(`run input ${field} must be 64 lowercase hex characters`);
    }
  }
  if (value.lockfile_sha256 !== undefined && (typeof value.lockfile_sha256 !== "string" || !SHA256_PATTERN.test(value.lockfile_sha256))) {
    fail("run input lockfile_sha256 must be 64 lowercase hex characters when present");
  }
  return {
    run_id: value.run_id,
    language: value.language,
    human_hints: 0,
    oracle: validateOracle(value.oracle),
    generator_commit: value.generator_commit,
    spec_sha256: value.spec_sha256,
    config_sha256: value.config_sha256,
    ...(value.lockfile_sha256 === undefined ? {} : { lockfile_sha256: value.lockfile_sha256 }),
  };
}

function validatePreparedRun(value) {
  if (!isRecord(value) || value.schema_version !== RUN_SCHEMA_VERSION) {
    fail(`prepared-run.json schema_version must be ${RUN_SCHEMA_VERSION}; re-run prepare`);
  }
  if (value.deadline_ms !== DEADLINE_MS) fail("prepared-run.json has an unsupported deadline");
  const input = validateRunInput(value);
  if (typeof value.started_at_utc !== "string" || !Number.isFinite(Date.parse(value.started_at_utc))) {
    fail("prepared-run.json started_at_utc is invalid");
  }
  if (typeof value.kit_a_path !== "string" || typeof value.kit_b_path !== "string" || typeof value.consumer_path !== "string") {
    fail("prepared-run.json is missing prepared paths");
  }
  if (
    value.qualifies_for_real_gate !== false ||
    value.fresh_consumer_at_prepare !== true ||
    !isRecord(value.determinism_evidence) ||
    !GENERATION_MODES.has(value.determinism_evidence.mode) ||
    value.determinism_evidence.comparison !== "two_separately_generated_input_trees" ||
    value.determinism_evidence.limitation !== "prepare-time artifacts are untrusted; verify recomputes both current kit trees"
  ) {
    fail("prepared-run.json evidence contract was modified");
  }
  return {
    ...input,
    started_at_utc: value.started_at_utc,
    kit_a_path: value.kit_a_path,
    kit_b_path: value.kit_b_path,
    consumer_path: value.consumer_path,
    generation_mode: value.determinism_evidence.mode,
  };
}

/** generation.json is caller-writable like every other bundle input, so this
 * only checks that it is complete and consistent with the prepared run. It
 * proves nothing about whether a generator actually ran. */
function validateGenerationEvidence(path, run) {
  const evidence = readJson(path, "generation.json");
  if (!isRecord(evidence) || evidence.schema_version !== GENERATION_SCHEMA_VERSION || evidence.mode !== run.generation_mode) {
    fail("generation.json does not match the prepared generation mode");
  }
  if (run.generation_mode === "caller_provided_trees") {
    if (evidence.limitation !== CALLER_PROVIDED_LIMITATION) fail("generation.json caller-provided limitation was modified");
    return evidence;
  }
  if (
    evidence.generator_commit !== run.generator_commit ||
    evidence.spec_sha256 !== run.spec_sha256 ||
    evidence.config_sha256 !== run.config_sha256 ||
    evidence.lockfile_sha256 !== run.lockfile_sha256 ||
    evidence.installed_lock_sha256 !== run.lockfile_sha256 ||
    typeof evidence.installed_tree_sha256 !== "string" ||
    !SHA256_PATTERN.test(evidence.installed_tree_sha256) ||
    evidence.installed_dependency_contents !== "recorded_not_verified" ||
    evidence.checkout_clean_before !== true ||
    evidence.checkout_clean_after !== true ||
    evidence.inputs_unchanged_after_generation !== true ||
    !Array.isArray(evidence.steps) ||
    evidence.steps.length !== OWNED_STEPS.length ||
    evidence.steps.some((step, index) => !isRecord(step) || step.stage !== OWNED_STEPS[index] || step.exit_code !== 0)
  ) {
    fail("generation.json producer-owned provenance is incomplete or inconsistent");
  }
  return evidence;
}

function parseEvents(path, run) {
  const text = readFileLimited(path, "events.jsonl");
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) fail("events.jsonl must contain structured events");
  let previousElapsed = -1;
  let previousAtMs = -1;
  let probeStartMs;
  const verifiedAtMs = Date.now();
  const events = lines.map((line, index) => {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      fail(`events.jsonl line ${index + 1} is not valid JSON`);
    }
    if (!isRecord(event) || !EVENT_KINDS.has(event.kind)) fail(`events.jsonl line ${index + 1} has an invalid kind`);
    if (event.schema_version !== 1) fail(`events.jsonl line ${index + 1} has an invalid schema_version`);
    if (event.run_id !== run.run_id) fail(`events.jsonl line ${index + 1} has the wrong run_id`);
    if (event.seq !== index + 1) fail(`events.jsonl line ${index + 1} must have contiguous seq ${index + 1}`);
    if (typeof event.stage !== "string" || event.stage.length === 0) fail(`events.jsonl line ${index + 1} lacks stage`);
    const expectedRuntime = run.language === "typescript" ? "node" : "python";
    if (event.runtime !== expectedRuntime) {
      fail(`events.jsonl line ${index + 1} runtime must be ${expectedRuntime} for ${run.language}`);
    }
    if (!Number.isInteger(event.elapsed_ms) || event.elapsed_ms < 0 || event.elapsed_ms < previousElapsed) {
      fail(`events.jsonl line ${index + 1} has a non-monotonic elapsed_ms`);
    }
    previousElapsed = event.elapsed_ms;
    const eventAtMs = typeof event.at_utc === "string" ? Date.parse(event.at_utc) : Number.NaN;
    if (!Number.isFinite(eventAtMs)) fail(`events.jsonl line ${index + 1} has an invalid at_utc`);
    if (eventAtMs < previousAtMs) fail(`events.jsonl line ${index + 1} has a non-monotonic at_utc`);
    if (eventAtMs > verifiedAtMs + CLOCK_SKEW_MS) fail(`events.jsonl line ${index + 1} is too far in the future`);
    previousAtMs = eventAtMs;
    probeStartMs ??= eventAtMs - event.elapsed_ms;
    if (Math.abs(eventAtMs - (probeStartMs + event.elapsed_ms)) > CLOCK_SKEW_MS) {
      fail(`events.jsonl line ${index + 1} timestamp disagrees with elapsed_ms`);
    }
    if (event.kind === "file_read" && typeof event.path !== "string") fail(`events.jsonl line ${index + 1} lacks path`);
    if (event.kind === "command" && (typeof event.command_redacted !== "string" || !Number.isInteger(event.exit_code))) {
      fail(`events.jsonl line ${index + 1} has an invalid command event`);
    }
    if (
      event.kind === "command" &&
      ((event.stdout_redacted !== undefined && typeof event.stdout_redacted !== "string") ||
        (event.stderr_redacted !== undefined && typeof event.stderr_redacted !== "string"))
    ) {
      fail(`events.jsonl line ${index + 1} has invalid redacted output`);
    }
    if (event.kind === "stage_result" && event.status !== "succeeded" && event.status !== "failed") {
      fail(`events.jsonl line ${index + 1} has an invalid stage status`);
    }
    if (event.kind === "failure" && (typeof event.finding_id !== "string" || typeof event.message_redacted !== "string")) {
      fail(`events.jsonl line ${index + 1} has an invalid failure link`);
    }
    if (event.kind === "retry" && (typeof event.finding_id !== "string" || typeof event.reason_redacted !== "string")) {
      fail(`events.jsonl line ${index + 1} has an invalid retry link`);
    }
    if (
      event.kind === "timeout" &&
      (!Number.isInteger(event.timeout_ms) || event.timeout_ms < DEADLINE_MS || event.elapsed_ms < event.timeout_ms)
    ) {
      fail(`events.jsonl line ${index + 1} has an invalid timeout`);
    }
    if (event.kind === "call_success") {
      if (
        event.method !== "GET" ||
        !Number.isInteger(event.http_status) ||
        event.http_status < 200 ||
        event.http_status >= 300 ||
        event.authenticated !== true ||
        event.parsed_json !== true ||
        typeof event.oracle_url !== "string"
      ) {
        fail(`events.jsonl line ${index + 1} is not an authenticated parsed read success`);
      }
      let eventUrl;
      let configuredUrl;
      try {
        eventUrl = new URL(event.oracle_url);
        configuredUrl = new URL(run.oracle.base_url);
      } catch {
        fail(`events.jsonl line ${index + 1} has an invalid oracle_url`);
      }
      const prefix = configuredUrl.pathname === "/" ? "/" : `${configuredUrl.pathname}/`;
      const pathMatches = eventUrl.pathname === configuredUrl.pathname || eventUrl.pathname.startsWith(prefix);
      if (
        eventUrl.origin !== configuredUrl.origin ||
        !pathMatches ||
        eventUrl.username ||
        eventUrl.password ||
        eventUrl.search ||
        eventUrl.hash
      ) {
        fail(`events.jsonl line ${index + 1} used an oracle URL outside the configured base path`);
      }
    }
    return event;
  });
  if (events[0].kind !== "file_read" || events[0].elapsed_ms !== 0) {
    fail("probe clock must start at the first recorded filesystem read");
  }
  if (probeStartMs + CLOCK_SKEW_MS < Date.parse(run.started_at_utc)) {
    fail("probe clock cannot start before the evidence bundle was prepared");
  }
  if (!events.some((event) => event.kind === "command")) fail("probe must record at least one command");
  const successes = events.filter((event) => event.kind === "call_success");
  const terminalFailures = events.filter((event) => event.kind === "failure" || event.kind === "timeout");
  if (successes.length > 1) fail("probe must record at most one reported successful read call");
  const terminal = events.at(-1);
  if (!terminal || !["call_success", "failure", "timeout"].includes(terminal.kind)) {
    fail("probe must end with call_success, failure, or timeout");
  }
  if (terminal.kind === "call_success") {
    const installIndex = events.findIndex(
      (event) => event.kind === "stage_result" && event.stage === "install" && event.status === "succeeded",
    );
    const authIndex = events.findIndex(
      (event) => event.kind === "stage_result" && event.stage === "auth" && event.status === "succeeded",
    );
    const successIndex = events.length - 1;
    if (!(installIndex >= 0 && installIndex < authIndex && authIndex < successIndex)) {
      fail("reported success stages must complete in install, auth, read order");
    }
  } else if (successes.length > 0) {
    fail("probe cannot continue after a reported successful read call");
  }
  if (terminalFailures.length === 0 && successes.length === 0) fail("probe has no terminal outcome");
  return { events, terminal, success: successes[0], probe_started_at_utc: new Date(probeStartMs).toISOString() };
}

function validateEvidenceRef(bundle, value, label) {
  if (value === "") return;
  if (
    isAbsolute(value) ||
    value.includes("\\") ||
    value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    fail(`${label} must be a safe relative bundle path when present`);
  }
  const absolute = resolve(bundle, value);
  if (!isInside(bundle, absolute) || !existsSync(absolute)) fail(`${label} must exist inside the evidence bundle`);
  const stat = lstatSync(absolute);
  if (!stat.isFile() || stat.isSymbolicLink()) fail(`${label} must reference a real bundle file`);
  if (!isInside(bundle, realpathSync(absolute))) fail(`${label} must not escape the bundle through a symlink`);
}

function validateFindings(path, run) {
  const findings = readJson(path, "findings.json");
  if (!Array.isArray(findings)) fail("findings.json must be an array");
  const requiredStrings = [
    "finding_id", "observed_at_utc", "stage", "category", "surface", "severity", "intent", "observed",
    "expected", "command_redacted", "stdout_ref", "stderr_ref", "file_ref", "oracle",
    "suspected_generator_owner", "confidence",
  ];
  const findingIds = new Set();
  for (const [index, finding] of findings.entries()) {
    if (!isRecord(finding)) fail(`finding ${index} must be an object`);
    if (finding.run_id !== run.run_id) fail(`finding ${index} has the wrong run_id`);
    for (const field of requiredStrings) {
      if (typeof finding[field] !== "string") fail(`finding ${index} is missing string field ${field}`);
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,79}$/.test(finding.finding_id)) {
      fail(`finding ${index} has an invalid finding_id`);
    }
    if (findingIds.has(finding.finding_id)) fail(`finding ${index} duplicates finding_id`);
    findingIds.add(finding.finding_id);
    if (!Number.isInteger(finding.elapsed_ms) || finding.elapsed_ms < 0) fail(`finding ${index} has invalid elapsed_ms`);
    if (!Number.isInteger(finding.exit_code)) fail(`finding ${index} has invalid exit_code`);
    if (!Array.isArray(finding.affected_kits) || !finding.affected_kits.every((item) => typeof item === "string")) {
      fail(`finding ${index} has invalid affected_kits`);
    }
    if (finding.status !== "proposed") fail(`finding ${index} status must remain proposed in immutable probe evidence`);
    if (!FINDING_CATEGORIES.has(finding.category)) fail(`finding ${index} has invalid category`);
    if (!FINDING_SEVERITIES.has(finding.severity)) fail(`finding ${index} has invalid severity`);
    if (!FINDING_CONFIDENCE.has(finding.confidence)) fail(`finding ${index} has invalid confidence`);
    if (!Number.isFinite(Date.parse(finding.observed_at_utc))) fail(`finding ${index} has invalid observed_at_utc`);
    if (finding.oracle !== run.oracle.base_url) fail(`finding ${index} must name the exact configured oracle base URL`);
    for (const field of ["stdout_ref", "stderr_ref", "file_ref"]) {
      validateEvidenceRef(dirname(path), finding[field], `finding ${index} ${field}`);
    }
  }
  return findings;
}

function validateFindingLinks(events, findings) {
  const findingIds = new Set(findings.map((finding) => finding.finding_id));
  const linked = new Set();
  for (const event of events) {
    if (event.kind !== "failure" && event.kind !== "retry") continue;
    if (!findingIds.has(event.finding_id)) fail(`${event.kind} event seq ${event.seq} references a missing finding_id`);
    if (linked.has(event.finding_id)) fail("failure/retry finding_id must be unique per event");
    linked.add(event.finding_id);
  }
}

function responseShape(value, state = { nodes: 0 }, depth = 0) {
  state.nodes += 1;
  if (state.nodes > 10_000 || depth > 50) fail("response JSON is too large or deeply nested to redact safely");
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const shapes = value.map((item) => responseShape(item, state, depth + 1));
    const unique = [...new Map(shapes.map((shape) => [JSON.stringify(shape), shape])).values()];
    return { type: "array", items: unique };
  }
  if (isRecord(value)) {
    const shapes = Object.values(value)
      .map((item) => responseShape(item, state, depth + 1))
      .sort((left, right) => compareText(JSON.stringify(left), JSON.stringify(right)));
    return {
      type: "object",
      field_count: shapes.length,
      fields: shapes.map((shape, index) => ({ slot: index + 1, value_shape: shape })),
    };
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return typeof value;
  fail("response contains a non-JSON value");
}

function secretNeedles(token) {
  if (token.length < 12) fail("PROBE_API_TOKEN must be at least 12 characters for a reliable secret scan");
  return [
    ["exact", token],
    ["urlencoded", encodeURIComponent(token)],
    // application/x-www-form-urlencoded differs from encodeURIComponent on
    // space and on !'()* so a form-posted token needs its own needle.
    ["form-urlencoded", new URLSearchParams([["t", token]]).toString().slice(2)],
    ["json-escaped", JSON.stringify(token).slice(1, -1)],
    ["base64", Buffer.from(token).toString("base64")],
    ["base64url", Buffer.from(token).toString("base64url")],
    ["hex", Buffer.from(token).toString("hex")],
  ].filter((entry, index, entries) => entry[1] && entries.findIndex((other) => other[1] === entry[1]) === index);
}

const SECRET_PATTERNS = [
  ["openai-style-key", /\bsk-[A-Za-z0-9_-]{20,}/g],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{20,}/g],
  ["stripe-live-key", /\b(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ["literal-bearer", /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{20,}/g],
  ["email-address", /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi],
];

/** RFC 2606 and RFC 6761 reserved domains cannot belong to a person. */
function isReservedExampleEmail(value) {
  const domain = value.slice(value.lastIndexOf("@") + 1).toLowerCase();
  return ["example.com", "example.net", "example.org"].includes(domain) ||
    [".example", ".invalid", ".localhost", ".test"].some((suffix) => domain.endsWith(suffix));
}

function isDependencyPath(path) {
  return path.split("/").some((segment) => CONSUMER_DEPENDENCY_ROOTS.has(segment));
}

function recordEntryPath(line) {
  const match = /^(?:"((?:[^"]|"")*)"|([^,]*)),/.exec(line);
  return match ? (match[1] ?? match[2] ?? "").replaceAll('""', '"') : "";
}

function readEntryText(entry) {
  const chunks = [];
  readRegularFile(entry, (chunk) => chunks.push(Buffer.from(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

/** Consumer paths whose email-shaped strings are vendor attribution rather
 * than caller PII: installed node_modules files, files a site-packages RECORD
 * attributes to an installed distribution, venv activation scripts, and venv
 * interpreter links. Token needles and credential patterns are never exempt. */
function dependencyEmailExemptions(entries, consumerRoot) {
  const paths = new Set();
  for (const entry of entries) {
    if (!isDependencyPath(entry.path)) continue;
    if (entry.path.split("/").includes("node_modules")) paths.add(entry.path);
    if (entry.kind === "symlink" && VENV_RUNTIME_PATH.test(entry.path)) paths.add(entry.path);
    if (entry.kind !== "file") continue;
    if (VENV_ACTIVATION_PATH.test(entry.path)) paths.add(entry.path);
    if (!SITE_PACKAGES_RECORD_PATH.test(entry.path)) continue;
    const sitePackages = dirname(dirname(entry.absolute));
    for (const line of readEntryText(entry).split(/\r?\n/)) {
      const recorded = recordEntryPath(line);
      if (!recorded) continue;
      const absolute = resolve(sitePackages, recorded);
      if (!isInside(sitePackages, absolute) || !isInside(consumerRoot, absolute)) continue;
      paths.add(relative(consumerRoot, absolute).split(sep).join("/"));
    }
  }
  return paths;
}

function redactedErrorMessage(error) {
  let message = error instanceof Error ? error.message : String(error);
  const token = process.env.PROBE_API_TOKEN;
  if (token) {
    const forms = token.length >= 12 ? secretNeedles(token).map(([, value]) => value) : [token];
    for (const form of forms) message = message.split(form).join("[REDACTED]");
  }
  for (const [, pattern] of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    message = message.replace(pattern, "[REDACTED]");
  }
  return message;
}

function scanSecrets(roots, token, values = []) {
  const needles = secretNeedles(token).map(([kind, value]) => [kind, Buffer.from(value)]);
  const findings = new Map();
  const counts = { entries: 0, symlinks: 0, dependency: 0, externalTargets: 0 };
  const declaredRoots = roots.map(([, root]) => root);
  // Credential patterns have unbounded quantifiers, so any fixed overlap has a
  // ceiling. One full read chunk keeps every match up to 64 KiB wholly inside
  // at least one scanned window, far past any realistic JWT or bearer token.
  const overlapBytes = Math.max(64 * 1024, ...needles.map(([, needle]) => needle.byteLength)) - 1;
  function record(finding) {
    findings.set(JSON.stringify(finding), finding);
  }
  function scanValue(rootName, path, location, content, emailExempt = false) {
    for (const [kind, needle] of needles) {
      if (content.includes(needle)) record({ root: rootName, path, location, detector: kind });
    }
    const text = content.toString("utf8");
    for (const [kind, pattern] of SECRET_PATTERNS) {
      if (emailExempt && kind === "email-address") continue;
      const matches = text.match(pattern);
      if (!matches) continue;
      if (kind === "email-address" && matches.every(isReservedExampleEmail)) continue;
      record({ root: rootName, path, location, detector: kind });
    }
  }
  function scanStream(rootName, path, location, fileEntry, emailExempt) {
    let tail = Buffer.alloc(0);
    readRegularFile(fileEntry, (chunk) => {
      const combined = tail.byteLength > 0 ? Buffer.concat([tail, chunk]) : chunk;
      scanValue(rootName, path, location, combined, emailExempt);
      tail = Buffer.from(combined.subarray(Math.max(0, combined.byteLength - overlapBytes)));
    });
  }
  for (const [rootName, path, content] of values) {
    scanValue(rootName, path, "content", Buffer.from(content));
  }
  for (const [rootName, root] of roots) {
    scanValue(rootName, root, "root-path", Buffer.from(root));
    const entries = [...walkEntries(root)];
    const emailExemptions = rootName === "consumer" ? dependencyEmailExemptions(entries, root) : new Set();
    for (const entry of entries) {
      counts.entries += 1;
      if (entry.kind === "symlink") counts.symlinks += 1;
      if (rootName === "consumer" && isDependencyPath(entry.path)) counts.dependency += 1;
      const emailExempt = emailExemptions.has(entry.path) || (KIT_ROOTS.has(rootName) && KIT_VENDOR_PATH.test(entry.path));
      scanValue(rootName, entry.path, "path", Buffer.from(entry.path), emailExempt);
      if (entry.kind === "file") scanStream(rootName, entry.path, "content", entry, emailExempt);
      if (entry.kind !== "symlink") continue;
      scanValue(rootName, entry.path, "symlink", entry.payload, emailExempt);
      if (rootName !== "consumer") continue;
      // Links are never traversed, so consumer content behind a link is only
      // attested when the target lands inside a declared root. The one
      // exception, a venv interpreter link to a regular file, has that file's
      // content scanned in place instead of being excluded.
      let target;
      try {
        target = realpathSync(entry.absolute);
      } catch {
        fail("consumer symlink target cannot be resolved");
      }
      if (declaredRoots.some((declared) => isInside(declared, target))) continue;
      const targetStat = lstatSync(target);
      if (!VENV_RUNTIME_PATH.test(entry.path) || !targetStat.isFile()) {
        fail("consumer symlink target escapes declared scan roots");
      }
      scanStream(rootName, entry.path, "link-target", { absolute: target, stat: targetStat }, emailExempt);
      counts.externalTargets += 1;
    }
  }
  return { findings: [...findings.values()], counts };
}

function secretScanReport(scan, rootsStable = true) {
  const { counts } = scan;
  const summary =
    `SCANNED: ${counts.entries} entries, including ${counts.symlinks} symlink entries and ${counts.dependency} consumer dependency entries; ${counts.externalTargets} external venv interpreter targets read\n` +
    "EMAIL_EXEMPTIONS: installed node_modules files, RECORD-attributed site-packages files, venv activation scripts, and venv interpreter links are not classified as caller PII\n";
  if (scan.findings.length === 0) {
    if (!rootsStable) return `INCONCLUSIVE: scanned roots changed during verification\n${summary}`;
    return `NO_MATCHES: configured token, derived forms, and credential patterns absent from scanned entries\n${summary}`;
  }
  const rows = scan.findings.map((finding) => {
    const pathHash = createHash("sha256").update(finding.path).digest("hex");
    return `${finding.root}/sha256:${pathHash}: ${finding.detector} in ${finding.location}`;
  });
  return `FAIL: ${scan.findings.length} secret finding(s)\n${summary}${rows.join("\n")}\n`;
}

/** Run the generator twice from a clean checkout so the kits carry
 * prepare-recorded provenance instead of caller-asserted hashes. Everything the
 * build can read is hashed before and after; the checkout must stay clean. */
function generateOwnedKits(values, input, kitA, kitB, otherRoots, out) {
  const generatorRoot = normalizedAbsolute(option(values, "--generator-root"), "generator root");
  const spec = normalizedAbsolute(option(values, "--spec"), "spec");
  const config = normalizedAbsolute(option(values, "--config"), "config");
  const lockfile = resolve(generatorRoot, "pnpm-lock.yaml");
  assertDirectory(generatorRoot, "generator root");
  assertSeparateRoots([["generator root", generatorRoot], ["kit A", kitA], ["kit B", kitB], ...otherRoots]);
  for (const [path, label] of [[spec, "spec"], [config, "config"]]) {
    for (const [rootName, root] of [["kit A", kitA], ["kit B", kitB], ...otherRoots]) {
      if (isInside(root, path)) fail(`${label} must not be inside ${rootName}`);
    }
  }
  const commit = assertCleanGeneratorCheckout(generatorRoot);
  if (commit !== input.generator_commit) fail("run input generator_commit does not match the clean checkout HEAD");
  const sources = [
    ["spec_sha256", spec, "the selected spec"],
    ["config_sha256", config, "the selected config"],
    ["lockfile_sha256", lockfile, "the generator checkout pnpm-lock.yaml"],
  ];
  const sourceHashes = {};
  for (const [field, path, label] of sources) {
    sourceHashes[field] = sha256File(path, label);
    if (input[field] !== sourceHashes[field]) fail(`run input ${field} does not match ${label}`);
  }
  const modules = resolve(generatorRoot, "node_modules");
  if (!existsSync(modules)) fail("generator checkout must have an in-tree node_modules directory");
  assertDirectory(modules, "generator node_modules");
  const tsc = resolve(modules, "typescript/bin/tsc");
  const cli = resolve(generatorRoot, "bin/lockstep.mjs");
  const installedLockfile = resolve(modules, ".pnpm/lock.yaml");
  if (!existsSync(tsc) || !existsSync(cli) || !existsSync(installedLockfile)) {
    fail("generator checkout must have a pnpm frozen install and bin/lockstep.mjs");
  }
  if (!isInside(modules, realpathSync(tsc)) || !isInside(modules, realpathSync(installedLockfile))) {
    fail("generator compiler or installed lockfile resolves outside node_modules");
  }
  const installedLockSha256 = sha256File(installedLockfile, "installed pnpm lockfile");
  if (installedLockSha256 !== sourceHashes.lockfile_sha256) {
    fail("installed dependencies do not match the generator checkout pnpm-lock.yaml");
  }
  const installedTreeSha256 = installedTreeDigest(generatorRoot, modules);
  // Build output is ignored by git, so a stale dist/ is invisible to the clean
  // check and a no-op compiler would bind a kit to a commit it never compiled.
  rmSync(resolve(generatorRoot, "dist"), { recursive: true, force: true });
  const env = generationEnvironment();
  const steps = [];
  const evidence = (rest) => ({
    schema_version: GENERATION_SCHEMA_VERSION,
    mode: "producer_owned",
    generator_commit: commit,
    ...sourceHashes,
    installed_lock_sha256: installedLockSha256,
    installed_tree_sha256: installedTreeSha256,
    installed_dependency_contents: "recorded_not_verified",
    checkout_clean_before: true,
    ...rest,
    steps,
  });
  const runStep = (stage, command, args) => {
    const started = process.hrtime.bigint();
    const result = spawnSync(process.execPath, args, { cwd: generatorRoot, env, encoding: "utf8" });
    const step = {
      stage,
      command,
      exit_code: result.status ?? 1,
      duration_ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
    };
    steps.push(step);
    if (step.exit_code !== 0) {
      writeJson(resolve(out, "generation.json"), evidence({ checkout_clean_after: null, inputs_unchanged_after_generation: null }));
      fail(`${stage} failed with exit ${step.exit_code}`);
    }
  };
  runStep("build_generator", "node node_modules/typescript/bin/tsc -p tsconfig.build.json", [tsc, "-p", "tsconfig.build.json"]);
  // The probe consumes TypeScript or Python only, and generationEnvironment()
  // has no PATH or HOME. Go's gate would then run only where the default search
  // path happens to hold a go binary (/usr/bin/go on Linux runners), and fail
  // there for want of a build cache. Skip it so preparation is the same on
  // every machine. The flag is in the recorded command, so the evidence says so.
  runStep(
    "generate_a",
    "node bin/lockstep.mjs generate <SPEC> --config <CONFIG> --out <KIT_A> --skip-go-gate",
    [cli, "generate", spec, "--config", config, "--out", kitA, "--skip-go-gate"],
  );
  runStep(
    "generate_b",
    "node bin/lockstep.mjs generate <SPEC> --config <CONFIG> --out <KIT_B> --skip-go-gate",
    [cli, "generate", spec, "--config", config, "--out", kitB, "--skip-go-gate"],
  );
  const unchanged =
    assertCleanGeneratorCheckout(generatorRoot) === commit &&
    sources.every(([field, path, label]) => sha256File(path, label) === sourceHashes[field]) &&
    installedTreeDigest(generatorRoot, modules) === installedTreeSha256;
  if (!unchanged) fail("generator checkout, installed dependencies, or selected inputs changed during preparation");
  return evidence({
    checkout_clean_after: true,
    inputs_unchanged_after_generation: true,
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
  });
}

function prepare(values) {
  assertNoUnknownOptions(
    values,
    new Set(["--kit-a", "--kit-b", "--consumer", "--out", "--run", "--generator-root", "--spec", "--config"]),
  );
  const ownedNames = ["--generator-root", "--spec", "--config"];
  const ownedCount = ownedNames.filter((name) => values.has(name)).length;
  if (ownedCount !== 0 && ownedCount !== ownedNames.length) {
    fail("producer-owned prepare requires --generator-root, --spec, and --config together");
  }
  const producerOwned = ownedCount === ownedNames.length;
  const rawKitA = option(values, "--kit-a");
  const rawKitB = option(values, "--kit-b");
  const kitA = normalizedAbsolute(rawKitA, "kit A", !producerOwned || existsSync(rawKitA));
  const kitB = normalizedAbsolute(rawKitB, "kit B", !producerOwned || existsSync(rawKitB));
  const consumer = normalizedAbsolute(option(values, "--consumer"), "consumer");
  const rawOut = option(values, "--out");
  const out = normalizedAbsolute(rawOut, "output", existsSync(rawOut));
  const runInputPath = normalizedAbsolute(option(values, "--run"), "run input");
  assertDirectory(consumer, "consumer");
  if (!producerOwned) for (const [path, label] of [[kitA, "kit A"], [kitB, "kit B"]]) assertDirectory(path, label);
  assertSeparateRoots([["kit A", kitA], ["kit B", kitB], ["consumer", consumer], ["output", out]]);
  if (readdirSync(consumer).length !== 0) fail("consumer directory must be fresh and empty at prepare time");
  assertEmptyOutput(out);

  const input = validateRunInput(readJson(runInputPath, "run input"));
  if (!producerOwned && input.oracle.kind !== "test-fixture") {
    fail("independent oracle preparation requires producer-owned generator execution");
  }
  const token = process.env.PROBE_API_TOKEN;
  if (!token) fail("PROBE_API_TOKEN is required for fail-closed secret scanning");
  let generation;
  if (producerOwned) {
    assertEmptyOutput(kitA, "kit A");
    assertEmptyOutput(kitB, "kit B");
    generation = generateOwnedKits(values, input, kitA, kitB, [["consumer", consumer], ["output", out]], out);
  } else {
    generation = { schema_version: GENERATION_SCHEMA_VERSION, mode: "caller_provided_trees", limitation: CALLER_PROVIDED_LIMITATION };
  }
  const initialScan = scanSecrets(
    [["kit-a", kitA], ["kit-b", kitB], ["consumer", consumer]],
    token,
    [["run-input", "run-input.json", JSON.stringify(input)]],
  );
  if (initialScan.findings.length > 0) fail("prepared trees contain the configured token or a credential pattern");
  const manifestA = hashManifest(kitA);
  const manifestB = hashManifest(kitB);
  const diff = manifestDiff(manifestA, manifestB);
  writeJson(resolve(out, "generation.json"), generation);
  writeJson(resolve(out, "hash-manifest-a.json"), manifestA);
  writeJson(resolve(out, "hash-manifest-b.json"), manifestB);
  writeJson(resolve(out, "determinism.diff"), diff);
  writeJson(resolve(out, "prepared-run.json"), {
    schema_version: RUN_SCHEMA_VERSION,
    ...input,
    started_at_utc: new Date().toISOString(),
    deadline_ms: DEADLINE_MS,
    kit_a_path: kitA,
    kit_b_path: kitB,
    consumer_path: consumer,
    fresh_consumer_at_prepare: true,
    determinism_evidence: {
      mode: generation.mode,
      comparison: "two_separately_generated_input_trees",
      limitation: "prepare-time artifacts are untrusted; verify recomputes both current kit trees",
    },
    qualifies_for_real_gate: false,
  });
  writeFileSync(resolve(out, "events.jsonl"), "", { flag: "wx" });
  writeJson(resolve(out, "findings.json"), []);
  if (diff.length > 0) fail(`generation is not byte-identical: ${diff.length} file difference(s)`);
  process.stdout.write(producerOwned
    ? `prepared ${input.run_id}: ${manifestA.length} entries, byte-identical producer-owned generations; verify will recompute both current trees\n`
    : `prepared ${input.run_id}: ${manifestA.length} entries, byte-identical caller-provided trees; verify will recompute both current trees\n`);
}

function verify(values) {
  assertNoUnknownOptions(values, new Set(["--bundle", "--kit-a", "--kit-b", "--consumer"]));
  const bundle = normalizedAbsolute(option(values, "--bundle"), "bundle");
  const kitA = normalizedAbsolute(option(values, "--kit-a"), "kit A");
  const kitB = normalizedAbsolute(option(values, "--kit-b"), "kit B");
  const consumer = normalizedAbsolute(option(values, "--consumer"), "consumer");
  for (const [path, label] of [[bundle, "bundle"], [kitA, "kit A"], [kitB, "kit B"], [consumer, "consumer"]]) {
    assertDirectory(path, label);
  }
  assertSeparateRoots([["bundle", bundle], ["kit A", kitA], ["kit B", kitB], ["consumer", consumer]]);

  replaceJson(resolve(bundle, "result.json"), {
    schema_version: 2,
    status: "VERIFICATION_INCOMPLETE",
    ok: false,
    qualifies_for_real_gate: false,
    mechanics_validated: false,
    limitations: ["verification did not complete"],
  });
  replaceText(resolve(bundle, "secret-scan.txt"), "NOT_RUN: verification did not reach the secret scan\n");
  replaceJson(resolve(bundle, "response.redacted.json"), { present: false, status: "NOT_RUN" });
  for (const name of ["commands.redacted.txt", "stdout.redacted.txt", "stderr.redacted.txt"]) {
    replaceText(resolve(bundle, name), "NOT_RUN: verification did not complete\n");
  }

  const token = process.env.PROBE_API_TOKEN;
  if (!token) {
    for (const name of ["hash-manifest-a.json", "hash-manifest-b.json", "determinism.diff"]) {
      replaceJson(resolve(bundle, name), []);
    }
    fail("PROBE_API_TOKEN is required for fail-closed secret scanning");
  }
  let bundlePreflight;
  let bundleStable = false;
  try {
    const before = hashManifest(bundle);
    bundlePreflight = scanSecrets([["bundle", bundle]], token);
    const after = hashManifest(bundle);
    bundleStable = manifestDiff(before, after).length === 0;
  } finally {
    for (const name of ["hash-manifest-a.json", "hash-manifest-b.json", "determinism.diff"]) {
      replaceJson(resolve(bundle, name), []);
    }
  }
  if (bundlePreflight.findings.length > 0 || !bundleStable) {
    replaceText(resolve(bundle, "secret-scan.txt"), secretScanReport(bundlePreflight, bundleStable));
    replaceJson(resolve(bundle, "result.json"), {
      schema_version: 2,
      status: "VERIFICATION_INCOMPLETE",
      ok: false,
      qualifies_for_real_gate: false,
      mechanics_validated: false,
      observations: { configured_token_and_credential_patterns_absent: false },
      limitations: ["bundle preflight secret scan did not pass"],
    });
    fail(bundlePreflight.findings.length > 0 ? "bundle preflight secret scan failed" : "bundle changed during preflight scan");
  }

  const preparedRunPath = resolve(bundle, "prepared-run.json");
  const run = validatePreparedRun(readJson(preparedRunPath, "prepared-run.json"));
  if (run.kit_a_path !== kitA || run.kit_b_path !== kitB || run.consumer_path !== consumer) {
    fail("verify paths do not match the prepared run");
  }
  validateGenerationEvidence(resolve(bundle, "generation.json"), run);
  const producerOwned = run.generation_mode === "producer_owned";
  const parsedEvents = parseEvents(resolve(bundle, "events.jsonl"), run);
  const { events, terminal, success, probe_started_at_utc } = parsedEvents;
  const findings = validateFindings(resolve(bundle, "findings.json"), run);
  validateFindingLinks(events, findings);
  const rawResponse = readStdinLimited();
  let responseArtifact = { present: false };
  if (rawResponse.trim() !== "") {
    let response;
    try {
      response = JSON.parse(rawResponse);
    } catch {
      fail("stdin response must be valid JSON when present");
    }
    responseArtifact = {
      present: true,
      ...(success ? { reported_http_status: success.http_status } : {}),
      shape: responseShape(response),
    };
  } else if (success) {
    fail("a reported call_success requires one parsed JSON response on stdin");
  }
  const commands = events.filter((event) => event.kind === "command");

  const evidenceRoots = [["bundle", bundle], ["kit-a", kitA], ["kit-b", kitB], ["consumer", consumer]];
  const beforeScan = captureTrees(evidenceRoots);
  const scan = scanSecrets(evidenceRoots, token);
  const afterScan = captureTrees(evidenceRoots);
  const rootChanges = beforeScan.flatMap((before) => {
    const after = afterScan.find((candidate) => candidate.rootName === before.rootName);
    if (!after) fail("evidence root disappeared during verification");
    return manifestDiff(before.manifest, after.manifest).map((change) => ({ root: before.rootName, ...change }));
  });
  const manifestA = afterScan.find((capture) => capture.rootName === "kit-a")?.manifest;
  const manifestB = afterScan.find((capture) => capture.rootName === "kit-b")?.manifest;
  if (!manifestA || !manifestB) fail("kit evidence snapshots are missing");
  const currentTreesDiff = manifestDiff(manifestA, manifestB);
  const kitChanges = rootChanges.filter((change) => change.root === "kit-a" || change.root === "kit-b");
  const scannedRootsStable = rootChanges.length === 0;
  const kitTreesStable = kitChanges.length === 0;
  const currentTreesIdentical = currentTreesDiff.length === 0 && kitTreesStable;
  const determinismDiff = [
    ...currentTreesDiff,
    ...kitChanges.map((change) => ({
      tree: change.root,
      path: change.path,
      change: "changed_during_verify",
      observed_change: change.change,
    })),
  ];
  const observations = {
    reported_under_15_minutes: success ? success.elapsed_ms < DEADLINE_MS : false,
    reported_zero_human_hints: run.human_hints === 0,
    reported_auth_discovered: events.some(
      (event) => event.kind === "stage_result" && event.stage === "auth" && event.status === "succeeded",
    ),
    independent_oracle_configured: run.oracle.kind === "independent",
    reported_read_only: success?.method === "GET",
    reported_parsed_json: success?.parsed_json === true,
    generator_execution_reported_by_prepare: producerOwned,
    current_trees_identical_at_verify: currentTreesIdentical,
    scanned_roots_stable_during_verify: scannedRootsStable,
    configured_token_and_credential_patterns_absent: scan.findings.length === 0 && scannedRootsStable,
  };
  const mechanicsValidated = currentTreesIdentical && scannedRootsStable && scan.findings.length === 0;
  const blockers = [
    "event_stream_is_caller_authored_and_unattested",
    "elapsed_time_is_caller_reported_not_independently_measured",
    "http_exchange_is_not_observed_by_this_validator",
    "provenance_hashes_are_unattested_inputs",
    ...(producerOwned
      ? ["producer_owned_generation_evidence_is_unsigned", "installed_dependency_contents_are_recorded_not_verified"]
      : ["generator_execution_is_not_invoked_or_observed"]),
    "prepare_to_verify_phase_is_caller_mutable",
    "pii_and_arbitrary_secret_absence_is_not_proven",
  ];
  if (!success) blockers.push("no_reported_successful_call");
  if (!observations.reported_under_15_minutes) blockers.push("under_15_minutes_not_reported");
  if (!observations.independent_oracle_configured) blockers.push("independent_oracle_not_configured");
  if (!observations.current_trees_identical_at_verify) blockers.push("current_kit_trees_not_identical");
  if (!observations.scanned_roots_stable_during_verify) blockers.push("scanned_roots_changed_during_verify");
  if (scan.findings.length > 0) blockers.push("configured_token_or_credential_pattern_detected");
  const probeOutcome = terminal.kind === "call_success"
    ? "reported_success"
    : terminal.kind === "timeout"
      ? "reported_timeout"
      : "reported_failure";
  const result = {
    schema_version: 2,
    run_id: run.run_id,
    language: run.language,
    human_hints: run.human_hints,
    oracle: run.oracle,
    generator_commit: run.generator_commit,
    spec_sha256: run.spec_sha256,
    config_sha256: run.config_sha256,
    ...(run.lockfile_sha256 === undefined ? {} : { lockfile_sha256: run.lockfile_sha256 }),
    started_at_utc: run.started_at_utc,
    probe_started_at_utc,
    completed_at_utc: new Date().toISOString(),
    generation_mode: run.generation_mode,
    status: "EVIDENCE_VALIDATED_ONLY",
    probe_outcome: probeOutcome,
    first_success_elapsed_ms: success?.elapsed_ms ?? null,
    ok: false,
    qualifies_for_real_gate: false,
    mechanics_validated: mechanicsValidated,
    finding_count: findings.length,
    tree_evidence: {
      comparison: "both kit trees and all scanned roots captured before and after the secret scan",
      temporal_attestation: false,
    },
    oracle_evidence: {
      kind: run.oracle.kind,
      base_url: run.oracle.base_url,
      reported_call: success
        ? {
            url: success.oracle_url,
            method: success.method,
            http_status: success.http_status,
            authenticated: success.authenticated,
            parsed_json: success.parsed_json,
          }
        : null,
    },
    observations,
    real_gate: {
      status: "blocked_untrusted_attestation",
      blockers,
    },
    limitations: [
      "events, elapsed times, oracle exchange fields, and provenance hashes are caller-reported",
      "this validator checks bundle mechanics and schema only; it does not attest agent identity or network traffic",
      ...(producerOwned
        ? [
            "prepare reports that it invoked the generator twice from a clean checkout and recomputed input provenance; this validator cannot re-attest that from the bundle, and the evidence is not signed by a trusted runner",
            "prepare hashed the installed dependency tree it executed; those contents are recorded, not verified against lockfile registry integrity",
          ]
        : ["prepare compared caller-provided kit trees; generator execution was not invoked or observed"]),
      "both current kit trees are recomputed, but the caller can mutate both between prepare and verify",
      "all scanned roots must remain stable across the verification scan",
      "symlink names and payloads are scanned and hashed; link targets are never traversed",
      "consumer links must resolve inside a declared root, except venv interpreter links whose regular-file target content is scanned in place",
      "email detection exempts installed node_modules files, RECORD-attributed site-packages files, venv activation scripts, and venv interpreter links",
      "free text is caller-redacted; this scan cannot prove the absence of all PII or arbitrary credential formats",
    ],
  };
  const scanConclusive = scan.findings.length === 0 && scannedRootsStable;
  const redactedScanFailureResult = {
    schema_version: 2,
    status: "EVIDENCE_VALIDATED_ONLY",
    probe_outcome: probeOutcome,
    ok: false,
    qualifies_for_real_gate: false,
    mechanics_validated: false,
    finding_count: findings.length,
    observations: {
      current_trees_identical_at_verify: currentTreesIdentical,
      scanned_roots_stable_during_verify: scannedRootsStable,
      configured_token_and_credential_patterns_absent: false,
    },
    real_gate: {
      status: "blocked_untrusted_attestation",
      blockers: [
        ...(scan.findings.length > 0 ? ["configured_token_or_credential_pattern_detected"] : []),
        ...(!currentTreesIdentical ? ["current_kit_trees_not_identical"] : []),
        ...(!scannedRootsStable ? ["scanned_roots_changed_during_verify"] : []),
      ],
    },
    limitations: ["caller-supplied metadata is omitted because the secret scan failed"],
  };
  if (scanConclusive) {
    replaceJson(resolve(bundle, "hash-manifest-a.json"), manifestA);
    replaceJson(resolve(bundle, "hash-manifest-b.json"), manifestB);
    replaceJson(resolve(bundle, "determinism.diff"), determinismDiff);
    replaceJson(resolve(bundle, "response.redacted.json"), responseArtifact);
    replaceText(resolve(bundle, "commands.redacted.txt"), `${commands.map((event) => event.command_redacted).join("\n")}\n`);
    replaceText(resolve(bundle, "stdout.redacted.txt"), `${commands.map((event) => event.stdout_redacted ?? "").join("\n")}\n`);
    replaceText(resolve(bundle, "stderr.redacted.txt"), `${commands.map((event) => event.stderr_redacted ?? "").join("\n")}\n`);
  } else {
    replaceJson(resolve(bundle, "hash-manifest-a.json"), []);
    replaceJson(resolve(bundle, "hash-manifest-b.json"), []);
    replaceJson(resolve(bundle, "determinism.diff"), []);
  }
  replaceText(resolve(bundle, "secret-scan.txt"), secretScanReport(scan, scannedRootsStable));
  replaceJson(resolve(bundle, "result.json"), scanConclusive ? result : redactedScanFailureResult);
  if (!mechanicsValidated) {
    const failed = [];
    if (currentTreesDiff.length > 0) failed.push("current kit trees differ");
    if (!scannedRootsStable) failed.push("scanned roots changed during verify");
    if (scan.findings.length > 0) failed.push("secret scan failed");
    fail(`evidence mechanics failed: ${failed.join(", ")}`);
  }
  process.stdout.write(`EVIDENCE_VALIDATED_ONLY ${run.run_id}: ${probeOutcome}; real gate remains blocked\n`);
}

try {
  const { phase, values } = parseArgs(process.argv.slice(2));
  if (phase === "prepare") prepare(values);
  else verify(values);
} catch (error) {
  process.stderr.write(`cold-start probe failed: ${redactedErrorMessage(error)}\n`);
  process.exitCode = 1;
}
