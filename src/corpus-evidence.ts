import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { DEFAULT_PYTHON_FLOOR, spawnSyncPython } from "./python-floor.js";
import { canonicalJson, sha256Bytes, sha256Canonical, type CorpusGate } from "./corpus-registry.js";
import type { CorpusCompileReport } from "./corpus-compile.js";
import type { CorpusCheckReport } from "./corpus-check.js";
import type { CorpusShard } from "./corpus-shard.js";

export type CorpusScopeMode = "full" | "partial" | "shard";

export interface CorpusRunnerEvidence {
  gitCommit: string;
  clean: boolean;
  pnpmLockSha256: string;
  nodeVersion: string;
  typescriptVersion: string;
  build:
    | {
        entrypoint: string;
        entrypointSha256: string;
        files: number;
        currentSha256: string;
        freshSha256: string;
        fresh: boolean;
      }
    | { unavailable: true };
  pythonRuntime:
    | { floor: string; version: string; dependencies: Record<string, string> }
    | { floor: string; unavailable: true };
  platform: NodeJS.Platform;
  arch: string;
  authority: "ci-clean-install" | "local-self-attested";
}

interface BuildTreeEvidence {
  files: number;
  sha256: string;
}

function buildTree(root: string): BuildTreeEvidence {
  const files: string[] = [];
  const visit = (directory: string): void => {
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
  const rows = files.map((path) => {
    const bytes = readFileSync(path);
    return { path: relative(root, path).split(sep).join("/"), bytes: bytes.byteLength, sha256: sha256Bytes(bytes) };
  });
  return { files: rows.length, sha256: sha256Canonical(rows) };
}

export function compareCorpusBuildTrees(
  repositoryRoot: string,
  currentDist: string,
  freshDist: string,
  entrypoint: string,
): Exclude<CorpusRunnerEvidence["build"], { unavailable: true }> {
  const root = resolve(repositoryRoot);
  const current = resolve(currentDist);
  const fresh = resolve(freshDist);
  const executable = resolve(entrypoint);
  const executableRel = relative(root, executable);
  if (executableRel === ".." || executableRel.startsWith(`..${sep}`) || isAbsolute(executableRel)) {
    throw new Error("corpus executable is outside the repository");
  }
  const distRel = relative(current, executable);
  if (distRel === ".." || distRel.startsWith(`..${sep}`) || isAbsolute(distRel)) {
    throw new Error("corpus executable is outside the current build tree");
  }
  const stat = lstatSync(executable);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("corpus executable must be a regular build file");
  const currentTree = buildTree(current);
  const freshTree = buildTree(fresh);
  return {
    entrypoint: executableRel.split(sep).join("/"),
    entrypointSha256: sha256Bytes(readFileSync(executable)),
    files: currentTree.files,
    currentSha256: currentTree.sha256,
    freshSha256: freshTree.sha256,
    fresh: currentTree.files === freshTree.files && currentTree.sha256 === freshTree.sha256,
  };
}

function corpusBuildEvidence(root: string): CorpusRunnerEvidence["build"] {
  const freshRoot = mkdtempSync(join(tmpdir(), "lockstep-corpus-build-"));
  const freshDist = join(freshRoot, "dist");
  try {
    const tsc = resolve(root, "node_modules/typescript/bin/tsc");
    execFileSync(process.execPath, [tsc, "-p", resolve(root, "tsconfig.build.json"), "--outDir", freshDist], {
      cwd: root,
      stdio: "ignore",
    });
    return compareCorpusBuildTrees(root, resolve(root, "dist"), freshDist, resolve(process.argv[1] ?? "unavailable"));
  } catch {
    return { unavailable: true };
  } finally {
    rmSync(freshRoot, { recursive: true, force: true });
  }
}

function pythonRuntimeEvidence(): CorpusRunnerEvidence["pythonRuntime"] {
  const script = [
    "import importlib.metadata, json, platform",
    "deps = sorted((dist.metadata['Name'], dist.version) for dist in importlib.metadata.distributions() if dist.metadata['Name'])",
    "print(json.dumps({'version': platform.python_version(), 'dependencies': dict(deps)}, sort_keys=True))",
  ].join("\n");
  const probe = spawnSyncPython(["-c", script], { encoding: "utf8", timeout: 60_000 });
  if (probe.status !== 0 || typeof probe.stdout !== "string") {
    return { floor: DEFAULT_PYTHON_FLOOR, unavailable: true };
  }
  try {
    const parsed = JSON.parse(probe.stdout.trim()) as { version?: unknown; dependencies?: unknown };
    if (typeof parsed.version !== "string" || !parsed.dependencies || typeof parsed.dependencies !== "object") {
      return { floor: DEFAULT_PYTHON_FLOOR, unavailable: true };
    }
    const dependencies = parsed.dependencies as Record<string, unknown>;
    if (Object.values(dependencies).some((value) => typeof value !== "string")) {
      return { floor: DEFAULT_PYTHON_FLOOR, unavailable: true };
    }
    return {
      floor: DEFAULT_PYTHON_FLOOR,
      version: parsed.version,
      dependencies: dependencies as Record<string, string>,
    };
  } catch {
    return { floor: DEFAULT_PYTHON_FLOOR, unavailable: true };
  }
}

export interface CorpusRunEvidence {
  format: 1;
  kind: "lockstep.corpus.compile" | "lockstep.corpus.check";
  runId: string;
  dataset: {
    id: string;
    registrySha256: string;
    inputSetSha256: string;
    lockSha256: string;
    policyLockSha256: string;
    policySha256: string;
    membersSha256: string;
  };
  scope: {
    mode: CorpusScopeMode;
    selector?: string;
    shard?: CorpusShard;
    aggregate?: { algorithm: CorpusShard["algorithm"]; total: number; sourceRunIds: string[] };
    selectedIds: string[];
    expectedEntries: number;
  };
  runner: CorpusRunnerEvidence;
  integrity: { verdict: "pass" | "fail"; reasons: string[] };
  quality: { verdict: "pass" | "fail"; reasons: string[] };
  promotion: { verdict: "pass" | "fail" | "not-applicable"; reasons: string[] };
  results: unknown[];
}

export function corpusEvidenceExitCode(evidence: CorpusRunEvidence): 0 | 1 {
  if (evidence.integrity.verdict !== "pass" || evidence.quality.verdict !== "pass") return 1;
  if (evidence.scope.mode === "full" && evidence.promotion.verdict !== "pass") return 1;
  return 0;
}

function git(root: string, args: string[]): string {
  try {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unavailable";
  }
}

export function corpusRunnerEvidence(root = process.cwd()): CorpusRunnerEvidence {
  const resolved = resolve(root);
  const lockPath = resolve(resolved, "pnpm-lock.yaml");
  return {
    gitCommit: git(resolved, ["rev-parse", "HEAD"]),
    clean: git(resolved, ["status", "--porcelain", "--untracked-files=all"]) === "",
    pnpmLockSha256: existsSync(lockPath) ? sha256Bytes(readFileSync(lockPath)) : "missing",
    nodeVersion: process.version,
    typescriptVersion: ts.version,
    build: corpusBuildEvidence(resolved),
    pythonRuntime: pythonRuntimeEvidence(),
    platform: process.platform,
    arch: process.arch,
    authority: process.env.GITHUB_ACTIONS === "true" ? "ci-clean-install" : "local-self-attested",
  };
}

export function finalCorpusEvidence(body: Omit<CorpusRunEvidence, "runId">): CorpusRunEvidence {
  return { ...body, runId: sha256Bytes(canonicalJson(body)) };
}

export function corpusPromotion(
  mode: CorpusScopeMode,
  runner: CorpusRunnerEvidence,
  integrity: CorpusRunEvidence["integrity"],
  quality: CorpusRunEvidence["quality"],
): CorpusRunEvidence["promotion"] {
  if (mode !== "full") return {
    verdict: "not-applicable",
    reasons: [mode === "partial" ? "partial corpus selection cannot promote" : "sharded corpus run cannot promote without exact aggregation"],
  };
  const reasons = [
    ...(runner.authority === "ci-clean-install" ? [] : ["runner authority is local-self-attested"]),
    ...(runner.clean ? [] : ["runner worktree is dirty"]),
    ...("unavailable" in runner.build ? ["fresh executable build attribution is unavailable"] : []),
    ...("fresh" in runner.build && !runner.build.fresh ? ["executed build differs from a fresh source build"] : []),
    ...("unavailable" in runner.pythonRuntime ? ["Python runtime attribution is unavailable"] : []),
    ...(integrity.verdict === "pass" ? [] : ["measurement integrity failed"]),
    ...(quality.verdict === "pass" ? [] : ["required corpus quality failed"]),
  ];
  return { verdict: reasons.length ? "fail" : "pass", reasons };
}

function datasetOf(report: CorpusCompileReport | CorpusCheckReport): CorpusRunEvidence["dataset"] {
  return {
    id: report.dataset.dataset,
    registrySha256: report.dataset.datasetSha256,
    inputSetSha256: report.lock.inputSetSha256,
    lockSha256: report.lock.sha256,
    policyLockSha256: report.scope.policyLockSha256,
    policySha256: report.scope.policySha256,
    membersSha256: report.scope.membersSha256,
  };
}

function gateFailure(gate: CorpusGate, ok: boolean): boolean {
  return gate === "required" && !ok;
}

export function corpusCompileEvidence(
  report: CorpusCompileReport,
  runner = corpusRunnerEvidence(),
): CorpusRunEvidence {
  const integrityReasons = [
    ...(report.scope.policySha256 === report.scope.approvedPolicySha256 ? [] : ["compile policy differs from the approved policy lock"]),
    ...report.missing.map((id) => `missing input: ${id}`),
    ...report.changed.map((row) => `content lock mismatch: ${row.id}`),
    ...report.results.filter((row) => row.gate === "required" && row.tscErrors === -1).map((row) => `typecheck unavailable: ${row.id}`),
    ...report.results.filter((row) => row.status === "ok" && !row.inventory).map((row) => `feature inventory unavailable: ${row.id}`),
  ];
  if (report.results.length + report.missing.length + report.changed.length !== report.selected) {
    integrityReasons.push("result accounting does not equal the selected corpus denominator");
  }
  const qualityReasons = report.results
    .filter((row) => gateFailure(row.gate, row.status === "ok" && row.tscErrors === 0 && row.omitted.length === 0))
    .map((row) => `${row.id}: ${row.status === "ok"
      ? row.omitted.length
        ? `${row.omitted.length} omitted operations`
        : `${row.tscErrors} TypeScript errors`
      : row.status}`);
  integrityReasons.sort();
  qualityReasons.sort();
  const integrity: CorpusRunEvidence["integrity"] = { verdict: integrityReasons.length ? "fail" : "pass", reasons: integrityReasons };
  const quality: CorpusRunEvidence["quality"] = { verdict: qualityReasons.length ? "fail" : "pass", reasons: qualityReasons };
  const body: Omit<CorpusRunEvidence, "runId"> = {
    format: 1,
    kind: "lockstep.corpus.compile",
    dataset: datasetOf(report),
    scope: {
      mode: report.scope.mode,
      shard: report.scope.shard,
      selectedIds: report.scope.selectedIds,
      expectedEntries: report.selected,
    },
    runner,
    integrity,
    quality,
    promotion: corpusPromotion(report.scope.mode, runner, integrity, quality),
    results: [...report.results].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map((row) => ({
      id: row.id,
      gate: row.gate,
      inputSha256: row.inputSha256,
      status: row.status,
      modeledOperations: row.modeledOperations,
      omitted: row.omitted,
      tscErrors: row.tscErrors,
      errorCodes: [...row.errorCodes].sort(),
      inventoryVersion: row.inventoryVersion,
      inventory: row.inventory,
      inventoryError: row.inventoryError,
    })),
  };
  return finalCorpusEvidence(body);
}

export function corpusCheckEvidence(
  report: CorpusCheckReport,
  runner = corpusRunnerEvidence(),
): CorpusRunEvidence {
  const integrityReasons = [
    ...(report.scope.policySha256 === report.scope.approvedPolicySha256 ? [] : ["local conformance policy differs from the approved policy lock"]),
    ...(report.scope.mode === "partial" && report.selected === 0 ? ["selector matched no corpus entries"] : []),
    ...report.missing.map((id) => `missing input: ${id}`),
    ...report.changed.map((row) => `content lock mismatch: ${row.id}`),
    // A quarantined row is separately approved as unmeasurable, so its missing
    // verdict is the expected outcome rather than an integrity breach. Bytes that
    // move under a quarantined child still surface through report.changed.
    ...report.results
      .filter((row) => row.gate === "required" && (row.claims.length !== 4 || (row.error !== undefined && !/ omitted operations$/.test(row.error))))
      .map((row) => `incomplete child verdict: ${row.id}`),
  ];
  if (report.results.length + report.missing.length + report.changed.length !== report.selected) {
    integrityReasons.push("result accounting does not equal the selected corpus denominator");
  }
  const qualityReasons = report.results
    .filter((row) => gateFailure(row.gate, row.ok))
    .map((row) => `${row.id}: ${row.claims.find((claim) => !claim.ok)?.id ?? "no-verdict"}`);
  integrityReasons.sort();
  qualityReasons.sort();
  const integrity: CorpusRunEvidence["integrity"] = { verdict: integrityReasons.length ? "fail" : "pass", reasons: integrityReasons };
  const quality: CorpusRunEvidence["quality"] = { verdict: qualityReasons.length ? "fail" : "pass", reasons: qualityReasons };
  const body: Omit<CorpusRunEvidence, "runId"> = {
    format: 1,
    kind: "lockstep.corpus.check",
    dataset: datasetOf(report),
    scope: {
      mode: report.scope.mode,
      selector: report.scope.selector,
      shard: report.scope.shard,
      selectedIds: report.scope.selectedIds,
      expectedEntries: report.selected,
    },
    runner,
    integrity,
    quality,
    promotion: corpusPromotion(report.scope.mode, runner, integrity, quality),
    results: [...report.results].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map((row) => ({
      id: row.id,
      gate: row.gate,
      inputSha256: row.inputSha256,
      ok: row.ok,
      claims: row.claims.map((claim) => ({
        id: claim.id,
        title: claim.title,
        ok: claim.ok,
        detail: claim.detail,
      })),
      observation: row.claims.length === 4 ? "complete" : "incomplete",
      error: row.error,
    })),
  };
  return finalCorpusEvidence(body);
}
