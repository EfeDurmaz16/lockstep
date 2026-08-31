#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const launcherPath = fileURLToPath(import.meta.url);
const allowed = new Map([
  ["corpus-compile", "lockstep.corpus.compile"],
  ["corpus-check", "lockstep.corpus.check"],
  ["corpus-aggregate", null],
]);

function fail(message) {
  process.stderr.write(`corpus launcher: ${message}\n`);
  process.exit(1);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("cannot canonicalize build evidence");
  return encoded;
}

function buildRows(root) {
  const files = [];
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error(`build tree contains a symlink: ${relative(root, path)}`);
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) files.push(path);
      else throw new Error(`build tree contains a special file: ${relative(root, path)}`);
    }
  };
  visit(root);
  return files.map((path) => {
    const bytes = readFileSync(path);
    return {
      path: relative(root, path).split(sep).join("/"),
      bytes: bytes.byteLength,
      sha256: sha256(bytes),
    };
  });
}

function treeDigest(root) {
  const rows = buildRows(root);
  return { files: rows.length, sha256: sha256(canonicalJson(rows)) };
}

function verifyFreshBuild() {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "lockstep-corpus-launcher-"));
  const freshDist = join(temporaryRoot, "dist");
  try {
    const tsc = join(repositoryRoot, "node_modules", "typescript", "bin", "tsc");
    const built = spawnSync(
      process.execPath,
      [tsc, "-p", join(repositoryRoot, "tsconfig.build.json"), "--outDir", freshDist],
      { cwd: repositoryRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    if (built.error) throw built.error;
    if (built.status !== 0) {
      throw new Error(`fresh TypeScript build failed\n${built.stderr || built.stdout}`.trim());
    }
    const current = treeDigest(join(repositoryRoot, "dist"));
    const fresh = treeDigest(freshDist);
    if (current.files !== fresh.files || current.sha256 !== fresh.sha256) {
      throw new Error(
        `refusing stale executable build: current ${current.files}/${current.sha256}, fresh ${fresh.files}/${fresh.sha256}`,
      );
    }
    return current;
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: repositoryRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
  return result.stdout.trim();
}

function pythonRuntime() {
  const script = [
    "import importlib.metadata, json, platform",
    "deps = sorted((dist.metadata['Name'], dist.version) for dist in importlib.metadata.distributions() if dist.metadata['Name'])",
    "print(json.dumps({'version': platform.python_version(), 'dependencies': dict(deps)}, sort_keys=True))",
  ].join("\n");
  const result = spawnSync("uv", [
    "run", "--python", "3.9", "--with", "typing-extensions", "--with", "httpx", "--with", "pydantic>=2.11,<2.14",
    "python", "-c", script,
  ], { cwd: repositoryRoot, encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) return { floor: "3.9", unavailable: true };
  try {
    const parsed = JSON.parse(result.stdout.trim());
    if (typeof parsed.version !== "string" || !object(parsed.dependencies)) return { floor: "3.9", unavailable: true };
    if (Object.values(parsed.dependencies).some((value) => typeof value !== "string")) return { floor: "3.9", unavailable: true };
    return { floor: "3.9", version: parsed.version, dependencies: parsed.dependencies };
  } catch {
    return { floor: "3.9", unavailable: true };
  }
}

function externalRunner(build) {
  const entrypoint = join(repositoryRoot, "dist", "src", "cli.js");
  const gitCommit = run("git", ["-C", repositoryRoot, "rev-parse", "HEAD"]);
  const clean = run("git", ["-C", repositoryRoot, "status", "--porcelain", "--untracked-files=all"]) === "";
  const typescript = JSON.parse(readFileSync(join(repositoryRoot, "node_modules", "typescript", "package.json"), "utf8"));
  return {
    gitCommit,
    clean,
    pnpmLockSha256: sha256(readFileSync(join(repositoryRoot, "pnpm-lock.yaml"))),
    nodeVersion: process.version,
    typescriptVersion: typescript.version,
    build,
    entrypoint: "dist/src/cli.js",
    entrypointSha256: sha256(readFileSync(entrypoint)),
    pythonRuntime: pythonRuntime(),
    platform: process.platform,
    arch: process.arch,
    authority: process.env.GITHUB_ACTIONS === "true" ? "ci-clean-install" : "local-self-attested",
    launcherSha256: sha256(readFileSync(launcherPath)),
  };
}

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function verdict(value, allowedVerdicts, label) {
  if (!object(value) || !allowedVerdicts.has(value.verdict) || !Array.isArray(value.reasons) || value.reasons.some((row) => typeof row !== "string")) {
    throw new Error(`${label} verdict schema is invalid`);
  }
}

function expectedPromotion(evidence, actual) {
  if (evidence.scope.mode !== "full") return {
    verdict: "not-applicable",
    reasons: [evidence.scope.mode === "partial"
      ? "partial corpus selection cannot promote"
      : "sharded corpus run cannot promote without exact aggregation"],
  };
  const reasons = [
    ...(actual.authority === "ci-clean-install" ? [] : ["runner authority is local-self-attested"]),
    ...(actual.clean ? [] : ["runner worktree is dirty"]),
    ...("unavailable" in actual.pythonRuntime ? ["Python runtime attribution is unavailable"] : []),
    ...(evidence.integrity.verdict === "pass" ? [] : ["measurement integrity failed"]),
    ...(evidence.quality.verdict === "pass" ? [] : ["required corpus quality failed"]),
  ];
  return { verdict: reasons.length ? "fail" : "pass", reasons };
}

export function validateEvidence(stdout, expectedKind, expectedScope, exitCode, actual) {
  let evidence;
  try {
    evidence = JSON.parse(stdout);
  } catch {
    throw new Error("JSON mode returned malformed or multiple evidence documents");
  }
  if (!object(evidence) || evidence.format !== 1 || evidence.kind !== expectedKind) {
    throw new Error("evidence schema or kind is not supported by this launcher");
  }
  const compilerBody = { ...evidence };
  delete compilerBody.runId;
  if (!/^[0-9a-f]{64}$/.test(evidence.runId ?? "") || sha256(canonicalJson(compilerBody)) !== evidence.runId) {
    throw new Error("evidence runId is invalid");
  }
  if (!object(evidence.runner) || !object(evidence.runner.build)) {
    throw new Error("evidence does not bind the executed build");
  }
  const bound = evidence.runner.build;
  if (
    bound.fresh !== true ||
    bound.files !== actual.build.files ||
    bound.currentSha256 !== actual.build.sha256 ||
    bound.freshSha256 !== actual.build.sha256 ||
    bound.entrypoint !== actual.entrypoint ||
    bound.entrypointSha256 !== actual.entrypointSha256
  ) {
    throw new Error("evidence build binding disagrees with the external launcher preflight");
  }
  const runnerFields = ["gitCommit", "clean", "pnpmLockSha256", "nodeVersion", "typescriptVersion", "platform", "arch", "authority"];
  if (runnerFields.some((field) => evidence.runner[field] !== actual[field])) {
    throw new Error("evidence runner binding disagrees with the external launcher");
  }
  if (canonicalJson(evidence.runner.pythonRuntime) !== canonicalJson(actual.pythonRuntime)) {
    throw new Error("evidence Python attribution disagrees with the external launcher");
  }
  if (!object(expectedScope) || !new Set(["full", "partial", "shard"]).has(expectedScope.mode)) throw new Error("launcher expected scope is invalid");
  if (!object(evidence.scope) || !new Set(["full", "partial", "shard"]).has(evidence.scope.mode)) throw new Error("evidence scope mode is invalid");
  if (evidence.scope.mode !== expectedScope.mode) throw new Error(`evidence scope ${evidence.scope.mode} disagrees with ${expectedScope.mode} invocation`);
  if (canonicalJson(evidence.scope.shard ?? null) !== canonicalJson(expectedScope.shard ?? null)) throw new Error("evidence shard disagrees with the launcher invocation");
  if (evidence.scope.selector !== expectedScope.selector) throw new Error("evidence selector disagrees with the launcher invocation");
  if (Boolean(evidence.scope.aggregate) !== Boolean(expectedScope.aggregateRequired)) throw new Error("evidence aggregation scope disagrees with the launcher invocation");
  if (expectedKind === "lockstep.corpus.compile" && evidence.scope.mode === "partial") throw new Error("compile evidence cannot use substring selection");
  if (!Array.isArray(evidence.results) || !object(evidence.dataset)) throw new Error("evidence result schema is incomplete");
  verdict(evidence.integrity, new Set(["pass", "fail"]), "integrity");
  verdict(evidence.quality, new Set(["pass", "fail"]), "quality");
  verdict(evidence.promotion, new Set(["pass", "fail", "not-applicable"]), "promotion");
  if (canonicalJson(evidence.promotion) !== canonicalJson(expectedPromotion(evidence, actual))) {
    throw new Error("evidence promotion disagrees with independently measured prerequisites");
  }
  const shouldPass =
    evidence.integrity.verdict === "pass" &&
    evidence.quality.verdict === "pass" &&
    (evidence.scope.mode !== "full" || evidence.promotion.verdict === "pass");
  if ((exitCode === 0) !== shouldPass) throw new Error("evidence verdict disagrees with the child exit code");
  return evidence;
}

export function attestEvidence(evidence, actual) {
  const body = {
    ...evidence,
    format: 2,
    compilerRunId: evidence.runId,
    runner: {
      ...evidence.runner,
      launcher: {
        format: 1,
        path: "scripts/corpus-run.mjs",
        launcherSha256: actual.launcherSha256,
        gitCommit: actual.gitCommit,
        clean: actual.clean,
        authority: actual.authority,
        files: actual.build.files,
        buildSha256: actual.build.sha256,
      },
    },
  };
  delete body.runId;
  return { ...body, runId: sha256(canonicalJson(body)) };
}

function main() {
  const command = process.argv[2];
  const commandArgs = process.argv.slice(3);
  if (!allowed.has(command)) fail("expected corpus-compile or corpus-check");

  let build;
  try {
    build = verifyFreshBuild();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }

  const child = spawnSync(process.execPath, [join(repositoryRoot, "dist", "src", "cli.js"), command, ...commandArgs], {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (child.error) fail(child.error.message);
  if (child.stderr) process.stderr.write(child.stderr);

  if (commandArgs.includes("--json")) {
    try {
      const actual = externalRunner(build);
      const flagValue = (name) => {
        const index = commandArgs.indexOf(name);
        return index === -1 ? undefined : commandArgs[index + 1];
      };
      const shardRaw = flagValue("--shard");
      let shard;
      if (shardRaw !== undefined) {
        const match = /^(\d+)\/(\d+)$/.exec(shardRaw);
        const ordinal = Number(match?.[1]);
        const total = Number(match?.[2]);
        if (!match || !Number.isSafeInteger(ordinal) || !Number.isSafeInteger(total) || total < 1 || ordinal < 1 || ordinal > total) {
          throw new Error("launcher rejected invalid --shard syntax");
        }
        shard = { algorithm: "sha256-id-v1", index: ordinal - 1, total };
      }
      const selector = command === "corpus-check" ? flagValue("--only") : undefined;
      const expectedScope = shard
        ? { mode: "shard", shard }
        : selector !== undefined
          ? { mode: "partial", selector }
          : { mode: "full", ...(command === "corpus-aggregate" ? { aggregateRequired: true } : {}) };
      const aggregateKind = flagValue("--kind");
      const expectedKind = command === "corpus-aggregate"
        ? aggregateKind === "compile" || aggregateKind === "check"
          ? `lockstep.corpus.${aggregateKind}`
          : undefined
        : allowed.get(command);
      if (!expectedKind) throw new Error("launcher expected corpus-aggregate --kind compile or check");
      const evidence = validateEvidence(child.stdout, expectedKind, expectedScope, child.status, actual);
      child.stdout = `${JSON.stringify(attestEvidence(evidence, actual), null, 2)}\n`;
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  if (child.stdout) process.stdout.write(child.stdout);
  process.exit(child.status ?? 1);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(launcherPath)) main();
