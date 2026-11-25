import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { canonicalJson, sha256Bytes, sha256Canonical } from "../../src/corpus-registry.js";

/** One input file of a recorded run: its path, size and digest. */
export interface RegressionFileAttribution {
  path: string;
  bytes: number;
  sha256: string;
}

export const LEARNING_PROTOCOL = "lockstep.learning-ledger.v1" as const;

export const LEARNING_RELATIONS = [
  "published-sdk-vs-http",
  "generated-sdk-vs-http",
  "cli-vs-sdk",
  "mcp-vs-sdk",
  "docs-vs-json",
  "schema-vs-http",
  "spec-round-trip",
  "artifact-quality",
] as const;

export const LEARNING_REASONS = [
  "wire-mismatch",
  "clean-agreement",
  "operation-omitted",
  "scenario-unrunnable",
  "surface-unavailable",
  "oracle-unavailable",
  "oracle-not-independent",
  "harness-failure",
  "no-observable-difference",
] as const;

export type LearningRelation = typeof LEARNING_RELATIONS[number];
export type LearningReason = typeof LEARNING_REASONS[number];
export type LearningObservation = "finding" | "no-finding" | "inconclusive";
export type LearningClassification = "found" | "missed" | "false-positive" | "clean-control" | "unscored";

export interface LearningCase {
  caseId: string;
  relation: LearningRelation;
  assertion: string;
  operationRef?: string;
  inputs: RegressionFileAttribution[];
}

export interface LearningActorAssignment {
  runId: string;
  actorId: string;
  runnerSha256: string;
}

export interface LearningRunnerAttribution {
  gitCommit: string;
  clean: boolean;
  authority: "ci-clean-install" | "local-self-attested";
  runtime: { name: string; version: string; platform: string; arch: string };
  implementation: RegressionFileAttribution[];
}

export interface LearningCampaign {
  format: 1;
  protocol: typeof LEARNING_PROTOCOL;
  campaignId: string;
  coordinatorId: string;
  caseSetSha256: string;
  blindBundleSha256: string;
  producer: LearningActorAssignment;
  validator: LearningActorAssignment;
  cases: LearningCase[];
}

export interface LearningObservationRow {
  caseId: string;
  observation: LearningObservation;
  reason: LearningReason;
  findingIds: string[];
  evidence: RegressionFileAttribution[];
}

interface LearningRunBase {
  format: 1;
  protocol: typeof LEARNING_PROTOCOL;
  campaignId: string;
  caseSetSha256: string;
  runId: string;
  actorId: string;
  authority: "measurement-only";
  credentialMode: "none";
  externalWrites: false;
  proposalOnly: true;
  runner: LearningRunnerAttribution;
  cases: LearningObservationRow[];
}

export interface LearningProducerRun extends LearningRunBase {
  role: "producer";
}

export interface LearningValidatorRun extends LearningRunBase {
  role: "validator";
  blindBundleSha256: string;
}

export interface LearningScoreRow {
  caseId: string;
  relation: LearningRelation;
  classification: LearningClassification;
  reason: LearningReason;
  producer: { observation: LearningObservation; reason: LearningReason; findingIds: string[] };
  validator: { observation: LearningObservation; reason: LearningReason; findingIds: string[] };
}

export interface LearningScoreReport {
  format: 1;
  protocol: typeof LEARNING_PROTOCOL;
  campaignId: string;
  campaignSha256: string;
  caseSetSha256: string;
  blindBundleSha256: string;
  producerRunId: string;
  producerRunSha256: string;
  validatorRunId: string;
  validatorRunSha256: string;
  /** Whether the two runs are internally consistent over the declared case set.
   * A pass does not prove the coordinator declared every case it ran. */
  integrity: { verdict: "pass" | "fail"; reasons: string[] };
  counts: Record<LearningClassification, number> & { total: number };
  promotion: {
    authority: "none";
    verdict: "not-applicable";
    reasons: ["measurement evidence cannot promote generator changes"];
  };
  cases: LearningScoreRow[];
  reportId: string;
}

export interface ScoreLearningCampaignOptions {
  sourceRoot: string;
  blindBundleRoot: string;
}

interface LearningBlindManifest {
  format: 1;
  protocol: typeof LEARNING_PROTOCOL;
  campaignId: string;
  caseSetSha256: string;
  producerObservationsExcluded: true;
  cases: Array<Pick<LearningCase, "caseId" | "relation" | "assertion" | "operationRef"> & {
    evidence: RegressionFileAttribution[];
  }>;
}

type UnknownRecord = Record<string, unknown>;

function record(value: unknown, label: string): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as UnknownRecord;
}

function rejectUnknown(value: UnknownRecord, known: readonly string[], label: string): void {
  const allowed = new Set(known);
  const extra = Object.keys(value).find((key) => !allowed.has(key));
  if (extra) throw new Error(`${label} has unknown field ${extra}`);
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function stableId(value: unknown, label: string): string {
  const id = string(value, label);
  if (!/^[a-z0-9][a-z0-9._:-]{2,127}$/.test(id)) {
    throw new Error(`${label} must be a stable lowercase identifier`);
  }
  return id;
}

function sha256(value: unknown, label: string): string {
  const digest = string(value, label);
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(`${label} must be a lowercase SHA-256 digest`);
  return digest;
}

function integer(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} must be a non-negative safe integer`);
  return value as number;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function literal<T extends string>(value: unknown, choices: readonly T[], label: string): T {
  if (typeof value !== "string" || !choices.includes(value as T)) {
    throw new Error(`${label} must be one of ${choices.join(", ")}`);
  }
  return value as T;
}

function exact<T>(value: unknown, expected: T, label: string): T {
  if (value !== expected) throw new Error(`${label} must be ${JSON.stringify(expected)}`);
  return expected;
}

function compareBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function sortedUnique(values: string[], label: string): string[] {
  const sorted = [...values].sort(compareBytes);
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index] === sorted[index - 1]) throw new Error(`${label} has duplicate ${sorted[index]}`);
  }
  return sorted;
}

function safeRelativePath(value: unknown, label: string): string {
  const path = string(value, label);
  if (isAbsolute(path) || path.includes("\\") || path.startsWith("/") || path.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error(`${label} must be a normalized relative POSIX path`);
  }
  return path;
}

function parseFileAttribution(value: unknown, label: string): RegressionFileAttribution {
  const raw = record(value, label);
  rejectUnknown(raw, ["path", "bytes", "sha256"], label);
  return {
    path: safeRelativePath(raw.path, `${label}.path`),
    bytes: integer(raw.bytes, `${label}.bytes`),
    sha256: sha256(raw.sha256, `${label}.sha256`),
  };
}

function parseFiles(value: unknown, label: string, requireOne: boolean): RegressionFileAttribution[] {
  if (!Array.isArray(value) || (requireOne && value.length === 0)) {
    throw new Error(`${label} must be ${requireOne ? "a non-empty" : "an"} array`);
  }
  const files = value.map((item, index) => parseFileAttribution(item, `${label}[${index}]`));
  const paths = sortedUnique(files.map((file) => file.path), label);
  const byPath = new Map(files.map((file) => [file.path, file]));
  return paths.map((path) => byPath.get(path)!);
}

function parseAssignment(value: unknown, label: string): LearningActorAssignment {
  const raw = record(value, label);
  rejectUnknown(raw, ["runId", "actorId", "runnerSha256"], label);
  return {
    runId: stableId(raw.runId, `${label}.runId`),
    actorId: stableId(raw.actorId, `${label}.actorId`),
    runnerSha256: sha256(raw.runnerSha256, `${label}.runnerSha256`),
  };
}

function parseRunner(value: unknown, label: string): LearningRunnerAttribution {
  const raw = record(value, label);
  rejectUnknown(raw, ["gitCommit", "clean", "authority", "runtime", "implementation"], label);
  const gitCommit = string(raw.gitCommit, `${label}.gitCommit`);
  if (!/^[a-f0-9]{40}$/.test(gitCommit)) throw new Error(`${label}.gitCommit must be a lowercase Git commit`);
  const runtime = record(raw.runtime, `${label}.runtime`);
  rejectUnknown(runtime, ["name", "version", "platform", "arch"], `${label}.runtime`);
  return {
    gitCommit,
    clean: boolean(raw.clean, `${label}.clean`),
    authority: literal(raw.authority, ["ci-clean-install", "local-self-attested"] as const, `${label}.authority`),
    runtime: {
      name: string(runtime.name, `${label}.runtime.name`),
      version: string(runtime.version, `${label}.runtime.version`),
      platform: string(runtime.platform, `${label}.runtime.platform`),
      arch: string(runtime.arch, `${label}.runtime.arch`),
    },
    implementation: parseFiles(raw.implementation, `${label}.implementation`, true),
  };
}

function parseCase(value: unknown, label: string): LearningCase {
  const raw = record(value, label);
  rejectUnknown(raw, ["caseId", "relation", "assertion", "operationRef", "inputs"], label);
  return {
    caseId: stableId(raw.caseId, `${label}.caseId`),
    relation: literal(raw.relation, LEARNING_RELATIONS, `${label}.relation`),
    assertion: string(raw.assertion, `${label}.assertion`),
    operationRef: raw.operationRef === undefined ? undefined : string(raw.operationRef, `${label}.operationRef`),
    inputs: parseFiles(raw.inputs, `${label}.inputs`, true),
  };
}

function blindCase(item: LearningCase): Omit<LearningBlindManifest["cases"][number], "evidence"> {
  return {
    caseId: item.caseId,
    relation: item.relation,
    assertion: item.assertion,
    operationRef: item.operationRef,
  };
}

function parseBlindManifest(value: unknown): LearningBlindManifest {
  const raw = record(value, "blind manifest");
  rejectUnknown(raw, ["format", "protocol", "campaignId", "caseSetSha256", "producerObservationsExcluded", "cases"], "blind manifest");
  exact(raw.format, 1, "blind manifest.format");
  exact(raw.protocol, LEARNING_PROTOCOL, "blind manifest.protocol");
  exact(raw.producerObservationsExcluded, true, "blind manifest.producerObservationsExcluded");
  if (!Array.isArray(raw.cases) || raw.cases.length === 0) throw new Error("blind manifest.cases must be a non-empty array");
  const cases = raw.cases.map((item, index) => {
    const label = `blind manifest.cases[${index}]`;
    const entry = record(item, label);
    rejectUnknown(entry, ["caseId", "relation", "assertion", "operationRef", "evidence"], label);
    return {
      caseId: stableId(entry.caseId, `${label}.caseId`),
      relation: literal(entry.relation, LEARNING_RELATIONS, `${label}.relation`),
      assertion: string(entry.assertion, `${label}.assertion`),
      operationRef: entry.operationRef === undefined ? undefined : string(entry.operationRef, `${label}.operationRef`),
      evidence: parseFiles(entry.evidence, `${label}.evidence`, true),
    };
  });
  const ids = sortedUnique(cases.map((item) => item.caseId), "blind manifest.cases");
  const byId = new Map(cases.map((item) => [item.caseId, item]));
  return {
    format: 1,
    protocol: LEARNING_PROTOCOL,
    campaignId: stableId(raw.campaignId, "blind manifest.campaignId"),
    caseSetSha256: sha256(raw.caseSetSha256, "blind manifest.caseSetSha256"),
    producerObservationsExcluded: true,
    cases: ids.map((id) => byId.get(id)!),
  };
}

function canonicalCases(cases: LearningCase[]): LearningCase[] {
  const ids = sortedUnique(cases.map((item) => item.caseId), "cases");
  const byId = new Map(cases.map((item) => [item.caseId, item]));
  return ids.map((id) => byId.get(id)!);
}

export function learningCaseSetSha256(cases: readonly LearningCase[]): string {
  return sha256Canonical(canonicalCases([...cases]));
}

export function parseLearningCampaign(value: unknown): LearningCampaign {
  const raw = record(value, "campaign");
  rejectUnknown(raw, ["format", "protocol", "campaignId", "coordinatorId", "caseSetSha256", "blindBundleSha256", "producer", "validator", "cases"], "campaign");
  exact(raw.format, 1, "campaign.format");
  exact(raw.protocol, LEARNING_PROTOCOL, "campaign.protocol");
  if (!Array.isArray(raw.cases) || raw.cases.length === 0) throw new Error("campaign.cases must be a non-empty array");
  const cases = canonicalCases(raw.cases.map((item, index) => parseCase(item, `campaign.cases[${index}]`)));
  const campaign: LearningCampaign = {
    format: 1,
    protocol: LEARNING_PROTOCOL,
    campaignId: stableId(raw.campaignId, "campaign.campaignId"),
    coordinatorId: stableId(raw.coordinatorId, "campaign.coordinatorId"),
    caseSetSha256: sha256(raw.caseSetSha256, "campaign.caseSetSha256"),
    blindBundleSha256: sha256(raw.blindBundleSha256, "campaign.blindBundleSha256"),
    producer: parseAssignment(raw.producer, "campaign.producer"),
    validator: parseAssignment(raw.validator, "campaign.validator"),
    cases,
  };
  if (campaign.caseSetSha256 !== learningCaseSetSha256(cases)) throw new Error("campaign.caseSetSha256 does not match campaign.cases");
  const identities = [campaign.coordinatorId, campaign.producer.actorId, campaign.validator.actorId];
  if (new Set(identities).size !== identities.length) throw new Error("coordinator, producer, and validator actor identities must be distinct");
  if (campaign.producer.runId === campaign.validator.runId) throw new Error("producer and validator run identities must be distinct");
  if (campaign.producer.runnerSha256 === campaign.validator.runnerSha256) throw new Error("producer and validator runner identities must be distinct");
  return campaign;
}

function parseObservationRow(value: unknown, label: string): LearningObservationRow {
  const raw = record(value, label);
  rejectUnknown(raw, ["caseId", "observation", "reason", "findingIds", "evidence"], label);
  const observation = literal(raw.observation, ["finding", "no-finding", "inconclusive"] as const, `${label}.observation`);
  if (!Array.isArray(raw.findingIds)) throw new Error(`${label}.findingIds must be an array`);
  const findingIds = sortedUnique(raw.findingIds.map((item, index) => stableId(item, `${label}.findingIds[${index}]`)), `${label}.findingIds`);
  if (observation === "finding" && findingIds.length === 0) throw new Error(`${label}.findingIds must cite at least one finding`);
  if (observation !== "finding" && findingIds.length !== 0) throw new Error(`${label}.findingIds must be empty unless observation is finding`);
  const reason = literal(raw.reason, LEARNING_REASONS, `${label}.reason`);
  const reasonsByObservation: Record<LearningObservation, readonly LearningReason[]> = {
    finding: ["wire-mismatch", "operation-omitted"],
    "no-finding": ["clean-agreement", "no-observable-difference"],
    inconclusive: ["scenario-unrunnable", "surface-unavailable", "oracle-unavailable", "oracle-not-independent", "harness-failure"],
  };
  if (!reasonsByObservation[observation].includes(reason)) {
    throw new Error(`${label}.reason ${reason} is incompatible with observation ${observation}`);
  }
  return {
    caseId: stableId(raw.caseId, `${label}.caseId`),
    observation,
    reason,
    findingIds,
    evidence: parseFiles(raw.evidence, `${label}.evidence`, true),
  };
}

function parseRunBase(value: unknown, role: "producer" | "validator"): LearningRunBase & { blindBundleSha256?: string } {
  const label = `${role} run`;
  const raw = record(value, label);
  rejectUnknown(raw, ["format", "protocol", "campaignId", "caseSetSha256", "runId", "actorId", "role", "authority", "credentialMode", "externalWrites", "proposalOnly", "runner", "blindBundleSha256", "cases"], label);
  exact(raw.format, 1, `${label}.format`);
  exact(raw.protocol, LEARNING_PROTOCOL, `${label}.protocol`);
  exact(raw.role, role, `${label}.role`);
  exact(raw.authority, "measurement-only", `${label}.authority`);
  exact(raw.credentialMode, "none", `${label}.credentialMode`);
  exact(raw.externalWrites, false, `${label}.externalWrites`);
  exact(raw.proposalOnly, true, `${label}.proposalOnly`);
  if (!Array.isArray(raw.cases) || raw.cases.length === 0) throw new Error(`${label}.cases must be a non-empty array`);
  const cases = raw.cases.map((item, index) => parseObservationRow(item, `${label}.cases[${index}]`));
  const ids = sortedUnique(cases.map((item) => item.caseId), `${label}.cases`);
  const byId = new Map(cases.map((item) => [item.caseId, item]));
  return {
    format: 1,
    protocol: LEARNING_PROTOCOL,
    campaignId: stableId(raw.campaignId, `${label}.campaignId`),
    caseSetSha256: sha256(raw.caseSetSha256, `${label}.caseSetSha256`),
    runId: stableId(raw.runId, `${label}.runId`),
    actorId: stableId(raw.actorId, `${label}.actorId`),
    authority: "measurement-only",
    credentialMode: "none",
    externalWrites: false,
    proposalOnly: true,
    runner: parseRunner(raw.runner, `${label}.runner`),
    cases: ids.map((id) => byId.get(id)!),
    blindBundleSha256: raw.blindBundleSha256 === undefined ? undefined : sha256(raw.blindBundleSha256, `${label}.blindBundleSha256`),
  };
}

export function parseLearningProducerRun(value: unknown): LearningProducerRun {
  const run = parseRunBase(value, "producer");
  if (run.blindBundleSha256 !== undefined) throw new Error("producer run must not claim the validator blind bundle");
  return { ...run, role: "producer" };
}

export function parseLearningValidatorRun(value: unknown): LearningValidatorRun {
  const run = parseRunBase(value, "validator");
  if (!run.blindBundleSha256) throw new Error("validator run.blindBundleSha256 is required");
  return { ...run, role: "validator", blindBundleSha256: run.blindBundleSha256 };
}

function contained(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return fromRoot === "" || (!isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`));
}

function placeholderCredential(value: string): boolean {
  const normalized = value.trim().replace(/^[A-Za-z][A-Za-z0-9_-]*\s+/, "").replace(/^['"]|['"]$/g, "").toLowerCase();
  return !normalized
    || /^(?:redacted|placeholder|example|dummy|test|todo|none|null|lockstep_token)$/.test(normalized)
    || /^(?:your|replace|insert)[_-]/.test(normalized)
    || (normalized.startsWith("<") && normalized.endsWith(">"))
    || (normalized.startsWith("[") && normalized.endsWith("]"));
}

function structuredCredentialLines(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return [];
  }

  const lines: string[] = [];
  const pending: Array<{ value: unknown; parent?: string }> = [{ value: parsed }];
  while (pending.length) {
    const entry = pending.pop()!;
    if (Array.isArray(entry.value)) {
      for (const value of entry.value) pending.push({ value, parent: entry.parent });
      continue;
    }
    if (typeof entry.value !== "object" || entry.value === null) continue;

    const record = entry.value as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name : undefined;
    const value = typeof record.value === "string" ? record.value : undefined;
    if (name !== undefined && value !== undefined) {
      const parent = entry.parent?.toLowerCase();
      if (parent === "cookies") lines.push(`Cookie: ${name}=${value}`);
      else if (parent === "querystring" || parent === "query") lines.push(`?${name}=${value}`);
      else lines.push(`${name}: ${value}`);
    }

    for (const [key, child] of Object.entries(record)) {
      if (typeof child === "string") lines.push(`${key}: ${child}`);
      else if (typeof child === "object" && child !== null) pending.push({ value: child, parent: key });
    }
  }
  return lines;
}

function assertCredentialFree(bytes: Buffer, label: string, path: string): void {
  const text = bytes.toString("utf8");
  const searchable = [text, ...structuredCredentialLines(text)].join("\n");
  // No \b before a key name: a word character can precede it (PROXY_AUTHORIZATION,
  // HTTP_COOKIE, "http_authorization"), and a word boundary would skip the match.
  const patterns = [
    /["']?authorization["']?\s*[:=]\s*["']?([A-Za-z][A-Za-z0-9_-]*\s+[^\s"',}]+)/gi,
    /["']?(?:x-api-key|api[_-]?key)["']?\s*[:=]\s*["']?([^\s"',}]+)/gi,
    /["']?(?:set-)?cookie["']?\s*[:=]\s*[^\r\n]*?(?:session|sid|auth|token|jwt|api[_-]?key)=([^;\s,"']+)/gi,
    /[?&](?:api[_-]?key|access[_-]?token|token)=([^&\s"']+)/gi,
    /["']?(?:api[_-]?key|access[_-]?token|secret|token)["']?\s*[:=]\s*["']?([^\s"',}]{8,})/gi,
  ];
  for (const pattern of patterns) {
    for (const match of searchable.matchAll(pattern)) {
      if (!placeholderCredential(match[1] ?? "")) throw new Error(`${label} contains credential-like material: ${path}`);
    }
  }
  if (/(?:\bsk-[A-Za-z0-9_-]{12,}|\bghp_[A-Za-z0-9]{12,}|\bgithub_pat_[A-Za-z0-9_]{12,}|\bxox[baprs]-[A-Za-z0-9-]{12,})/.test(searchable)) {
    throw new Error(`${label} contains credential-like material: ${path}`);
  }
}

function verifyFile(root: string, attribution: RegressionFileAttribution, label: string, credentialFree = false): void {
  const resolvedRoot = realpathSync(resolve(root));
  const path = resolve(resolvedRoot, ...attribution.path.split("/"));
  if (!contained(resolvedRoot, path) || !existsSync(path)) throw new Error(`${label} is missing or escapes its evidence root: ${attribution.path}`);
  let current = resolvedRoot;
  for (const part of attribution.path.split("/")) {
    current = resolve(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error(`${label} traverses a symlink: ${attribution.path}`);
  }
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${label} is not a regular file: ${attribution.path}`);
  const real = realpathSync(path);
  if (!contained(resolvedRoot, real)) throw new Error(`${label} resolves outside its evidence root: ${attribution.path}`);
  const bytes = readFileSync(real);
  if (bytes.byteLength !== attribution.bytes) throw new Error(`${label} byte count does not match: ${attribution.path}`);
  if (sha256Bytes(bytes) !== attribution.sha256) throw new Error(`${label} SHA-256 does not match: ${attribution.path}`);
  if (credentialFree) assertCredentialFree(bytes, label, attribution.path);
}

interface BlindBundleTree {
  realRoot: string;
  files: string[];
}

function treeFiles(root: string): BlindBundleTree {
  const unresolvedRoot = resolve(root);
  if (lstatSync(unresolvedRoot).isSymbolicLink()) throw new Error("validator blind bundle root must not be a symlink");
  const realRoot = realpathSync(unresolvedRoot);
  const out: string[] = [];
  const walk = (directory: string): void => {
    // Sorted so a rejected bundle names the same offending entry on every machine.
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => compareBytes(left.name, right.name));
    for (const entry of entries) {
      const path = resolve(directory, entry.name);
      if (!contained(realRoot, path)) throw new Error("blind bundle entry escapes its root");
      if (entry.isSymbolicLink()) throw new Error(`blind bundle contains a symlink: ${relative(realRoot, path)}`);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(path);
      else throw new Error(`blind bundle contains a non-regular entry: ${relative(realRoot, path)}`);
    }
  };
  walk(realRoot);
  return {
    realRoot,
    files: out.sort((left, right) => compareBytes(bundlePath(realRoot, left), bundlePath(realRoot, right))),
  };
}

function bundlePath(realRoot: string, path: string): string {
  return relative(realRoot, path).split(sep).join("/");
}

function hashBundleTree(tree: BlindBundleTree): string {
  if (tree.files.length === 0) throw new Error("validator blind bundle must contain at least one regular file");
  const hash = createHash("sha256").update("lockstep-learning-blind-bundle-v1\0");
  for (const path of tree.files) {
    const bytes = readFileSync(path);
    hash.update(bundlePath(tree.realRoot, path));
    hash.update("\0");
    hash.update(String(bytes.byteLength));
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function hashLearningBlindBundle(root: string): string {
  return hashBundleTree(treeFiles(root));
}

function verifyCaseUnion(expected: string[], actual: string[], label: string): void {
  if (expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
    throw new Error(`${label} does not cover the exact campaign case set`);
  }
}

function verifyRunIdentity(
  campaign: LearningCampaign,
  run: LearningProducerRun | LearningValidatorRun,
  role: "producer" | "validator",
): void {
  const expected = campaign[role];
  if (run.campaignId !== campaign.campaignId) throw new Error(`${role} run belongs to a different campaign`);
  if (run.caseSetSha256 !== campaign.caseSetSha256) throw new Error(`${role} run belongs to a different campaign case set`);
  if (run.runId !== expected.runId || run.actorId !== expected.actorId) throw new Error(`${role} run does not match the coordinator assignment`);
  if (sha256Canonical(run.runner) !== expected.runnerSha256) throw new Error(`${role} runner does not match the coordinator assignment`);
}

// findingIds are already sorted and deduplicated, so index equality is set equality.
function sameFindingIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function classification(
  producer: Pick<LearningObservationRow, "observation" | "reason" | "findingIds">,
  validator: Pick<LearningObservationRow, "observation" | "reason" | "findingIds">,
): LearningClassification {
  if (producer.observation === "inconclusive" || validator.observation === "inconclusive") return "unscored";
  if (producer.observation === validator.observation && producer.reason !== validator.reason) return "unscored";
  if (producer.observation === "finding" && validator.observation === "finding") {
    // Two findings on the same case only corroborate when they cite the same findings.
    return sameFindingIds(producer.findingIds, validator.findingIds) ? "found" : "unscored";
  }
  if (producer.observation === "no-finding" && validator.observation === "finding") return "missed";
  if (producer.observation === "finding" && validator.observation === "no-finding") return "false-positive";
  return "clean-control";
}

// Every unscored row raises an integrity reason, so the verdict already carries the count.
export function learningScoreExitCode(report: LearningScoreReport): 0 | 1 {
  return report.integrity.verdict === "pass" ? 0 : 1;
}

export function scoreLearningCampaign(
  rawCampaign: unknown,
  rawProducer: unknown,
  rawValidator: unknown,
  options: ScoreLearningCampaignOptions,
): LearningScoreReport {
  const campaign = parseLearningCampaign(rawCampaign);
  const producer = parseLearningProducerRun(rawProducer);
  const validator = parseLearningValidatorRun(rawValidator);
  verifyRunIdentity(campaign, producer, "producer");
  verifyRunIdentity(campaign, validator, "validator");
  if (producer.actorId === validator.actorId || producer.runId === validator.runId) throw new Error("producer and validator must be independent runs");

  const expectedCaseIds = campaign.cases.map((item) => item.caseId);
  verifyCaseUnion(expectedCaseIds, producer.cases.map((item) => item.caseId), "producer run");
  verifyCaseUnion(expectedCaseIds, validator.cases.map((item) => item.caseId), "validator run");

  for (const item of campaign.cases) {
    for (const file of item.inputs) verifyFile(options.sourceRoot, file, `campaign case ${item.caseId} input`, true);
  }
  for (const item of producer.cases) {
    for (const file of item.evidence) verifyFile(options.sourceRoot, file, `producer case ${item.caseId} evidence`, true);
  }
  for (const file of producer.runner.implementation) verifyFile(options.sourceRoot, file, "producer runner implementation", true);
  for (const file of validator.runner.implementation) verifyFile(options.sourceRoot, file, "validator runner implementation", true);
  const bundleTree = treeFiles(options.blindBundleRoot);
  const bundleSha256 = hashBundleTree(bundleTree);
  if (bundleSha256 !== campaign.blindBundleSha256 || bundleSha256 !== validator.blindBundleSha256) {
    throw new Error("validator blind bundle SHA-256 does not match the frozen campaign bundle");
  }
  const manifestPath = resolve(options.blindBundleRoot, "manifest.json");
  if (!existsSync(manifestPath) || lstatSync(manifestPath).isSymbolicLink() || !lstatSync(manifestPath).isFile()) {
    throw new Error("validator blind bundle requires a regular manifest.json");
  }
  const manifestBytes = readFileSync(manifestPath);
  assertCredentialFree(manifestBytes, "validator blind manifest", "manifest.json");
  const blindManifest = parseBlindManifest(JSON.parse(manifestBytes.toString("utf8")));
  if (blindManifest.campaignId !== campaign.campaignId || blindManifest.caseSetSha256 !== campaign.caseSetSha256) {
    throw new Error("validator blind manifest belongs to a different campaign case set");
  }
  const blindCasesWithoutEvidence = blindManifest.cases.map(({ evidence: _evidence, ...item }) => item);
  if (canonicalJson(blindCasesWithoutEvidence) !== canonicalJson(campaign.cases.map(blindCase))) {
    throw new Error("validator blind manifest does not match the exact campaign cases");
  }
  const allowedBundlePaths = sortedUnique(
    blindManifest.cases.flatMap((item) => item.evidence.map((file) => file.path)),
    "validator blind manifest evidence",
  );
  const actualBundlePaths = bundleTree.files
    .map((path) => bundlePath(bundleTree.realRoot, path))
    .filter((path) => path !== "manifest.json");
  if (canonicalJson(actualBundlePaths) !== canonicalJson(allowedBundlePaths)) {
    throw new Error("validator blind bundle is not the exact manifest evidence union");
  }
  for (const item of blindManifest.cases) {
    for (const file of item.evidence) verifyFile(options.blindBundleRoot, file, `blind manifest case ${item.caseId} evidence`, true);
  }
  const blindCaseById = new Map(blindManifest.cases.map((item) => [item.caseId, item]));
  for (const item of validator.cases) {
    if (canonicalJson(item.evidence) !== canonicalJson(blindCaseById.get(item.caseId)!.evidence)) {
      throw new Error(`validator case ${item.caseId} does not cite its exact blind evidence`);
    }
    for (const file of item.evidence) verifyFile(options.blindBundleRoot, file, `validator case ${item.caseId} evidence`, true);
  }

  const producerById = new Map(producer.cases.map((item) => [item.caseId, item]));
  const validatorById = new Map(validator.cases.map((item) => [item.caseId, item]));
  const rows: LearningScoreRow[] = campaign.cases.map((item) => {
    const produced = producerById.get(item.caseId)!;
    const validated = validatorById.get(item.caseId)!;
    return {
      caseId: item.caseId,
      relation: item.relation,
      classification: classification(produced, validated),
      reason: validated.observation === "inconclusive" || produced.observation !== "inconclusive"
        ? validated.reason
        : produced.reason,
      producer: { observation: produced.observation, reason: produced.reason, findingIds: produced.findingIds },
      validator: { observation: validated.observation, reason: validated.reason, findingIds: validated.findingIds },
    };
  });
  const counts: LearningScoreReport["counts"] = {
    total: rows.length,
    found: 0,
    missed: 0,
    "false-positive": 0,
    "clean-control": 0,
    unscored: 0,
  };
  for (const row of rows) counts[row.classification] += 1;
  const integrityReasons = rows
    .filter((row) => row.classification === "unscored")
    .map((row) => {
      const produced = producerById.get(row.caseId)!;
      const validated = validatorById.get(row.caseId)!;
      if (produced.observation === "inconclusive" || validated.observation === "inconclusive") {
        return `${row.caseId}: inconclusive observation`;
      }
      if (produced.reason !== validated.reason) return `${row.caseId}: producer and validator disagree on reason`;
      return `${row.caseId}: producer and validator cite different findings`;
    });
  const body = {
    format: 1 as const,
    protocol: LEARNING_PROTOCOL,
    campaignId: campaign.campaignId,
    campaignSha256: sha256Canonical(campaign),
    caseSetSha256: campaign.caseSetSha256,
    blindBundleSha256: bundleSha256,
    producerRunId: producer.runId,
    producerRunSha256: sha256Canonical(producer),
    validatorRunId: validator.runId,
    validatorRunSha256: sha256Canonical(validator),
    integrity: { verdict: integrityReasons.length ? "fail" as const : "pass" as const, reasons: integrityReasons },
    counts,
    promotion: {
      authority: "none" as const,
      verdict: "not-applicable" as const,
      reasons: ["measurement evidence cannot promote generator changes"] as ["measurement evidence cannot promote generator changes"],
    },
    cases: rows,
  };
  return { ...body, reportId: sha256Bytes(canonicalJson(body)) };
}
