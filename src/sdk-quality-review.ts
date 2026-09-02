import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from "node:path";
import {
  SDK_QUALITY_PROTOCOL,
  SDK_QUALITY_REVIEW_AXES,
  assertSdkQualitySafeText,
  parseSdkQualityEvidence,
  parseSdkQualityHumanDecision,
  parseSdkQualityPairProvenance,
  parseSdkQualityReviewRun,
  type SdkQualityEvidence,
  type SdkQualityHumanDecision,
  type SdkQualityPairProvenance,
  type SdkQualityReviewRun,
  type SdkQualityRole,
} from "./sdk-quality-schema.js";

export const SDK_QUALITY_ASSIGNMENT_RULE = 'sha1(pairId)[0] % 2' as const;
export const SDK_QUALITY_ARTIFACT_HASH_AUTHORITY = "sdk-quality-tree-v1:utf8-path-byte-order:path-nul-file-sha256-nul" as const;

export interface SdkQualitySourceRef {
  path: string;
  lineStart: number;
  lineEnd: number;
  symbol: string;
}

export interface SdkQualityMappedOperationInput {
  operationId: string;
  method: "DELETE" | "GET" | "HEAD" | "OPTIONS" | "PATCH" | "POST" | "PUT";
  path: string;
  left: SdkQualitySourceRef;
  right: SdkQualitySourceRef;
}

export interface PrepareSdkQualityReviewOptions {
  pairId: string;
  provenance: unknown;
  provenanceAuthority: {
    /** Exact pinned spec bytes for same-spec, or exact API evidence bytes for same-api. */
    sharedEvidence: string | Buffer;
  };
  leftRoot: string;
  rightRoot: string;
  operations: SdkQualityMappedOperationInput[];
  blindTokens: string[];
  outDir: string;
}

export interface SdkQualityAssignment {
  left: "A" | "B";
  right: "A" | "B";
  byte: number;
  rule: typeof SDK_QUALITY_ASSIGNMENT_RULE;
}

interface PublicSource {
  path: string;
  symbol: string;
  lineStart: 1;
  lineEnd: number;
  sha256: string;
}

interface PublicOperation {
  operationId: string;
  method: string;
  path: string;
  sideA: PublicSource;
  sideB: PublicSource;
}

export interface SdkQualityBundleManifest {
  format: 1;
  protocol: typeof SDK_QUALITY_PROTOCOL;
  reviewId: string;
  assignmentRule: typeof SDK_QUALITY_ASSIGNMENT_RULE;
  relation: "same-spec" | "same-api";
  artifactTreeSha256: string;
  operationCount: number;
  operationsSha256: string;
}

interface TruthOperation {
  operationId: string;
  publicOperationId: string;
  method: string;
  path: string;
  left: SdkQualitySourceRef & { bundlePath: string };
  right: SdkQualitySourceRef & { bundlePath: string };
}

export interface SdkQualityReviewTruth {
  format: 1;
  protocol: typeof SDK_QUALITY_PROTOCOL;
  pairId: string;
  reviewId: string;
  assignment: SdkQualityAssignment;
  bundleSha256: string;
  provenance: SdkQualityPairProvenance;
  artifactTrees: {
    left: { before: string; after: string };
    right: { before: string; after: string };
    combined: string;
  };
  operations: TruthOperation[];
}

export interface PreparedSdkQualityReview {
  reviewId: string;
  bundleDir: string;
  truthPath: string;
  /** Record this outside truth.json. Verification rejects an absent or changed checkpoint. */
  truthSha256: string;
  bundleSha256: string;
  artifactTreeSha256: string;
  assignment: SdkQualityAssignment;
  operationCount: number;
}

export interface ValidatedSdkQualityReviews {
  critic: SdkQualityReviewRun;
  adversary: SdkQualityReviewRun;
  findings: number;
}

export interface SdkQualityReviewExpectation {
  reviewId: string;
  bundleSha256: string;
  artifactTreeSha256: string;
  critic: { runId: string; reviewerId: string };
  adversary: { runId: string; reviewerId: string };
}

export interface SdkQualityHumanApprovalExpectation {
  authorityId: string;
  /** Digest approved by the coordinator before validation, not read back from the decision artifact. */
  approvedDecisionSha256: string;
}

const SHA256 = /^[a-f0-9]{64}$/;
const PUBLIC_OPERATION_ID = /^op-\d{3,6}$/;
const DEFAULT_BLIND_TOKENS = ["Lockstep", "Stainless", "Speakeasy", "Fern"];
const BLIND_STOP_WORDS = new Set(["client", "generated", "handwritten", "official", "package", "published", "python", "sdk", "typescript"]);

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right, "en"))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

function json(value: unknown): string {
  return `${JSON.stringify(canonicalValue(value), null, 2)}\n`;
}

function contained(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function commonPathAncestor(values: readonly string[]): string {
  let candidate = resolve(values[0] ?? sep);
  while (!values.every((value) => contained(candidate, resolve(value)))) {
    const parent = resolve(candidate, "..");
    if (parent === candidate) return parent;
    candidate = parent;
  }
  return candidate;
}

function canonicalPathWithoutSymlinkAncestors(
  value: string,
  label: string,
  mustExist: boolean,
  symlinkBoundary: string,
): string {
  const absolute = resolve(value);
  const root = parsePath(absolute).root;
  const segments = relative(root, absolute).split(sep).filter(Boolean);
  let current = root;
  let existing = root;
  let missing = false;
  for (const segment of segments) {
    current = join(current, segment);
    if (missing || !existsSync(current)) {
      missing = true;
      continue;
    }
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() && (current === absolute || contained(symlinkBoundary, current))) {
      throw new Error(`${label} must not use symlink path components`);
    }
    if (current !== absolute && !(stat.isSymbolicLink() ? lstatSync(realpathSync(current)).isDirectory() : stat.isDirectory())) {
      throw new Error(`${label} has a non-directory ancestor`);
    }
    existing = current;
  }
  if (mustExist) {
    if (missing) throw new Error(`${label} does not exist`);
    const stat = lstatSync(absolute);
    if (!stat.isDirectory()) throw new Error(`${label} must be a directory`);
    return realpathSync(absolute);
  }
  return missing ? resolve(realpathSync(existing), relative(existing, absolute)) : realpathSync(absolute);
}

function assertSeparateOutput(out: string, leftRoot: string, rightRoot: string): void {
  for (const source of [leftRoot, rightRoot]) {
    if (contained(source, out) || contained(out, source)) {
      throw new Error("review output and sold artifact trees must be separate");
    }
  }
}

function assertProvenanceAuthority(
  provenance: SdkQualityPairProvenance,
  authority: PrepareSdkQualityReviewOptions["provenanceAuthority"],
  leftTreeSha256: string,
  rightTreeSha256: string,
): void {
  if (!authority || typeof authority !== "object") throw new Error("review provenance requires caller-supplied byte authority");
  if (leftTreeSha256 !== provenance.left.artifactSha256) {
    throw new Error(`left artifact SHA-256 differs from inspected tree bytes under ${SDK_QUALITY_ARTIFACT_HASH_AUTHORITY}`);
  }
  if (rightTreeSha256 !== provenance.right.artifactSha256) {
    throw new Error(`right artifact SHA-256 differs from inspected tree bytes under ${SDK_QUALITY_ARTIFACT_HASH_AUTHORITY}`);
  }
  const label = provenance.relation === "same-spec" ? "shared spec" : "shared API evidence";
  const expected = provenance.relation === "same-spec" ? provenance.spec.sha256 : provenance.apiEvidence.sha256;
  if (typeof authority.sharedEvidence !== "string" && !Buffer.isBuffer(authority.sharedEvidence)) {
    throw new Error(`${label} byte authority is required`);
  }
  if (sha256(authority.sharedEvidence) !== expected) throw new Error(`${label} SHA-256 differs from inspected bytes`);
}

function portableRelativePath(value: string, label: string): string {
  if (!value || isAbsolute(value) || value.includes("\\") || value.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`${label} must be a portable relative path without traversal`);
  }
  return value;
}

function readSource(root: string, ref: SdkQualitySourceRef, label: string): string {
  const rel = portableRelativePath(ref.path, `${label}.path`);
  if (!Number.isSafeInteger(ref.lineStart) || !Number.isSafeInteger(ref.lineEnd) || ref.lineStart < 1 || ref.lineEnd < ref.lineStart) {
    throw new Error(`${label} has an invalid line range`);
  }
  if (ref.lineEnd - ref.lineStart > 400) throw new Error(`${label} must cover at most 401 lines`);
  const sourceRoot = realpathSync(resolve(root));
  const target = resolve(sourceRoot, rel);
  if (!contained(sourceRoot, target)) throw new Error(`${label}.path escapes its artifact root`);
  const stat = lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${label}.path must name a regular file`);
  const actual = realpathSync(target);
  if (!contained(sourceRoot, actual)) throw new Error(`${label}.path resolves outside its artifact root`);
  const lines = readFileSync(actual, "utf8").replace(/\r\n/g, "\n").split("\n");
  if (ref.lineEnd > lines.length) throw new Error(`${label}.lineEnd exceeds ${rel}`);
  return lines.slice(ref.lineStart - 1, ref.lineEnd).join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function derivedBlindTokens(provenance: SdkQualityPairProvenance, supplied: string[]): string[] {
  const sources = [
    ...DEFAULT_BLIND_TOKENS,
    ...supplied,
    provenance.left.artifactId,
    provenance.right.artifactId,
    ...(provenance.relation === "same-api" ? [provenance.apiId] : []),
  ];
  const tokens = sources.flatMap((source) => [
    source.trim(),
    ...source.split(/[^A-Za-z0-9]+/).map((fragment) => fragment.trim()).filter((fragment) => fragment.length >= 4),
  ]).filter((token) => token.length > 0 && !BLIND_STOP_WORDS.has(token.toLowerCase()));
  return [...new Set(tokens)].sort((left, right) => right.length - left.length || left.localeCompare(right, "en"));
}

export function blindSdkQualityText(value: string, tokens: readonly string[]): string {
  assertSdkQualitySafeText(value, "source before blinding");
  let result = value.replace(/\r\n/g, "\n");
  for (const token of tokens) {
    if (!token) continue;
    result = result.replace(new RegExp(escapeRegExp(token), "gi"), "Client");
  }
  result = result
    .replace(/https?:\/\/[^\s"'`)]+/g, "https://api.example.invalid")
    .replace(/(?:generated (?:by|with)|powered by)\s+Client/gi, "generated client")
    .trim();
  for (const token of tokens) {
    if (token && new RegExp(escapeRegExp(token), "i").test(result)) {
      throw new Error(`brand token survived blind preparation: ${token}`);
    }
  }
  assertSdkQualitySafeText(result, "blinded source");
  return result;
}

export function compareSdkQualityPathBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function listTree(root: string): Array<{ path: string; sha256: string }> {
  const resolvedRoot = resolve(root);
  const rootStat = lstatSync(resolvedRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error("SDK quality tree root must be a real directory");
  const rootReal = realpathSync(resolvedRoot);
  const files: Array<{ path: string; sha256: string }> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((left, right) => compareSdkQualityPathBytes(left.name, right.name))) {
      const full = resolve(dir, entry.name);
      const rel = relative(rootReal, full).split(sep).join("/");
      if (!contained(rootReal, full)) throw new Error(`tree entry escapes root: ${rel}`);
      if (entry.isSymbolicLink()) throw new Error(`tree contains symlink: ${rel}`);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) throw new Error(`tree contains non-regular entry: ${rel}`);
      files.push({ path: rel, sha256: sha256(readFileSync(full)) });
    }
  };
  walk(rootReal);
  return files.sort((left, right) => compareSdkQualityPathBytes(left.path, right.path));
}

export function hashSdkQualityTree(root: string): string {
  const digest = createHash("sha256").update("sdk-quality-tree-v1\0");
  for (const file of listTree(root)) digest.update(file.path).update("\0").update(file.sha256).update("\0");
  return digest.digest("hex");
}

function combinedTreeHash(assignment: SdkQualityAssignment, leftHash: string, rightHash: string): string {
  const sideA = assignment.left === "A" ? leftHash : rightHash;
  const sideB = assignment.left === "B" ? leftHash : rightHash;
  return sha256(`sdk-quality-pair-tree-v1\0A\0${sideA}\0B\0${sideB}\0`);
}

export function sdkQualityAssignment(pairId: string): SdkQualityAssignment {
  if (!/^[a-z0-9][a-z0-9._-]{2,127}$/.test(pairId)) throw new Error("pairId must be a stable lowercase identifier");
  const byte = createHash("sha1").update(pairId).digest()[0]!;
  const leftFirst = byte % 2 === 0;
  return {
    left: leftFirst ? "A" : "B",
    right: leftFirst ? "B" : "A",
    byte,
    rule: SDK_QUALITY_ASSIGNMENT_RULE,
  };
}

function normalizedOperation(method: string, path: string): string {
  return `${method} ${path.replace(/\{[^}]+\}/g, "{p}")}`;
}

function reviewPrompt(manifest: SdkQualityBundleManifest): string {
  return [
    "# Blind SDK quality review",
    "",
    "Review only the paired source excerpts in this bundle. Both sides implement the same mapped operations.",
    "Do not identify vendors, generators, or package names. Do not search outside this bundle and do not call a network.",
    "The model proposes findings only. It must not edit source files, emit a patch, or accept its own findings.",
    "Every finding must cite an exact bundle path, inclusive line range, verbatim snippet, and SHA-256 of that snippet.",
    "A critic looks for concrete developer-facing defects. An adversary tries to falsify or narrow proposed claims.",
    "Only a separate human decision artifact may accept, reject, or defer a finding.",
    "",
    "Return JSON matching the strict review-run schema. Use these fixed values:",
    "",
    `- protocol: ${SDK_QUALITY_PROTOCOL}`,
    `- reviewId: ${manifest.reviewId}`,
    `- artifactTreeSha256Before: ${manifest.artifactTreeSha256}`,
    `- artifactTreeSha256After: ${manifest.artifactTreeSha256}`,
    "- proposalOnly: true",
    "",
    "The coordinator supplies runId, reviewerId, role, and bundleSha256 after the immutable bundle is prepared.",
    "Finding operationId values must come from operations.json. Evidence paths must come from the same operation.",
    `Each finding selects one frozen axis: ${SDK_QUALITY_REVIEW_AXES.join(", ")}.`,
    "Operation input ergonomics checks operation-specific shapes instead of one generic argument bag.",
    "Typed streaming events checks named event variants and payloads instead of unknown chunks.",
    "Auth provider lifecycle checks attempt identity, cancellation, and bounded timeout behavior.",
    "Granular timeouts checks connect, read, write, pool, and total controls where the runtime supports them.",
    "Parameter and error docstrings checks every public parameter, raised error, and return contract.",
    "Runtime CI matrix checks supported runtimes and commit-pinned third-party actions.",
    "IR diff SemVer checks whether the declared version bump covers the proven IR change.",
    "",
  ].join("\n");
}

interface StagedReviewOutput {
  root: string;
  bundle: string;
  finalRoot: string;
}

function ensureFreshOutput(outDir: string, leftRoot: string, rightRoot: string): StagedReviewOutput {
  if (existsSync(outDir)) throw new Error("review output must not already exist");
  // Stage beside the destination so the final rename never crosses a
  // filesystem boundary (tmpfs /tmp against a workspace volume fails with EXDEV).
  const parent = dirname(outDir);
  mkdirSync(parent, { recursive: true });
  const root = realpathSync(mkdtempSync(join(parent, ".lockstep-sdk-quality-review-")));
  assertSeparateOutput(root, leftRoot, rightRoot);
  const bundle = resolve(root, "bundle");
  mkdirSync(resolve(bundle, "sources", "a"), { recursive: true });
  mkdirSync(resolve(bundle, "sources", "b"), { recursive: true });
  return { root, bundle, finalRoot: outDir };
}

function publishStagedOutput(output: StagedReviewOutput, leftRoot: string, rightRoot: string): { root: string; bundle: string } {
  if (existsSync(output.finalRoot)) throw new Error("review output appeared during preparation");
  renameSync(output.root, output.finalRoot);
  const root = realpathSync(output.finalRoot);
  assertSeparateOutput(root, leftRoot, rightRoot);
  return { root, bundle: resolve(root, "bundle") };
}

export function prepareSdkQualityReview(options: PrepareSdkQualityReviewOptions): PreparedSdkQualityReview {
  const provenance = parseSdkQualityPairProvenance(options.provenance);
  if (provenance.pairId !== options.pairId) throw new Error("pairId does not match provenance");
  const symlinkBoundary = commonPathAncestor([options.leftRoot, options.rightRoot, options.outDir]);
  const leftRoot = canonicalPathWithoutSymlinkAncestors(options.leftRoot, "left artifact root", true, symlinkBoundary);
  const rightRoot = canonicalPathWithoutSymlinkAncestors(options.rightRoot, "right artifact root", true, symlinkBoundary);
  if (leftRoot === rightRoot) throw new Error("review sides must resolve to separate artifact trees");
  const outDir = canonicalPathWithoutSymlinkAncestors(options.outDir, "review output", false, symlinkBoundary);
  assertSeparateOutput(outDir, leftRoot, rightRoot);
  const leftBefore = hashSdkQualityTree(leftRoot);
  const rightBefore = hashSdkQualityTree(rightRoot);
  assertProvenanceAuthority(provenance, options.provenanceAuthority, leftBefore, rightBefore);
  if (!options.operations.length) throw new Error("review requires at least one common mapped operation");
  const sortedOperations = [...options.operations].sort((left, right) => left.operationId.localeCompare(right.operationId, "en"));
  if (new Set(sortedOperations.map((operation) => operation.operationId)).size !== sortedOperations.length) {
    throw new Error("review operations contain duplicate operation IDs");
  }
  const common = new Set(provenance.commonOperations);
  for (const operation of sortedOperations) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(operation.operationId) || operation.operationId.includes("..") || operation.operationId.includes("//")) {
      throw new Error("operationId must be a portable operation reference");
    }
    if (!operation.path.startsWith("/") || /\s/.test(operation.path)) throw new Error(`${operation.operationId} has an invalid HTTP path`);
    if (!common.has(normalizedOperation(operation.method, operation.path))) {
      throw new Error(`${operation.operationId} is not in the provenance common operation set`);
    }
  }
  const mapped = new Set(sortedOperations.map((operation) => normalizedOperation(operation.method, operation.path)));
  if (mapped.size !== sortedOperations.length) throw new Error("review operations map the same common operation twice");
  const unmapped = provenance.commonOperations.filter((operation) => !mapped.has(operation));
  if (unmapped.length) throw new Error(`review operations omit common operations: ${unmapped.join(", ")}`);

  const assignment = sdkQualityAssignment(options.pairId);
  const artifactTreeSha256 = combinedTreeHash(assignment, leftBefore, rightBefore);
  const reviewId = `review-${sha256(`${options.pairId}\0${artifactTreeSha256}`).slice(0, 24)}`;
  const tokens = derivedBlindTokens(provenance, options.blindTokens);
  const preparedOperations = sortedOperations.map((operation, index) => {
    const leftRaw = readSource(leftRoot, operation.left, `${operation.operationId}.left`);
    const rightRaw = readSource(rightRoot, operation.right, `${operation.operationId}.right`);
    return {
      operation,
      publicOperationId: `op-${String(index + 1).padStart(3, "0")}`,
      leftText: `${blindSdkQualityText(leftRaw, tokens)}\n`,
      rightText: `${blindSdkQualityText(rightRaw, tokens)}\n`,
      leftSymbol: blindSdkQualityText(operation.left.symbol, tokens),
      rightSymbol: blindSdkQualityText(operation.right.symbol, tokens),
      publicPath: blindSdkQualityText(operation.path, tokens),
    };
  });
  const output = ensureFreshOutput(outDir, leftRoot, rightRoot);
  try {
    const publicOperations: PublicOperation[] = [];
    const truthOperations: TruthOperation[] = [];

  preparedOperations.forEach(({ operation, publicOperationId, leftText, rightText, leftSymbol, rightSymbol, publicPath }) => {
    const leftSide = assignment.left.toLowerCase() as "a" | "b";
    const rightSide = assignment.right.toLowerCase() as "a" | "b";
    const leftBundlePath = `sources/${leftSide}/${publicOperationId}.txt`;
    const rightBundlePath = `sources/${rightSide}/${publicOperationId}.txt`;
    writeFileSync(resolve(output.bundle, leftBundlePath), leftText, { flag: "wx" });
    writeFileSync(resolve(output.bundle, rightBundlePath), rightText, { flag: "wx" });
    const leftPublic: PublicSource = {
      path: leftBundlePath,
      symbol: leftSymbol,
      lineStart: 1,
      lineEnd: leftText.endsWith("\n") ? leftText.split("\n").length - 1 : leftText.split("\n").length,
      sha256: sha256(leftText),
    };
    const rightPublic: PublicSource = {
      path: rightBundlePath,
      symbol: rightSymbol,
      lineStart: 1,
      lineEnd: rightText.endsWith("\n") ? rightText.split("\n").length - 1 : rightText.split("\n").length,
      sha256: sha256(rightText),
    };
    publicOperations.push({
      operationId: publicOperationId,
      method: operation.method,
      path: publicPath,
      sideA: assignment.left === "A" ? leftPublic : rightPublic,
      sideB: assignment.left === "B" ? leftPublic : rightPublic,
    });
    truthOperations.push({
      operationId: operation.operationId,
      publicOperationId,
      method: operation.method,
      path: operation.path,
      left: { ...operation.left, bundlePath: leftBundlePath },
      right: { ...operation.right, bundlePath: rightBundlePath },
    });
  });

  const operationsText = json({ format: 1, operations: publicOperations });
  writeFileSync(resolve(output.bundle, "operations.json"), operationsText, { flag: "wx" });
  const manifest: SdkQualityBundleManifest = {
    format: 1,
    protocol: SDK_QUALITY_PROTOCOL,
    reviewId,
    assignmentRule: SDK_QUALITY_ASSIGNMENT_RULE,
    relation: provenance.relation,
    artifactTreeSha256,
    operationCount: publicOperations.length,
    operationsSha256: sha256(operationsText),
  };
  writeFileSync(resolve(output.bundle, "manifest.json"), json(manifest), { flag: "wx" });
  writeFileSync(resolve(output.bundle, "PROMPT.md"), reviewPrompt(manifest), { flag: "wx" });

  const leftAfter = hashSdkQualityTree(leftRoot);
  const rightAfter = hashSdkQualityTree(rightRoot);
  if (leftAfter !== leftBefore || rightAfter !== rightBefore) {
    throw new Error("generated SDK tree changed while preparing the read-only review");
  }
  const bundleSha256 = hashSdkQualityTree(output.bundle);
  const truth: SdkQualityReviewTruth = {
    format: 1,
    protocol: SDK_QUALITY_PROTOCOL,
    pairId: options.pairId,
    reviewId,
    assignment,
    bundleSha256,
    provenance,
    artifactTrees: {
      left: { before: leftBefore, after: leftAfter },
      right: { before: rightBefore, after: rightAfter },
      combined: artifactTreeSha256,
    },
    operations: truthOperations,
  };
    const truthPath = resolve(output.root, "truth.json");
    const truthText = json(truth);
    const truthSha256 = sha256(truthText);
    writeFileSync(truthPath, truthText, { flag: "wx" });
    if (contained(output.bundle, truthPath)) throw new Error("truth.json must remain outside the blind bundle");
    const published = publishStagedOutput(output, leftRoot, rightRoot);
    return {
      reviewId,
      bundleDir: published.bundle,
      truthPath: resolve(published.root, "truth.json"),
      truthSha256,
      bundleSha256,
      artifactTreeSha256,
      assignment,
      operationCount: publicOperations.length,
    };
  } catch (error) {
    if (existsSync(output.root)) rmSync(output.root, { recursive: true, force: true });
    throw error;
  }
}

function readBundle(bundleDir: string): { manifest: SdkQualityBundleManifest; operations: PublicOperation[] } {
  const manifestRaw = JSON.parse(readFileSync(resolve(bundleDir, "manifest.json"), "utf8")) as Record<string, unknown>;
  const expectedManifestKeys = ["artifactTreeSha256", "assignmentRule", "format", "operationCount", "operationsSha256", "protocol", "relation", "reviewId"];
  if (JSON.stringify(Object.keys(manifestRaw).sort()) !== JSON.stringify(expectedManifestKeys)) {
    throw new Error("blind bundle manifest has an unexpected shape");
  }
  if (manifestRaw.format !== 1 || manifestRaw.protocol !== SDK_QUALITY_PROTOCOL || manifestRaw.assignmentRule !== SDK_QUALITY_ASSIGNMENT_RULE) {
    throw new Error("blind bundle manifest protocol is invalid");
  }
  if (manifestRaw.relation !== "same-spec" && manifestRaw.relation !== "same-api") throw new Error("blind bundle relation is invalid");
  if (typeof manifestRaw.reviewId !== "string" || !/^review-[a-f0-9]{24}$/.test(manifestRaw.reviewId)) throw new Error("blind bundle reviewId is invalid");
  if (typeof manifestRaw.artifactTreeSha256 !== "string" || !SHA256.test(manifestRaw.artifactTreeSha256)) throw new Error("blind bundle artifact tree hash is invalid");
  if (typeof manifestRaw.operationsSha256 !== "string" || !SHA256.test(manifestRaw.operationsSha256)) throw new Error("blind bundle operations hash is invalid");
  if (!Number.isSafeInteger(manifestRaw.operationCount) || (manifestRaw.operationCount as number) < 1) throw new Error("blind bundle operation count is invalid");
  const operationsText = readFileSync(resolve(bundleDir, "operations.json"), "utf8");
  if (sha256(operationsText) !== manifestRaw.operationsSha256) throw new Error("blind bundle operations.json hash mismatch");
  const operationsRaw = JSON.parse(operationsText) as { format?: unknown; operations?: unknown };
  if (operationsRaw.format !== 1 || !Array.isArray(operationsRaw.operations)) throw new Error("blind bundle operations.json is invalid");
  const operations = operationsRaw.operations as PublicOperation[];
  if (operations.length !== manifestRaw.operationCount) throw new Error("blind bundle operation count mismatch");
  return { manifest: manifestRaw as unknown as SdkQualityBundleManifest, operations };
}

export function replaySdkQualityEvidence(bundleDir: string, rawEvidence: unknown): SdkQualityEvidence {
  const evidence = parseSdkQualityEvidence(rawEvidence);
  const root = realpathSync(resolve(bundleDir));
  const target = resolve(root, evidence.path);
  if (!contained(root, target)) throw new Error("evidence path escapes blind bundle");
  const stat = lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("evidence path must name a regular bundle file");
  const lines = readFileSync(target, "utf8").replace(/\r\n/g, "\n").split("\n");
  if (evidence.lineEnd > lines.length) throw new Error("evidence line range exceeds bundle file");
  const replayed = lines.slice(evidence.lineStart - 1, evidence.lineEnd).join("\n");
  if (replayed !== evidence.snippet) throw new Error("evidence snippet does not match its path and line range");
  if (sha256(replayed) !== evidence.sha256) throw new Error("evidence snippet SHA-256 does not replay");
  return evidence;
}

function validateRoleRun(
  raw: unknown,
  role: SdkQualityRole,
  manifest: SdkQualityBundleManifest,
  bundleSha256: string,
  operations: PublicOperation[],
  bundleDir: string,
  expected: { runId: string; reviewerId: string },
): SdkQualityReviewRun {
  const run = parseSdkQualityReviewRun(raw);
  if (run.role !== role) throw new Error(`${role} run has role ${run.role}`);
  if (run.reviewId !== manifest.reviewId) throw new Error(`${role} run targets a different review`);
  if (run.bundleSha256 !== bundleSha256) throw new Error(`${role} run targets a changed blind bundle`);
  if (run.artifactTreeSha256Before !== manifest.artifactTreeSha256) throw new Error(`${role} run targets a changed artifact tree`);
  if (!expected || run.runId !== expected.runId || run.reviewerId !== expected.reviewerId) {
    throw new Error(`${role} run identity was not assigned by the coordinator`);
  }
  const byId = new Map(operations.map((operation) => [operation.operationId, operation]));
  for (const finding of run.findings) {
    const operation = byId.get(finding.operationId);
    if (!operation || !PUBLIC_OPERATION_ID.test(finding.operationId)) throw new Error(`${role} finding names an operation outside the common set`);
    const allowedPaths = new Set([operation.sideA.path, operation.sideB.path]);
    for (const evidence of finding.evidence) {
      if (!allowedPaths.has(evidence.path)) throw new Error(`${role} finding evidence belongs to a different operation`);
      replaySdkQualityEvidence(bundleDir, evidence);
    }
  }
  return run;
}

export function validateSdkQualityReviews(
  bundleDir: string,
  criticRaw: unknown,
  adversaryRaw: unknown,
  expected: SdkQualityReviewExpectation,
): ValidatedSdkQualityReviews {
  const { manifest, operations } = readBundle(bundleDir);
  const bundleSha256 = hashSdkQualityTree(bundleDir);
  if (bundleSha256 !== expected.bundleSha256) throw new Error("blind bundle changed after deterministic preparation");
  if (manifest.reviewId !== expected.reviewId) throw new Error("blind bundle review identity changed after preparation");
  if (manifest.artifactTreeSha256 !== expected.artifactTreeSha256) throw new Error("blind bundle artifact identity changed after preparation");
  const critic = validateRoleRun(criticRaw, "critic", manifest, bundleSha256, operations, bundleDir, expected.critic);
  const adversary = validateRoleRun(adversaryRaw, "adversary", manifest, bundleSha256, operations, bundleDir, expected.adversary);
  if (critic.runId === adversary.runId) throw new Error("critic and adversary must have independent run IDs");
  if (critic.reviewerId === adversary.reviewerId) throw new Error("critic and adversary must have independent reviewer IDs");
  const ids = [...critic.findings, ...adversary.findings].map((finding) => finding.findingId);
  if (new Set(ids).size !== ids.length) throw new Error("critic and adversary findings must have globally unique IDs");
  return { critic, adversary, findings: ids.length };
}

export function validateSdkQualityHumanDecision(
  rawDecision: unknown,
  reviews: ValidatedSdkQualityReviews,
  expected: SdkQualityHumanApprovalExpectation,
): SdkQualityHumanDecision {
  const decision = parseSdkQualityHumanDecision(rawDecision);
  if (
    !expected
    || !expected.authorityId
    || expected.authorityId !== expected.authorityId.trim()
    || !SHA256.test(expected.approvedDecisionSha256)
  ) {
    throw new Error("human decision requires an independent coordinator approval digest");
  }
  if (sha256(json(decision)) !== expected.approvedDecisionSha256) {
    throw new Error("human decision differs from the coordinator-approved artifact");
  }
  if (decision.reviewId !== reviews.critic.reviewId || decision.reviewId !== reviews.adversary.reviewId) {
    throw new Error("human decision targets a different review");
  }
  if (decision.criticRunId !== reviews.critic.runId || decision.adversaryRunId !== reviews.adversary.runId) {
    throw new Error("human decision does not name the independent review runs");
  }
  const decider = decision.decidedBy.trim().toLowerCase();
  if (!decider || decision.decidedBy !== decision.decidedBy.trim()) {
    throw new Error("human decision requires a non-whitespace authority identity");
  }
  const reviewerIds = [reviews.critic.reviewerId, reviews.adversary.reviewerId].map((value) => value.trim().toLowerCase());
  if (reviewerIds.includes(decider)) {
    throw new Error("a model reviewer cannot accept its own findings");
  }
  if (decision.decidedBy !== expected.authorityId) {
    throw new Error("human decision was not made by the configured authority");
  }
  const findingIds = [...reviews.critic.findings, ...reviews.adversary.findings]
    .map((finding) => finding.findingId)
    .sort();
  const decisionIds = decision.decisions.map((item) => item.findingId).sort();
  if (JSON.stringify(findingIds) !== JSON.stringify(decisionIds)) {
    throw new Error("human decision must resolve every finding exactly once and no others");
  }
  return decision;
}

export function sdkQualityHumanDecisionSha256(rawDecision: unknown): string {
  return sha256(json(parseSdkQualityHumanDecision(rawDecision)));
}

export function verifySdkQualityArtifactTrees(
  truth: SdkQualityReviewTruth,
  leftRoot: string,
  rightRoot: string,
  expectedTruthSha256: string,
): void {
  if (!SHA256.test(expectedTruthSha256)) throw new Error("artifact verification requires an independent expected truth SHA-256");
  if (sha256(json(truth)) !== expectedTruthSha256) throw new Error("truth differs from the independently supplied checkpoint");
  const left = hashSdkQualityTree(leftRoot);
  const right = hashSdkQualityTree(rightRoot);
  if (truth.artifactTrees.left.before !== truth.artifactTrees.left.after || truth.artifactTrees.right.before !== truth.artifactTrees.right.after) {
    throw new Error("truth records a mutable generated artifact tree");
  }
  if (left !== truth.artifactTrees.left.before || right !== truth.artifactTrees.right.before) {
    throw new Error("generated artifact tree changed after review preparation");
  }
  const combined = combinedTreeHash(truth.assignment, left, right);
  if (combined !== truth.artifactTrees.combined) throw new Error("combined artifact tree hash mismatch");
}
