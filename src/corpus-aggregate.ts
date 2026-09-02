import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  corpusPromotion,
  corpusRunnerEvidence,
  finalCorpusEvidence,
  type CorpusRunEvidence,
  type CorpusRunnerEvidence,
} from "./corpus-evidence.js";
import { loadCorpusLock } from "./corpus-lock.js";
import { loadCorpusPolicyLock } from "./corpus-policy.js";
import {
  canonicalJson,
  corpusMembersSha256,
  corpusPolicySha256,
  loadCorpusRegistry,
  sha256Bytes,
  type CorpusGate,
  type CorpusStage,
} from "./corpus-registry.js";
import { CORPUS_SHARD_ALGORITHM, corpusShardIndex } from "./corpus-shard.js";
import { readRegularFileWithin } from "./safe-write.js";

export type CorpusAggregateKind = "compile" | "check";

interface AttestedEvidence extends Record<string, unknown> {
  format: 2;
  kind: CorpusRunEvidence["kind"];
  compilerRunId: string;
  runId: string;
  dataset: CorpusRunEvidence["dataset"];
  scope: CorpusRunEvidence["scope"];
  runner: CorpusRunnerEvidence & { launcher: Record<string, unknown> };
  integrity: CorpusRunEvidence["integrity"];
  quality: CorpusRunEvidence["quality"];
  promotion: CorpusRunEvidence["promotion"];
  results: unknown[];
}

export interface CorpusAggregateOptions {
  inputDir: string;
  kind: CorpusAggregateKind;
  root?: string;
  lockPath?: string;
  policyPath?: string;
  runner?: CorpusRunnerEvidence;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function digest(value: unknown, label: string): string {
  const result = string(value, label);
  if (!/^[0-9a-f]{64}$/.test(result)) throw new Error(`${label} must be a lowercase SHA-256 digest`);
  return result;
}

function integer(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${label} must be an integer at least ${minimum}`);
  }
  return value;
}

function rejectUnknown(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const known = new Set(allowed);
  const extra = Object.keys(value).find((key) => !known.has(key));
  if (extra) throw new Error(`${label} has unknown field ${extra}`);
}

function same(left: unknown, right: unknown, label: string): void {
  if (canonicalJson(left) !== canonicalJson(right)) throw new Error(`${label} disagrees across shard evidence`);
}

function compilerEvidenceOf(value: AttestedEvidence): Record<string, unknown> {
  const runner = { ...value.runner } as Record<string, unknown>;
  delete runner.launcher;
  const compiler = { ...value, format: 1, runner } as Record<string, unknown>;
  delete compiler.runId;
  delete compiler.compilerRunId;
  return compiler;
}

function validateVerdict(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  rejectUnknown(value, ["verdict", "reasons"], label);
  if (typeof value.verdict !== "string" || !allowed.includes(value.verdict)) throw new Error(`${label}.verdict is invalid`);
  if (!Array.isArray(value.reasons) || value.reasons.some((reason) => typeof reason !== "string")) {
    throw new Error(`${label}.reasons must be a string array`);
  }
}

function parseAttestedEvidence(value: unknown, label: string): AttestedEvidence {
  const row = record(value, label);
  rejectUnknown(
    row,
    ["format", "kind", "compilerRunId", "runId", "dataset", "scope", "runner", "integrity", "quality", "promotion", "results"],
    label,
  );
  if (row.format !== 2) throw new Error(`${label}.format must be 2`);
  if (row.kind !== "lockstep.corpus.compile" && row.kind !== "lockstep.corpus.check") {
    throw new Error(`${label}.kind is unsupported`);
  }
  const parsed = row as unknown as AttestedEvidence;
  parsed.compilerRunId = digest(row.compilerRunId, `${label}.compilerRunId`);
  parsed.runId = digest(row.runId, `${label}.runId`);
  if (sha256Bytes(canonicalJson({ ...row, runId: undefined })) !== parsed.runId) {
    throw new Error(`${label}.runId does not match its attested evidence`);
  }
  parsed.runner = record(row.runner, `${label}.runner`) as unknown as AttestedEvidence["runner"];
  rejectUnknown(
    parsed.runner as unknown as Record<string, unknown>,
    ["gitCommit", "clean", "pnpmLockSha256", "nodeVersion", "typescriptVersion", "build", "pythonRuntime", "platform", "arch", "authority", "launcher"],
    `${label}.runner`,
  );
  parsed.runner.launcher = record(parsed.runner.launcher, `${label}.runner.launcher`);
  if (sha256Bytes(canonicalJson(compilerEvidenceOf(parsed))) !== parsed.compilerRunId) {
    throw new Error(`${label}.compilerRunId does not match its compiler evidence`);
  }
  parsed.dataset = record(row.dataset, `${label}.dataset`) as AttestedEvidence["dataset"];
  rejectUnknown(
    parsed.dataset,
    ["id", "registrySha256", "inputSetSha256", "lockSha256", "policyLockSha256", "policySha256", "membersSha256"],
    `${label}.dataset`,
  );
  parsed.scope = record(row.scope, `${label}.scope`) as AttestedEvidence["scope"];
  rejectUnknown(parsed.scope, ["mode", "shard", "selectedIds", "expectedEntries"], `${label}.scope`);
  if (parsed.scope.mode !== "shard") throw new Error(`${label} must contain shard evidence`);
  parsed.integrity = record(row.integrity, `${label}.integrity`) as AttestedEvidence["integrity"];
  parsed.quality = record(row.quality, `${label}.quality`) as AttestedEvidence["quality"];
  parsed.promotion = record(row.promotion, `${label}.promotion`) as AttestedEvidence["promotion"];
  validateVerdict(parsed.integrity, ["pass", "fail"], `${label}.integrity`);
  validateVerdict(parsed.quality, ["pass", "fail"], `${label}.quality`);
  validateVerdict(parsed.promotion, ["not-applicable"], `${label}.promotion`);
  if (!Array.isArray(row.results)) throw new Error(`${label}.results must be an array`);
  parsed.results = row.results;
  return parsed;
}

/** Read only regular JSON evidence files from a caller-owned shard directory. */
export function loadShardEvidence(inputDir: string): unknown[] {
  const root = resolve(inputDir);
  const names = readdirSync(root).filter((name) => name.endsWith(".json")).sort();
  if (!names.length) throw new Error("corpus aggregate input directory has no JSON shard evidence");
  return names.map((name) => JSON.parse(readRegularFileWithin(root, name, `corpus shard evidence ${name}`).toString("utf8")) as unknown);
}

function sourceRunner(value: AttestedEvidence): CorpusRunnerEvidence {
  const runner = { ...value.runner } as Record<string, unknown>;
  delete runner.launcher;
  return runner as unknown as CorpusRunnerEvidence;
}

function validateLauncher(
  value: Record<string, unknown>,
  runner: CorpusRunnerEvidence,
  expectedSha256: string,
  label: string,
): void {
  rejectUnknown(
    value,
    ["format", "path", "launcherSha256", "gitCommit", "clean", "authority", "files", "buildSha256"],
    label,
  );
  if (value.format !== 1 || value.path !== "scripts/corpus-run.mjs") throw new Error(`${label} has an unsupported launcher identity`);
  if (digest(value.launcherSha256, `${label}.launcherSha256`) !== expectedSha256) {
    throw new Error(`${label}.launcherSha256 does not match the current launcher bytes`);
  }
  if (value.gitCommit !== runner.gitCommit || value.clean !== runner.clean) throw new Error(`${label} disagrees with its compiler runner`);
  if (value.authority !== runner.authority) throw new Error(`${label}.authority disagrees with its compiler runner`);
  if (value.authority !== "ci-clean-install" && value.authority !== "local-self-attested") {
    throw new Error(`${label}.authority is unsupported`);
  }
  if ("unavailable" in runner.build) throw new Error(`${label} cannot bind an unavailable compiler build`);
  if (value.files !== runner.build.files || value.buildSha256 !== runner.build.currentSha256) {
    throw new Error(`${label} build binding disagrees with its compiler runner`);
  }
}

function stageOf(kind: CorpusAggregateKind): CorpusStage {
  return kind === "compile" ? "compile" : "localConformance";
}

function kindOf(kind: CorpusAggregateKind): CorpusRunEvidence["kind"] {
  return kind === "compile" ? "lockstep.corpus.compile" : "lockstep.corpus.check";
}

function gateOf(kind: CorpusAggregateKind, gates: Record<CorpusStage, CorpusGate>): CorpusGate {
  return gates[stageOf(kind)];
}

function validateCompileResult(row: Record<string, unknown>, label: string): boolean {
  rejectUnknown(
    row,
    ["id", "gate", "inputSha256", "status", "modeledOperations", "omitted", "tscErrors", "errorCodes", "inventoryVersion", "inventory", "inventoryError"],
    label,
  );
  if (!new Set(["ok", "parse-fail", "gen-crash"]).has(row.status as string)) throw new Error(`${label}.status is invalid`);
  const tscErrors = integer(row.tscErrors, `${label}.tscErrors`, -1);
  integer(row.modeledOperations, `${label}.modeledOperations`);
  if (!Array.isArray(row.omitted)) throw new Error(`${label}.omitted must be an array`);
  for (const [index, rawOmission] of row.omitted.entries()) {
    const omission = record(rawOmission, `${label}.omitted[${index}]`);
    rejectUnknown(omission, ["method", "path", "reason"], `${label}.omitted[${index}]`);
    if (omission.method !== undefined) string(omission.method, `${label}.omitted[${index}].method`);
    string(omission.path, `${label}.omitted[${index}].path`);
    string(omission.reason, `${label}.omitted[${index}].reason`);
  }
  if (!Array.isArray(row.errorCodes) || row.errorCodes.some((code) => typeof code !== "string")) {
    throw new Error(`${label}.errorCodes must be a string array`);
  }
  if (row.inventoryVersion !== 1) throw new Error(`${label}.inventoryVersion is unsupported`);
  if (row.status === "ok" && !row.inventory) throw new Error(`${label}.inventory is required for a compiled row`);
  if (row.inventory !== undefined) record(row.inventory, `${label}.inventory`);
  if (row.inventoryError !== undefined && typeof row.inventoryError !== "string") throw new Error(`${label}.inventoryError must be a string`);
  return row.status === "ok" && tscErrors === 0 && row.omitted.length === 0;
}

function validateCheckResult(row: Record<string, unknown>, label: string): { ok: boolean; complete: boolean; integrityComplete: boolean } {
  rejectUnknown(row, ["id", "gate", "inputSha256", "ok", "claims", "observation", "error"], label);
  if (typeof row.ok !== "boolean") throw new Error(`${label}.ok must be boolean`);
  if (row.error !== undefined && typeof row.error !== "string") throw new Error(`${label}.error must be a string`);
  if (row.error !== undefined && row.ok === true) throw new Error(`${label}.error cannot accompany a passing verdict`);
  if (!Array.isArray(row.claims)) throw new Error(`${label}.claims must be an array`);
  const ids = row.claims.map((claim, index) => {
    const value = record(claim, `${label}.claims[${index}]`);
    rejectUnknown(value, ["id", "title", "ok", "detail"], `${label}.claims[${index}]`);
    if (typeof value.title !== "string" || typeof value.ok !== "boolean" || typeof value.detail !== "string") {
      throw new Error(`${label}.claims[${index}] fields are invalid`);
    }
    return string(value.id, `${label}.claims[${index}].id`);
  });
  const complete = canonicalJson(ids) === canonicalJson(["1", "2", "3", "4"]);
  if (row.observation !== (complete ? "complete" : "incomplete")) throw new Error(`${label}.observation disagrees with claims`);
  if (complete && row.ok !== row.claims.every((claim) => (claim as Record<string, unknown>).ok === true)) {
    throw new Error(`${label}.ok disagrees with claims`);
  }
  const integrityComplete = complete && (row.error === undefined || / omitted operations$/.test(row.error));
  return { ok: row.ok, complete, integrityComplete };
}

/** Validate and fold attested shard evidence into one exact-union full run. */
export function aggregateCorpusEvidenceFromSources(
  manifestPath: string,
  sources: readonly unknown[],
  options: Omit<CorpusAggregateOptions, "inputDir">,
): CorpusRunEvidence {
  if (!sources.length) throw new Error("corpus aggregate requires at least one shard artifact");
  const registry = loadCorpusRegistry(manifestPath, options);
  const lockPath = options.lockPath ?? "corpus/fetch-lock.json";
  const policyPath = options.policyPath ?? "corpus/policy-lock.json";
  const locked = loadCorpusLock(registry, lockPath);
  const policy = loadCorpusPolicyLock(registry, policyPath);
  const expectedLauncherSha256 = sha256Bytes(readRegularFileWithin(
    registry.root,
    "scripts/corpus-run.mjs",
    "current corpus launcher",
  ));
  const runner = options.runner ?? corpusRunnerEvidence(registry.root);
  const expectedKind = kindOf(options.kind);
  const stage = stageOf(options.kind);
  const byId = new Map(registry.specs.map((spec) => [spec.id, spec]));
  const lockById = new Map(locked.lock.entries.map((entry) => [entry.id, entry]));
  const parsed = sources.map((source, index) => parseAttestedEvidence(source, `shards[${index}]`));
  parsed.sort((left, right) => {
    const a = record(left.scope.shard, "left shard");
    const b = record(right.scope.shard, "right shard");
    return Number(a.index) - Number(b.index);
  });

  let total: number | undefined;
  const shardIndexes = new Set<number>();
  const resultIds = new Set<string>();
  const results: Record<string, unknown>[] = [];
  const sourceRunIds: string[] = [];
  let launcher: Record<string, unknown> | undefined;

  for (const [sourceIndex, source] of parsed.entries()) {
    const label = `shards[${sourceIndex}]`;
    if (source.kind !== expectedKind) throw new Error(`${label}.kind does not match aggregate kind ${options.kind}`);
    const shard = record(source.scope.shard, `${label}.scope.shard`);
    rejectUnknown(shard, ["algorithm", "index", "total"], `${label}.scope.shard`);
    if (shard.algorithm !== CORPUS_SHARD_ALGORITHM) throw new Error(`${label} uses an unsupported shard algorithm`);
    const index = integer(shard.index, `${label}.scope.shard.index`);
    const sourceTotal = integer(shard.total, `${label}.scope.shard.total`, 1);
    if (index >= sourceTotal) throw new Error(`${label}.scope.shard.index is outside its total`);
    if (total === undefined) total = sourceTotal;
    if (sourceTotal !== total) throw new Error(`${label}.scope.shard.total disagrees across shard evidence`);
    if (shardIndexes.has(index)) throw new Error(`duplicate shard artifact for ${index + 1}/${sourceTotal}`);
    shardIndexes.add(index);

    same(sourceRunner(source), runner, `${label}.runner`);
    validateLauncher(source.runner.launcher, runner, expectedLauncherSha256, `${label}.runner.launcher`);
    if (launcher) same(source.runner.launcher, launcher, `${label}.runner.launcher`);
    else launcher = source.runner.launcher;

    const expectedIds = registry.specs
      .filter((spec) => corpusShardIndex(spec.id, sourceTotal) === index)
      .map((spec) => spec.id);
    if (!Array.isArray(source.scope.selectedIds) || source.scope.selectedIds.some((id) => typeof id !== "string")) {
      throw new Error(`${label}.scope.selectedIds must be a string array`);
    }
    same(source.scope.selectedIds, expectedIds, `${label}.scope.selectedIds`);
    if (source.scope.expectedEntries !== expectedIds.length) throw new Error(`${label}.scope.expectedEntries is incorrect`);

    const expectedDataset = {
      id: registry.dataset,
      registrySha256: registry.datasetSha256,
      inputSetSha256: locked.lock.inputSetSha256,
      lockSha256: sha256Bytes(locked.text),
      policyLockSha256: policy.sha256,
      policySha256: corpusPolicySha256(registry, stage),
      membersSha256: corpusMembersSha256(expectedIds),
    };
    same(source.dataset, expectedDataset, `${label}.dataset`);
    same(source.promotion, {
      verdict: "not-applicable",
      reasons: ["sharded corpus run cannot promote without exact aggregation"],
    }, `${label}.promotion`);

    for (const [rowIndex, rawResult] of source.results.entries()) {
      const row = record(rawResult, `${label}.results[${rowIndex}]`);
      const id = string(row.id, `${label}.results[${rowIndex}].id`);
      if (!expectedIds.includes(id)) throw new Error(`${label} contains result ${id} in the wrong shard`);
      if (resultIds.has(id)) throw new Error(`duplicate corpus result ${id}`);
      resultIds.add(id);
      const spec = byId.get(id);
      const lockEntry = lockById.get(id);
      if (!spec || !lockEntry) throw new Error(`${label} contains foreign corpus result ${id}`);
      if (row.gate !== gateOf(options.kind, spec.gates)) throw new Error(`${label} result ${id} has the wrong gate`);
      if (row.inputSha256 !== lockEntry.rawSha256) throw new Error(`${label} result ${id} is not bound to the corpus lock`);
      if (options.kind === "compile") validateCompileResult(row, `${label}.results[${rowIndex}]`);
      else validateCheckResult(row, `${label}.results[${rowIndex}]`);
      results.push(row);
    }
    sourceRunIds.push(source.runId);
  }

  if (total === undefined) throw new Error("corpus aggregate could not infer the shard total");
  const missingShards = Array.from({ length: total }, (_, index) => index).filter((index) => !shardIndexes.has(index));
  const missingResults = registry.specs.map((spec) => spec.id).filter((id) => !resultIds.has(id));
  results.sort((left, right) => {
    const a = String(left.id);
    const b = String(right.id);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const integrityReasons = [
    ...(policy.lock.stages[stage].sha256 === corpusPolicySha256(registry, stage)
      ? []
      : [`${stage === "compile" ? "compile" : "local conformance"} policy differs from the approved policy lock`]),
    ...missingShards.map((index) => `missing shard artifact: ${index + 1}/${total}`),
    ...missingResults.map((id) => `missing shard result: ${id}`),
  ];
  if (options.kind === "compile") {
    integrityReasons.push(...results
      .filter((row) => row.status === "ok" && !row.inventory)
      .map((row) => `feature inventory unavailable: ${String(row.id)}`));
    integrityReasons.push(...results
      .filter((row) => row.gate === "required" && row.tscErrors === -1)
      .map((row) => `typecheck unavailable: ${String(row.id)}`));
  } else {
    integrityReasons.push(...results
      .filter((row) => validateCheckResult(row, `aggregate result ${String(row.id)}`).integrityComplete === false)
      .map((row) => `incomplete child verdict: ${String(row.id)}`));
  }
  integrityReasons.sort();

  const qualityReasons = results.flatMap((row) => {
    if (row.gate !== "required") return [];
    if (options.kind === "compile") {
      return validateCompileResult(row, `aggregate result ${String(row.id)}`)
        ? []
        : [`${String(row.id)}: ${String(row.status) === "ok"
          ? Array.isArray(row.omitted) && row.omitted.length
            ? `${row.omitted.length} omitted operations`
            : `${String(row.tscErrors)} TypeScript errors`
          : String(row.status)}`];
    }
    const checked = validateCheckResult(row, `aggregate result ${String(row.id)}`);
    const failedClaim = Array.isArray(row.claims)
      ? row.claims.find((claim) => (claim as Record<string, unknown>).ok === false) as Record<string, unknown> | undefined
      : undefined;
    return checked.ok ? [] : [`${String(row.id)}: ${failedClaim?.id ?? "no-verdict"}`];
  }).sort();

  const integrity: CorpusRunEvidence["integrity"] = {
    verdict: integrityReasons.length ? "fail" : "pass",
    reasons: integrityReasons,
  };
  const quality: CorpusRunEvidence["quality"] = {
    verdict: qualityReasons.length ? "fail" : "pass",
    reasons: qualityReasons,
  };
  const body: Omit<CorpusRunEvidence, "runId"> = {
    format: 1,
    kind: expectedKind,
    dataset: {
      id: registry.dataset,
      registrySha256: registry.datasetSha256,
      inputSetSha256: locked.lock.inputSetSha256,
      lockSha256: sha256Bytes(locked.text),
      policyLockSha256: policy.sha256,
      policySha256: corpusPolicySha256(registry, stage),
      membersSha256: corpusMembersSha256(registry.specs.map((spec) => spec.id)),
    },
    scope: {
      mode: "full",
      aggregate: { algorithm: CORPUS_SHARD_ALGORITHM, total, sourceRunIds },
      selectedIds: registry.specs.map((spec) => spec.id),
      expectedEntries: registry.unique,
    },
    runner,
    integrity,
    quality,
    promotion: corpusPromotion("full", runner, integrity, quality),
    results,
  };
  return finalCorpusEvidence(body);
}

export function aggregateCorpusEvidence(
  manifestPath: string,
  options: CorpusAggregateOptions,
): CorpusRunEvidence {
  return aggregateCorpusEvidenceFromSources(manifestPath, loadShardEvidence(options.inputDir), options);
}

export function formatCorpusAggregate(evidence: CorpusRunEvidence): string {
  const aggregate = evidence.scope.aggregate;
  return [
    `CORPUS AGGREGATE ${evidence.dataset.id}`,
    `  kind ${evidence.kind}  shards ${aggregate?.sourceRunIds.length ?? 0}/${aggregate?.total ?? 0}  results ${evidence.results.length}/${evidence.scope.expectedEntries}`,
    `  integrity ${evidence.integrity.verdict}  quality ${evidence.quality.verdict}  promotion ${evidence.promotion.verdict}`,
    ...evidence.integrity.reasons.map((reason) => `  FAIL ${reason}`),
    ...evidence.quality.reasons.map((reason) => `  FAIL ${reason}`),
  ].join("\n") + "\n";
}
