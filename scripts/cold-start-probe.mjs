#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const DEADLINE_MS = 15 * 60 * 1000;
const RUN_SCHEMA_VERSION = 3;
const CLOCK_SKEW_MS = 5_000;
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
    return resolve(realpathSync(parent), normalized.slice(parent.length + 1));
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

function assertFile(path, label) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) fail(`${label} must be a real file`);
}

function assertEmptyOutput(path) {
  if (!existsSync(path)) {
    mkdirSync(path);
    return;
  }
  assertDirectory(path, "output");
  if (readdirSync(path).length !== 0) fail("output directory must be empty");
}

function walkFiles(root, options = {}) {
  const allowSymlinks = options.allowSymlinks === true;
  const dependencyRoots = options.dependencyRoots ?? new Set();
  const files = [];
  function visit(directory, prefix, dependency = false) {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name));
    for (const entry of entries) {
      const absolute = resolve(directory, entry.name);
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const inDependencyRoot = dependency || dependencyRoots.has(entry.name);
      if (entry.isSymbolicLink()) {
        if (!allowSymlinks) fail(`unsafe symlink in scanned tree: ${path}`);
        files.push({ absolute, path, symlink: true, dependency: inDependencyRoot });
        continue;
      }
      if (entry.isDirectory()) visit(absolute, path, inDependencyRoot);
      else if (entry.isFile()) files.push({ absolute, path, symlink: false, dependency: inDependencyRoot });
      else fail(`unsupported filesystem entry in scanned tree: ${path}`);
    }
  }
  visit(root, "");
  return files.sort((a, b) => compareText(a.path, b.path));
}

function hashManifest(root) {
  return walkFiles(root).map(({ absolute, path }) => {
    const content = readFileSync(absolute);
    return {
      path,
      bytes: content.byteLength,
      sha256: createHash("sha256").update(content).digest("hex"),
    };
  });
}

function hashInstalledTree(modules) {
  const digest = createHash("sha256");
  for (const file of walkFiles(modules, { allowSymlinks: true })) {
    const content = file.symlink ? `link:${readlinkSync(file.absolute)}` : sha256File(file.absolute);
    digest.update(`${file.path}\u0000${content}\n`);
  }
  return digest.digest("hex");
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
    if (oldEntry.sha256 !== newEntry.sha256 || oldEntry.bytes !== newEntry.bytes) {
      return [{ path, change: "changed" }];
    }
    return [];
  });
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
}

function replaceText(path, text) {
  if (!existsSync(path)) {
    writeFileSync(path, text, { flag: "wx" });
    return;
  }
  const current = lstatSync(path);
  if (!current.isFile() || current.isSymbolicLink()) fail(`${path} must remain a real file`);
  const temporary = `${path}.final.tmp`;
  writeFileSync(temporary, text, { flag: "wx" });
  renameSync(temporary, path);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function runProcess(command, args, cwd, env = process.env) {
  const started = process.hrtime.bigint();
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8" });
  return {
    exit_code: result.status ?? 1,
    duration_ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
    error: result.error instanceof Error ? "spawn_error" : undefined,
  };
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

function assertContainedDependencyTree(generatorRoot) {
  const modules = resolve(generatorRoot, "node_modules");
  if (!existsSync(modules)) fail("generator checkout must have an in-tree node_modules directory");
  assertDirectory(modules, "generator node_modules");
  if (realpathSync(modules) !== modules) fail("generator node_modules must not resolve outside the checkout");
  for (const file of walkFiles(modules, { allowSymlinks: true })) {
    if (!file.symlink) continue;
    let target;
    try {
      target = realpathSync(file.absolute);
    } catch {
      fail(`generator dependency symlink cannot be resolved: ${file.path}`);
    }
    if (!isInside(generatorRoot, target)) fail(`generator dependency symlink escapes the clean checkout: ${file.path}`);
  }
  return modules;
}

function replaceJson(path, value) {
  const current = lstatSync(path);
  if (!current.isFile() || current.isSymbolicLink()) fail("run.json must remain a real file inside the evidence bundle");
  const temporary = `${path}.final.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  const pending = lstatSync(temporary);
  if (!pending.isFile() || pending.isSymbolicLink()) fail("final run.json temporary must remain a real file");
  renameSync(temporary, path);
}

function readJson(path, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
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
    "prepared_at_utc",
    "deadline_ms",
    "kit_path",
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
    fail(`run.json prepared evidence schema_version must be ${RUN_SCHEMA_VERSION}; re-run prepare`);
  }
  if (value.deadline_ms !== DEADLINE_MS) {
    fail("run.json has an unsupported deadline");
  }
  const input = validateRunInput(value);
  if (typeof value.prepared_at_utc !== "string" || !Number.isFinite(Date.parse(value.prepared_at_utc))) {
    fail("run.json prepared_at_utc is invalid");
  }
  if (typeof value.kit_path !== "string" || typeof value.consumer_path !== "string") {
    fail("run.json is missing prepared paths");
  }
  const evidence = value.determinism_evidence;
  const fixtureEvidence =
    isRecord(evidence) &&
    evidence.mode === "fixture_input_trees" &&
    evidence.comparison === "two_caller_provided_input_trees" &&
    evidence.limitation === "test-fixture mode compares caller-provided kit trees; it does not invoke the generator";
  const ownedEvidence =
    isRecord(evidence) &&
    evidence.mode === "producer_owned" &&
    evidence.comparison === "two_supervisor_generated_trees" &&
    evidence.generator_execution === "invoked_and_observed_by_prepare" &&
    evidence.input_provenance === "recomputed_by_prepare";
  if (value.qualifies_for_real_gate !== false || value.fresh_consumer_at_prepare !== true || (!fixtureEvidence && !ownedEvidence)) {
    fail("run.json prepared evidence contract was modified");
  }
  return {
    ...input,
    prepared_at_utc: value.prepared_at_utc,
    kit_path: value.kit_path,
    consumer_path: value.consumer_path,
    generation_mode: ownedEvidence ? "producer_owned" : "fixture_input_trees",
  };
}

function validateGenerationEvidence(path, run) {
  const evidence = readJson(path, "generation.json");
  if (!isRecord(evidence) || evidence.schema_version !== 1 || evidence.mode !== run.generation_mode) {
    fail("generation.json does not match the prepared generation mode");
  }
  if (run.generation_mode === "fixture_input_trees") {
    if (evidence.limitation !== "caller-provided test-fixture trees; generator execution was not observed") {
      fail("generation.json fixture limitation was modified");
    }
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
    evidence.steps.length !== 3 ||
    evidence.steps.some((step) => !isRecord(step) || step.exit_code !== 0)
  ) {
    fail("generation.json producer-owned provenance is incomplete or inconsistent");
  }
  const stages = evidence.steps.map((step) => step.stage);
  if (stages.join(",") !== "build_generator,generate_a,generate_b") {
    fail("generation.json producer-owned steps are invalid");
  }
  return evidence;
}

function parseEvents(path, run) {
  const text = readFileSync(path, "utf8");
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) fail("events.jsonl must contain structured events");
  let previousElapsed = -1;
  let previousAtMs = -1;
  let startedAtMs;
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
    if (!Number.isFinite(eventAtMs)) {
      fail(`events.jsonl line ${index + 1} has an invalid at_utc`);
    }
    if (eventAtMs < previousAtMs) {
      fail(`events.jsonl line ${index + 1} has a non-monotonic at_utc`);
    }
    if (eventAtMs > verifiedAtMs + CLOCK_SKEW_MS) {
      fail(`events.jsonl line ${index + 1} is too far in the future`);
    }
    previousAtMs = eventAtMs;
    startedAtMs ??= eventAtMs - event.elapsed_ms;
    const expectedTime = startedAtMs + event.elapsed_ms;
    if (Math.abs(eventAtMs - expectedTime) > CLOCK_SKEW_MS) {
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
  if (startedAtMs < Date.parse(run.prepared_at_utc)) {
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
  return { events, terminal, success: successes[0], started_at_utc: new Date(startedAtMs).toISOString() };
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
    if (findingIds.has(finding.finding_id)) fail(`finding ${index} duplicates finding_id ${finding.finding_id}`);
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
    if (linked.has(event.finding_id)) fail(`failure/retry finding_id ${event.finding_id} must be unique per event`);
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
    ["base64", Buffer.from(token).toString("base64")],
    ["base64url", Buffer.from(token).toString("base64url")],
    ["hex", Buffer.from(token).toString("hex")],
  ].filter((entry, index, entries) => entry[1] && entries.findIndex((other) => other[1] === entry[1]) === index);
}

const SECRET_PATTERNS = [
  ["openai-style-key", /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g],
  ["stripe-live-key", /\b(?:sk|rk|pk)_live_[A-Za-z0-9]{16,}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ["literal-bearer", /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{20,}\b/g],
  ["email-address", /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi],
];

function isReservedExampleEmail(value) {
  const domain = value.slice(value.lastIndexOf("@") + 1).toLowerCase();
  return ["example.com", "example.net", "example.org"].includes(domain) ||
    [".example", ".invalid", ".localhost", ".test"].some((suffix) => domain.endsWith(suffix));
}

function recordEntryPath(line) {
  const match = /^(?:"((?:[^"]|"")*)"|([^,]*)),/.exec(line);
  return match ? (match[1] ?? match[2] ?? "").replaceAll('""', '"') : "";
}

function dependencyEmailExemptions(files, consumerRoot) {
  const paths = new Set();
  const nodeMetadataNames = /^(?:package\.json|licen[cs]e(?:\.[a-z0-9]+)?|authors?(?:\.[a-z0-9]+)?|notice(?:\.[a-z0-9]+)?)$/i;
  const activationPath = /(?:^|\/)(?:\.venv|venv)\/bin\/(?:activate(?:\.(?:csh|fish))?|Activate\.ps1)$/;
  const recordPath = /(?:^|\/)(?:\.venv|venv)\/(?:lib\/python\d+(?:\.\d+)?|Lib)\/site-packages\/[^/]+\.dist-info\/RECORD$/;
  for (const file of files) {
    if (!file.dependency || file.symlink) continue;
    const segments = file.path.split("/");
    const name = segments.at(-1) ?? "";
    if (segments.includes("node_modules") && nodeMetadataNames.test(name)) paths.add(file.path);
    if (activationPath.test(file.path)) paths.add(file.path);
    if (!recordPath.test(file.path)) continue;
    const sitePackages = dirname(dirname(file.absolute));
    for (const line of readFileSync(file.absolute, "utf8").split(/\r?\n/)) {
      const entry = recordEntryPath(line);
      if (!entry) continue;
      const absolute = resolve(sitePackages, entry);
      if (!isInside(sitePackages, absolute) || !isInside(consumerRoot, absolute)) continue;
      paths.add(relative(consumerRoot, absolute).split(sep).join("/"));
    }
  }
  return paths;
}

function scanSecrets(roots, token) {
  const needles = secretNeedles(token).map(([kind, value]) => [kind, Buffer.from(value)]);
  const findings = [];
  let filesScanned = 0;
  let symlinksScanned = 0;
  let externalRuntimeTargetsUnscanned = 0;
  let dependencyEntriesScanned = 0;
  const declaredRoots = roots.map(([, root]) => realpathSync(root));
  function inspect(content, rootName, file, emailExemptions) {
    for (const [kind, needle] of needles) {
      if (content.includes(needle)) findings.push({ root: rootName, path: file.path, detector: kind });
    }
    const text = content.toString("utf8");
    for (const [kind, pattern] of SECRET_PATTERNS) {
      // Only files attributed to an installed package by Python RECORD, narrow
      // package-manager metadata, or standard venv activation paths may carry
      // vendor emails without being classified as caller PII.
      if (file.dependency && kind === "email-address" && emailExemptions.has(file.path)) continue;
      const matches = [...text.matchAll(new RegExp(pattern.source, pattern.flags))].map((match) => match[0]);
      if (kind === "email-address" && matches.length > 0 && matches.every(isReservedExampleEmail)) continue;
      if (matches.length > 0) findings.push({ root: rootName, path: file.path, detector: kind });
    }
  }
  for (const [rootName, root] of roots) {
    const files = walkFiles(root, {
      allowSymlinks: rootName === "consumer",
      dependencyRoots: rootName === "consumer" ? CONSUMER_DEPENDENCY_ROOTS : new Set(),
    });
    const emailExemptions = rootName === "consumer" ? dependencyEmailExemptions(files, root) : new Set();
    for (const file of files) {
      filesScanned += 1;
      if (file.symlink) symlinksScanned += 1;
      if (file.dependency) dependencyEntriesScanned += 1;
      if (!file.symlink) {
        inspect(readFileSync(file.absolute), rootName, file, emailExemptions);
        continue;
      }
      inspect(Buffer.from(`${file.path}\0${readlinkSync(file.absolute)}`), rootName, file, emailExemptions);
      let target;
      try {
        target = realpathSync(file.absolute);
      } catch {
        fail(`consumer symlink target cannot be resolved: ${file.path}`);
      }
      if (declaredRoots.some((declaredRoot) => isInside(declaredRoot, target))) continue;
      const externalRuntimePath = /(?:^|\/)(?:\.venv|venv)\/bin\/python(?:\d+(?:\.\d+)?)?$/;
      if (!externalRuntimePath.test(file.path) || !lstatSync(target).isFile()) {
        fail(`consumer symlink target escapes declared scan roots: ${file.path}`);
      }
      externalRuntimeTargetsUnscanned += 1;
    }
  }
  return { filesScanned, symlinksScanned, externalRuntimeTargetsUnscanned, dependencyEntriesScanned, findings };
}

function redactSecretText(value, token) {
  let redacted = value;
  for (const [kind, needle] of secretNeedles(token)) {
    redacted = redacted.replaceAll(needle, `<redacted:${kind}>`);
  }
  for (const [kind, pattern] of SECRET_PATTERNS) {
    redacted = redacted.replace(new RegExp(pattern.source, pattern.flags), `<redacted:${kind}>`);
  }
  return redacted;
}

function writeSecretScan(bundle, scan, token) {
  const summary = `${scan.filesScanned} entries scanned, including ${scan.symlinksScanned} symlink metadata entries and ${scan.dependencyEntriesScanned} dependency entries; ${scan.externalRuntimeTargetsUnscanned} external venv runtime targets intentionally unscanned`;
  const dependencyNote = "DEPENDENCY_VENDOR_EMAILS: RECORD-attributed Python package files, narrow Node metadata, and venv activation scripts are not classified as caller PII";
  const text = scan.findings.length === 0
    ? `NO_MATCHES: ${summary}, for the configured token, derived forms, and credential patterns\n${dependencyNote}\n`
    : `FAIL: ${scan.findings.length} secret finding(s) across ${summary}\n${dependencyNote}\n${scan.findings
        .map((finding) => `${finding.root}/${redactSecretText(finding.path, token)}: ${finding.detector}`)
        .join("\n")}\n`;
  replaceText(resolve(bundle, "secret-scan.txt"), text);
}

function generationEnvironment() {
  const env = { NO_COLOR: "1", TZ: "UTC", LANG: "C", LC_ALL: "C" };
  for (const name of ["TMPDIR", "TMP", "TEMP", "SystemRoot", "WINDIR"]) {
    if (typeof process.env[name] === "string") env[name] = process.env[name];
  }
  return env;
}

function prepare(values) {
  assertNoUnknownOptions(
    values,
    new Set([
      "--kit-a", "--kit-b", "--consumer", "--out", "--run",
      "--generator-root", "--spec", "--config", "--lockfile",
    ]),
  );
  const runInputPath = normalizedAbsolute(option(values, "--run"), "run input");
  const input = validateRunInput(readJson(runInputPath, "run input"));
  const ownedNames = ["--generator-root", "--spec", "--config", "--lockfile"];
  const ownedCount = ownedNames.filter((name) => values.has(name)).length;
  if (ownedCount !== 0 && ownedCount !== ownedNames.length) {
    fail("producer-owned prepare requires --generator-root, --spec, --config, and --lockfile together");
  }
  const producerOwned = ownedCount === ownedNames.length;
  if (!producerOwned && input.oracle.kind !== "test-fixture") {
    fail("independent oracle preparation requires producer-owned generator execution");
  }

  const rawKitA = option(values, "--kit-a");
  const rawKitB = option(values, "--kit-b");
  const kitA = normalizedAbsolute(rawKitA, "kit A", existsSync(rawKitA));
  const kitB = normalizedAbsolute(rawKitB, "kit B", existsSync(rawKitB));
  const consumer = normalizedAbsolute(option(values, "--consumer"), "consumer");
  const rawOut = option(values, "--out");
  const out = normalizedAbsolute(rawOut, "output", existsSync(rawOut));
  assertDirectory(consumer, "consumer");
  assertSeparateRoots([["kit A", kitA], ["kit B", kitB], ["consumer", consumer], ["output", out]]);
  if (readdirSync(consumer).length !== 0) fail("consumer directory must be fresh and empty at prepare time");
  assertEmptyOutput(out);

  let generationEvidence;
  if (producerOwned) {
    assertEmptyOutput(kitA);
    assertEmptyOutput(kitB);
    const generatorRoot = normalizedAbsolute(option(values, "--generator-root"), "generator root");
    const spec = normalizedAbsolute(option(values, "--spec"), "spec");
    const config = normalizedAbsolute(option(values, "--config"), "config");
    const lockfile = normalizedAbsolute(option(values, "--lockfile"), "lockfile");
    assertDirectory(generatorRoot, "generator root");
    for (const [path, label] of [[spec, "spec"], [config, "config"], [lockfile, "lockfile"]]) assertFile(path, label);
    if (lockfile !== resolve(generatorRoot, "pnpm-lock.yaml")) {
      fail("lockfile must be the generator checkout pnpm-lock.yaml");
    }
    assertSeparateRoots([
      ["generator root", generatorRoot], ["kit A", kitA], ["kit B", kitB], ["consumer", consumer], ["output", out],
    ]);
    for (const [path, label] of [[spec, "spec"], [config, "config"], [lockfile, "lockfile"]]) {
      for (const [root, rootLabel] of [[kitA, "kit A"], [kitB, "kit B"], [consumer, "consumer"], [out, "output"]]) {
        if (isInside(root, path)) fail(`${label} must not be inside ${rootLabel}`);
      }
    }
    const commitBefore = assertCleanGeneratorCheckout(generatorRoot);
    if (commitBefore !== input.generator_commit) fail("run input generator_commit does not match the clean checkout HEAD");
    const sourceHashes = {
      spec_sha256: sha256File(spec),
      config_sha256: sha256File(config),
      lockfile_sha256: sha256File(lockfile),
    };
    for (const [field, actual] of Object.entries(sourceHashes)) {
      if (input[field] !== actual) fail(`run input ${field} does not match the selected file`);
    }
    const modules = assertContainedDependencyTree(generatorRoot);
    const tsc = resolve(modules, "typescript/bin/tsc");
    const cli = resolve(generatorRoot, "bin/lockstep.mjs");
    const installedLockfile = resolve(modules, ".pnpm/lock.yaml");
    if (!existsSync(tsc) || !existsSync(cli) || !existsSync(installedLockfile)) {
      fail("generator checkout must have a pnpm frozen install and bin/lockstep.mjs");
    }
    assertFile(tsc, "generator TypeScript compiler");
    assertFile(cli, "generator CLI");
    assertFile(installedLockfile, "installed pnpm lockfile");
    if (!isInside(modules, realpathSync(tsc)) || !isInside(modules, realpathSync(installedLockfile))) {
      fail("generator compiler or installed lockfile resolves outside node_modules");
    }
    const installedLockSha256 = sha256File(installedLockfile);
    if (installedLockSha256 !== sourceHashes.lockfile_sha256) {
      fail("installed dependencies do not match the generator checkout pnpm-lock.yaml");
    }
    const installedTreeSha256 = hashInstalledTree(modules);
    rmSync(resolve(generatorRoot, "dist"), { recursive: true, force: true });
    const env = generationEnvironment();
    const steps = [];
    const runStep = (stage, command, executable, args) => {
      const result = runProcess(executable, args, generatorRoot, env);
      steps.push({ stage, command, ...result });
      if (result.exit_code !== 0) {
        writeJson(resolve(out, "generation.json"), {
          schema_version: 1,
          mode: "producer_owned",
          generator_commit: commitBefore,
          ...sourceHashes,
          installed_lock_sha256: installedLockSha256,
          installed_tree_sha256: installedTreeSha256,
          installed_dependency_contents: "recorded_not_verified",
          checkout_clean_before: true,
          checkout_clean_after: null,
          inputs_unchanged_after_generation: null,
          steps,
        });
        fail(`${stage} failed with exit ${result.exit_code}`);
      }
    };
    runStep(
      "build_generator",
      "node node_modules/typescript/bin/tsc -p tsconfig.build.json",
      process.execPath,
      [tsc, "-p", "tsconfig.build.json"],
    );
    runStep(
      "generate_a",
      "node bin/lockstep.mjs generate <SPEC> --config <CONFIG> --out <KIT_A>",
      process.execPath,
      [cli, "generate", spec, "--config", config, "--out", kitA],
    );
    runStep(
      "generate_b",
      "node bin/lockstep.mjs generate <SPEC> --config <CONFIG> --out <KIT_B>",
      process.execPath,
      [cli, "generate", spec, "--config", config, "--out", kitB],
    );
    const commitAfter = assertCleanGeneratorCheckout(generatorRoot);
    const inputsUnchanged =
      commitAfter === commitBefore &&
      sha256File(spec) === sourceHashes.spec_sha256 &&
      sha256File(config) === sourceHashes.config_sha256 &&
      sha256File(lockfile) === sourceHashes.lockfile_sha256 &&
      hashInstalledTree(modules) === installedTreeSha256;
    if (!inputsUnchanged) fail("generator checkout, installed dependencies, or selected inputs changed during preparation");
    generationEvidence = {
      schema_version: 1,
      mode: "producer_owned",
      generator_commit: commitBefore,
      ...sourceHashes,
      installed_lock_sha256: installedLockSha256,
      installed_tree_sha256: installedTreeSha256,
      installed_dependency_contents: "recorded_not_verified",
      checkout_clean_before: true,
      checkout_clean_after: true,
      inputs_unchanged_after_generation: true,
      runtime: { node: process.version, platform: process.platform, arch: process.arch },
      steps,
    };
  } else {
    for (const [path, label] of [[kitA, "kit A"], [kitB, "kit B"]]) assertDirectory(path, label);
    generationEvidence = {
      schema_version: 1,
      mode: "fixture_input_trees",
      limitation: "caller-provided test-fixture trees; generator execution was not observed",
    };
  }

  const manifestA = hashManifest(kitA);
  const manifestB = hashManifest(kitB);
  const diff = manifestDiff(manifestA, manifestB);
  writeJson(resolve(out, "generation.json"), generationEvidence);
  writeJson(resolve(out, "hash-manifest-a.json"), manifestA);
  writeJson(resolve(out, "hash-manifest-b.json"), manifestB);
  writeJson(resolve(out, "kit-baseline.json"), manifestA);
  writeJson(resolve(out, "determinism.diff"), diff);
  writeJson(resolve(out, "run.json"), {
    schema_version: RUN_SCHEMA_VERSION,
    ...input,
    prepared_at_utc: new Date().toISOString(),
    deadline_ms: DEADLINE_MS,
    kit_path: kitA,
    consumer_path: consumer,
    fresh_consumer_at_prepare: true,
    determinism_evidence: producerOwned
      ? {
          mode: "producer_owned",
          comparison: "two_supervisor_generated_trees",
          generator_execution: "invoked_and_observed_by_prepare",
          input_provenance: "recomputed_by_prepare",
        }
      : {
          mode: "fixture_input_trees",
          comparison: "two_caller_provided_input_trees",
          limitation: "test-fixture mode compares caller-provided kit trees; it does not invoke the generator",
        },
    qualifies_for_real_gate: false,
  });
  writeFileSync(resolve(out, "events.jsonl"), "", { flag: "wx" });
  writeJson(resolve(out, "findings.json"), []);
  if (diff.length > 0) fail(`generation is not byte-identical: ${diff.length} file difference(s)`);
  process.stdout.write(producerOwned
    ? `prepared ${input.run_id}: ${manifestA.length} files, byte-identical producer-owned generations\n`
    : `prepared ${input.run_id}: ${manifestA.length} files, byte-identical test-fixture trees; generator execution not observed\n`);
}

function verify(values) {
  assertNoUnknownOptions(values, new Set(["--bundle", "--kit", "--consumer"]));
  const bundle = normalizedAbsolute(option(values, "--bundle"), "bundle");
  const kit = normalizedAbsolute(option(values, "--kit"), "kit");
  const consumer = normalizedAbsolute(option(values, "--consumer"), "consumer");
  for (const [path, label] of [[bundle, "bundle"], [kit, "kit"], [consumer, "consumer"]]) assertDirectory(path, label);
  assertSeparateRoots([["bundle", bundle], ["kit", kit], ["consumer", consumer]]);

  const token = process.env.PROBE_API_TOKEN;
  if (!token) fail("PROBE_API_TOKEN is required for fail-closed secret scanning");
  let scan = scanSecrets([["bundle", bundle], ["kit", kit], ["consumer", consumer]], token);
  writeSecretScan(bundle, scan, token);
  const runPath = resolve(bundle, "run.json");
  const run = validatePreparedRun(readJson(runPath, "run.json"));
  if (run.kit_path !== kit || run.consumer_path !== consumer) fail("verify paths do not match the prepared run");
  const generationEvidence = validateGenerationEvidence(resolve(bundle, "generation.json"), run);
  const baseline = readJson(resolve(bundle, "kit-baseline.json"), "kit-baseline.json");
  if (!Array.isArray(baseline)) fail("kit-baseline.json must be an array");
  const postManifest = hashManifest(kit);
  const mutationDiff = manifestDiff(baseline, postManifest);
  writeJson(resolve(bundle, "hash-manifest-post.json"), postManifest);
  writeJson(resolve(bundle, "kit-integrity.diff"), mutationDiff);

  const parsedEvents = parseEvents(resolve(bundle, "events.jsonl"), run);
  const { events, terminal, success, started_at_utc } = parsedEvents;
  const findings = validateFindings(resolve(bundle, "findings.json"), run);
  validateFindingLinks(events, findings);
  const rawResponse = readFileSync(0, "utf8");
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
  writeJson(resolve(bundle, "response.redacted.json"), responseArtifact);
  const commands = events.filter((event) => event.kind === "command");
  writeFileSync(resolve(bundle, "commands.redacted.txt"), `${commands.map((event) => event.command_redacted).join("\n")}\n`, { flag: "wx" });
  writeFileSync(resolve(bundle, "stdout.redacted.txt"), `${commands.map((event) => event.stdout_redacted ?? "").join("\n")}\n`, { flag: "wx" });
  writeFileSync(resolve(bundle, "stderr.redacted.txt"), `${commands.map((event) => event.stderr_redacted ?? "").join("\n")}\n`, { flag: "wx" });

  scan = scanSecrets([["bundle", bundle], ["kit", kit], ["consumer", consumer]], token);
  writeSecretScan(bundle, scan, token);
  const determinismDiff = readJson(resolve(bundle, "determinism.diff"), "determinism.diff");
  if (!Array.isArray(determinismDiff)) fail("determinism.diff must be an array");
  const observations = {
    reported_under_15_minutes: success ? success.elapsed_ms < DEADLINE_MS : false,
    reported_zero_human_hints: run.human_hints === 0,
    fresh_consumer_observed_by_prepare: readJson(runPath, "run.json").fresh_consumer_at_prepare === true,
    generated_tree_unchanged_after_probe: mutationDiff.length === 0,
    reported_auth_discovered: events.some(
      (event) => event.kind === "stage_result" && event.stage === "auth" && event.status === "succeeded",
    ),
    independent_oracle_configured: run.oracle.kind === "independent",
    reported_read_only: success?.method === "GET",
    reported_parsed_json: success?.parsed_json === true,
    input_trees_identical: determinismDiff.length === 0,
    producer_owned_generation: run.generation_mode === "producer_owned",
    generator_execution_observed_by_prepare: generationEvidence.mode === "producer_owned",
    configured_token_and_known_patterns_absent_from_scanned_content: scan.findings.length === 0,
  };
  const mechanicsValidated = mutationDiff.length === 0 && determinismDiff.length === 0 && scan.findings.length === 0;
  const blockers = [
    "event_stream_is_caller_authored_and_unattested",
    "elapsed_time_is_caller_reported_not_independently_measured",
    "http_exchange_is_not_observed_by_this_validator",
    "provenance_hashes_are_unattested_inputs",
    ...(run.generation_mode === "producer_owned"
      ? ["producer_owned_generation_evidence_is_unsigned", "installed_dependency_contents_are_recorded_not_verified"]
      : ["generator_execution_is_not_invoked_or_observed"]),
    "pii_and_arbitrary_secret_absence_is_not_proven",
  ];
  if (!success) blockers.push("no_reported_successful_call");
  if (!observations.reported_under_15_minutes) blockers.push("under_15_minutes_not_reported");
  if (!observations.independent_oracle_configured) blockers.push("independent_oracle_not_configured");
  if (!observations.generated_tree_unchanged_after_probe) blockers.push("generated_tree_changed_after_probe");
  if (!observations.input_trees_identical) blockers.push("input_trees_not_identical");
  if (!observations.configured_token_and_known_patterns_absent_from_scanned_content) blockers.push("configured_token_or_known_pattern_detected");
  if (scan.externalRuntimeTargetsUnscanned > 0) blockers.push("external_venv_runtime_target_content_unscanned");
  const probeOutcome = terminal.kind === "call_success"
    ? "reported_success"
    : terminal.kind === "timeout"
      ? "reported_timeout"
      : "reported_failure";
  const completedAtMs = Date.now();
  if (Date.parse(started_at_utc) > completedAtMs) fail("probe clock cannot start after verification completed");
  if (Date.parse(terminal.at_utc) > completedAtMs) fail("terminal event cannot occur after verification completed");
  const finalRun = {
    ...readJson(runPath, "run.json"),
    started_at_utc,
    completed_at_utc: new Date(completedAtMs).toISOString(),
    status: "EVIDENCE_VALIDATED_ONLY",
    probe_outcome: probeOutcome,
    first_success_elapsed_ms: success?.elapsed_ms ?? null,
    ok: false,
    qualifies_for_real_gate: false,
    mechanics_validated: mechanicsValidated,
    finding_count: findings.length,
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
      run.generation_mode === "producer_owned"
        ? "run.json reports that prepare recomputed input provenance and invoked two generations; this validator cannot re-attest that from the bundle, and the evidence is not signed by a trusted runner"
        : "events, elapsed times, oracle exchange fields, and provenance hashes are caller-reported",
      "this validator checks bundle mechanics and schema only; it does not attest agent identity or network traffic",
      run.generation_mode === "producer_owned"
        ? "prepare reports that it invoked the generator; actor, clock, egress, and HTTP exchange remain unattested"
        : "test-fixture mode compares caller-provided kit trees; generator execution is not invoked or observed",
      ...(run.generation_mode === "producer_owned"
        ? ["prepare hashed the installed dependency tree it executed; those contents are recorded, not verified against lockfile registry integrity"]
        : []),
      "free text is caller-redacted; this scan cannot prove the absence of all PII or arbitrary credential formats",
      "declared dependency trees and symlink metadata are scanned for the configured token and credential patterns; external venv runtime target content is not read",
      "email detection exempts Python RECORD-attributed installed-package files, narrow Node package metadata, and standard venv activation scripts",
    ],
  };
  replaceJson(runPath, finalRun);
  if (!mechanicsValidated) {
    const failed = [];
    if (mutationDiff.length > 0) failed.push("generated tree changed");
    if (determinismDiff.length > 0) failed.push("input trees differ");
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
  process.stderr.write(`cold-start probe failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
