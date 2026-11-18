import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SDK_QUALITY_PROTOCOL,
  SDK_QUALITY_REVIEW_AXES,
  parseSdkQualityPairProvenance,
  parseSdkQualityReviewRun,
} from "../../lab/sdk-quality-schema.js";
import {
  compareSdkQualityPathBytes,
  hashSdkQualityTree,
  prepareSdkQualityReview,
  replaySdkQualityEvidence,
  sdkQualityAssignment,
  sdkQualityHumanDecisionSha256,
  validateSdkQualityHumanDecision,
  validateSdkQualityReviews,
  verifySdkQualityArtifactTrees,
  type PreparedSdkQualityReview,
  type SdkQualityReviewTruth,
} from "../../lab/sdk-quality-review.js";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function fixture(): {
  root: string;
  left: string;
  right: string;
  out: string;
  prepared: PreparedSdkQualityReview;
} {
  const root = mkdtempSync(join(tmpdir(), "lockstep-sdk-quality-"));
  const left = join(root, "sold-left");
  const right = join(root, "sold-right");
  const out = join(root, "review");
  mkdirSync(join(left, "src"), { recursive: true });
  mkdirSync(join(right, "lib"), { recursive: true });
  writeFileSync(
    join(left, "src", "widgets.ts"),
    [
      "export class LockstepWidgetClient {",
      "  async get(id: string): Promise<Widget> {",
      "    return this.request(`/v1/widgets/${id}`);",
      "  }",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(right, "lib", "widgets.ts"),
    [
      "export class StainlessWidgetClient {",
      "  async retrieve(id: string): Promise<Widget> {",
      "    return this.get(`/v1/widgets/${id}`);",
      "  }",
      "}",
      "",
    ].join("\n"),
  );
  const apiEvidence = "pinned API evidence bytes";
  const provenance = {
    format: 1,
    relation: "same-api",
    pairId: "widgets-ts-1",
    snapshotDate: "2026-08-31",
    apiId: "widgets-api",
    apiEvidence: { source: "https://example.invalid/widgets-openapi.json", sha256: sha256(apiEvidence) },
    left: {
      artifactId: "lockstep-widgets",
      kind: "generated-sdk",
      language: "TypeScript",
      version: "1.0.0",
      source: "local immutable artifact",
      artifactSha256: hashSdkQualityTree(left),
    },
    right: {
      artifactId: "stainless-widgets",
      kind: "published-sdk",
      language: "TypeScript",
      version: "1.0.0",
      source: "published package",
      artifactSha256: hashSdkQualityTree(right),
    },
    commonOperations: ["GET /v1/widgets/{p}"],
    limitations: ["Source comparison only. No live HTTP result."],
  };
  const prepared = prepareSdkQualityReview({
    pairId: "widgets-ts-1",
    provenance,
    provenanceAuthority: { sharedEvidence: apiEvidence },
    leftRoot: left,
    rightRoot: right,
    operations: [{
      operationId: "widgets.get",
      method: "GET",
      path: "/v1/widgets/{id}",
      left: { path: "src/widgets.ts", lineStart: 1, lineEnd: 5, symbol: "LockstepWidgetClient.get" },
      right: { path: "lib/widgets.ts", lineStart: 1, lineEnd: 5, symbol: "StainlessWidgetClient.retrieve" },
    }],
    blindTokens: ["Widget", "Widgets"],
    outDir: out,
  });
  return { root, left, right, out, prepared };
}

function reviewExpectation(prepared: PreparedSdkQualityReview): PreparedSdkQualityReview & {
  critic: { runId: string; reviewerId: string };
  adversary: { runId: string; reviewerId: string };
} {
  return {
    ...prepared,
    critic: { runId: "critic-run-001", reviewerId: "critic-reviewer" },
    adversary: { runId: "adversary-run-001", reviewerId: "adversary-reviewer" },
  };
}

function reviewRun(
  prepared: PreparedSdkQualityReview,
  role: "critic" | "adversary",
  reviewerId: string,
  runId: string,
  findingId: string,
): Record<string, unknown> {
  const operations = JSON.parse(readFileSync(join(prepared.bundleDir, "operations.json"), "utf8")) as {
    operations: Array<{ operationId: string; sideA: { path: string } }>;
  };
  const operation = operations.operations[0]!;
  const source = readFileSync(join(prepared.bundleDir, operation.sideA.path), "utf8").split("\n")[0]!;
  return {
    format: 1,
    protocol: SDK_QUALITY_PROTOCOL,
    reviewId: prepared.reviewId,
    runId,
    reviewerId,
    role,
    bundleSha256: prepared.bundleSha256,
    artifactTreeSha256Before: prepared.artifactTreeSha256,
    artifactTreeSha256After: prepared.artifactTreeSha256,
    proposalOnly: true,
    findings: [{
      findingId,
      operationId: operation.operationId,
      targetSide: "A",
      axis: role === "critic" ? "operation-input-ergonomics" : "parameter-error-docstrings",
      category: role === "critic" ? "agent-usability" : "documentation",
      severity: "minor",
      title: "The method name needs extra inference",
      claim: "The public method name does not repeat the HTTP action.",
      consequence: "A caller may inspect more source before selecting the operation.",
      recommendation: "Clarify the operation name in generated documentation.",
      confidence: 0.8,
      evidence: [{
        path: operation.sideA.path,
        lineStart: 1,
        lineEnd: 1,
        snippet: source,
        sha256: sha256(source),
      }],
    }],
  };
}

describe("deterministic SDK quality review", () => {
  it("builds a blind common-operation bundle and keeps truth outside it", () => {
    const { left, right, prepared } = fixture();
    const bundleText = [
      readFileSync(join(prepared.bundleDir, "manifest.json"), "utf8"),
      readFileSync(join(prepared.bundleDir, "operations.json"), "utf8"),
      readFileSync(join(prepared.bundleDir, "PROMPT.md"), "utf8"),
      readFileSync(join(prepared.bundleDir, "sources", "a", "op-001.txt"), "utf8"),
      readFileSync(join(prepared.bundleDir, "sources", "b", "op-001.txt"), "utf8"),
    ].join("\n");
    expect(bundleText).not.toMatch(/Lockstep|Stainless|Widgets?/i);
    expect(bundleText).not.toContain("widgets-ts-1");
    expect(prepared.truthPath.startsWith(`${prepared.bundleDir}/`)).toBe(false);
    expect(hashSdkQualityTree(prepared.bundleDir)).toBe(prepared.bundleSha256);
    const truth = JSON.parse(readFileSync(prepared.truthPath, "utf8")) as SdkQualityReviewTruth;
    expect(truth.provenance.relation).toBe("same-api");
    expect(truth.operations).toHaveLength(1);
    expect(truth.artifactTrees.left.before).toBe(hashSdkQualityTree(left));
    expect(truth.artifactTrees.right.before).toBe(hashSdkQualityTree(right));
    verifySdkQualityArtifactTrees(truth, left, right, prepared.truthSha256);
  });

  it("blinds three-character brand tokens and publishes into a missing output parent", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-sdk-quality-short-token-"));
    const left = join(root, "left");
    const right = join(root, "right");
    mkdirSync(left);
    mkdirSync(right);
    writeFileSync(join(left, "client.ts"), "export const get = () => 'IBM';\n");
    writeFileSync(join(right, "client.ts"), "export const get = () => 'ibm-rival';\n");
    const provenance = {
      format: 1,
      relation: "same-api",
      pairId: "short-pair",
      snapshotDate: "2026-08-31",
      apiId: "ibm",
      apiEvidence: { source: "local", sha256: sha256("api bytes") },
      left: { artifactId: "ibm-sdk", kind: "generated-sdk", language: "TypeScript", version: "1", source: "local", artifactSha256: hashSdkQualityTree(left) },
      right: { artifactId: "rival-sdk", kind: "published-sdk", language: "TypeScript", version: "1", source: "local", artifactSha256: hashSdkQualityTree(right) },
      commonOperations: ["GET /v1/items"],
      limitations: [],
    };
    const prepared = prepareSdkQualityReview({
      pairId: "short-pair",
      provenance,
      provenanceAuthority: { sharedEvidence: "api bytes" },
      leftRoot: left,
      rightRoot: right,
      operations: [{
        operationId: "items.get",
        method: "GET",
        path: "/v1/items",
        left: { path: "client.ts", lineStart: 1, lineEnd: 1, symbol: "get" },
        right: { path: "client.ts", lineStart: 1, lineEnd: 1, symbol: "get" },
      }],
      blindTokens: [],
      outDir: join(root, "nested", "missing", "out"),
    });
    const bundleText = [
      readFileSync(join(prepared.bundleDir, "sources", "a", "op-001.txt"), "utf8"),
      readFileSync(join(prepared.bundleDir, "sources", "b", "op-001.txt"), "utf8"),
    ].join("\n");
    expect(bundleText).not.toMatch(/ibm/i);
    expect(prepared.bundleDir).toBe(join(realpathSync(root), "nested", "missing", "out", "bundle"));
    expect(readdirSync(join(root, "nested", "missing"))).toEqual(["out"]);
  });

  it("requires every provenance common operation to be mapped exactly once", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-sdk-quality-unmapped-"));
    const left = join(root, "left");
    const right = join(root, "right");
    mkdirSync(left);
    mkdirSync(right);
    writeFileSync(join(left, "client.ts"), "export const get = true;\n");
    writeFileSync(join(right, "client.ts"), "export const get = true;\n");
    const operation = {
      operationId: "items.get",
      method: "GET" as const,
      path: "/v1/items",
      left: { path: "client.ts", lineStart: 1, lineEnd: 1, symbol: "get" },
      right: { path: "client.ts", lineStart: 1, lineEnd: 1, symbol: "get" },
    };
    const options = {
      pairId: "unmapped-pair",
      provenance: {
        format: 1,
        relation: "same-api",
        pairId: "unmapped-pair",
        snapshotDate: "2026-08-31",
        apiId: "unmapped-api",
        apiEvidence: { source: "local", sha256: sha256("api bytes") },
        left: { artifactId: "left-sdk", kind: "generated-sdk", language: "TypeScript", version: "1", source: "local", artifactSha256: hashSdkQualityTree(left) },
        right: { artifactId: "right-sdk", kind: "published-sdk", language: "TypeScript", version: "1", source: "local", artifactSha256: hashSdkQualityTree(right) },
        commonOperations: ["GET /v1/items", "GET /v1/items/{p}"],
        limitations: [],
      },
      provenanceAuthority: { sharedEvidence: "api bytes" },
      leftRoot: left,
      rightRoot: right,
      operations: [operation],
      blindTokens: [],
      outDir: join(root, "out"),
    };
    expect(() => prepareSdkQualityReview(options)).toThrow(/omit common operations: GET \/v1\/items\/\{p\}/);
    expect(() => prepareSdkQualityReview({
      ...options,
      provenance: { ...options.provenance, commonOperations: ["GET /v1/items"] },
      operations: [operation, { ...operation, operationId: "items.again" }],
    })).toThrow(/twice/);
    expect(existsSync(options.outDir)).toBe(false);
  });

  it("hashes trees in complete-path byte order rather than per-directory order", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-sdk-quality-order-"));
    mkdirSync(join(root, "release"));
    writeFileSync(join(root, "release", "archive.tgz"), "archive");
    writeFileSync(join(root, "release-manifest.json"), "manifest");
    const expected = createHash("sha256").update("sdk-quality-tree-v1\0");
    for (const [path, body] of [["release-manifest.json", "manifest"], ["release/archive.tgz", "archive"]]) {
      expected.update(path!).update("\0").update(sha256(body!)).update("\0");
    }
    expect(compareSdkQualityPathBytes("release-manifest.json", "release/archive.tgz")).toBeLessThan(0);
    expect(hashSdkQualityTree(root)).toBe(expected.digest("hex"));
  });

  it("rejects impossible provenance snapshot dates", () => {
    const { prepared } = fixture();
    const truth = JSON.parse(readFileSync(prepared.truthPath, "utf8")) as SdkQualityReviewTruth;
    expect(() => parseSdkQualityPairProvenance({ ...truth.provenance, snapshotDate: "2026-02-31" })).toThrow(/real YYYY-MM-DD/);
    expect(() => parseSdkQualityPairProvenance({ ...truth.provenance, snapshotDate: "2026-99-99" })).toThrow(/real YYYY-MM-DD/);
  });

  it("uses the frozen rival A/B assignment rule", () => {
    const assignment = sdkQualityAssignment("widgets-ts-1");
    expect(assignment.rule).toBe("sha1(pairId)[0] % 2");
    expect(new Set([assignment.left, assignment.right])).toEqual(new Set(["A", "B"]));
    expect(sdkQualityAssignment("widgets-ts-1")).toEqual(assignment);
  });

  it("freezes the seven comparator-derived review axes in the blind prompt", () => {
    const { prepared } = fixture();
    const prompt = readFileSync(join(prepared.bundleDir, "PROMPT.md"), "utf8");
    expect(SDK_QUALITY_REVIEW_AXES).toHaveLength(7);
    for (const axis of SDK_QUALITY_REVIEW_AXES) expect(prompt).toContain(axis);
  });

  it("validates independent critic and adversary proposals, then a separate human decision", () => {
    const { prepared } = fixture();
    const critic = reviewRun(prepared, "critic", "critic-reviewer", "critic-run-001", "critic.naming-001");
    const adversary = reviewRun(prepared, "adversary", "adversary-reviewer", "adversary-run-001", "adversary.docs-001");
    const reviews = validateSdkQualityReviews(prepared.bundleDir, critic, adversary, reviewExpectation(prepared));
    expect(reviews.findings).toBe(2);
    const rawDecision = {
      format: 1,
      protocol: SDK_QUALITY_PROTOCOL,
      reviewId: prepared.reviewId,
      authority: "human",
      decidedBy: "maintainer@example.com",
      decidedAt: "2026-08-31T12:00:00Z",
      criticRunId: "critic-run-001",
      adversaryRunId: "adversary-run-001",
      decisions: [
        { findingId: "critic.naming-001", outcome: "accepted", rationale: "The exact cited line supports the narrow claim." },
        { findingId: "adversary.docs-001", outcome: "rejected", rationale: "The excerpt omits adjacent generated documentation." },
      ],
    };
    const decision = validateSdkQualityHumanDecision(rawDecision, reviews, {
      authorityId: "maintainer@example.com",
      approvedDecisionSha256: sdkQualityHumanDecisionSha256(rawDecision),
    });
    expect(decision.authority).toBe("human");
    const selfDecision = { ...decision, decidedBy: "critic-reviewer" };
    expect(() => validateSdkQualityHumanDecision(selfDecision, reviews, {
      authorityId: "critic-reviewer",
      approvedDecisionSha256: sdkQualityHumanDecisionSha256(selfDecision),
    })).toThrow(/cannot accept its own findings/);
    const otherDecision = { ...decision, decidedBy: "other@example.com" };
    expect(() => validateSdkQualityHumanDecision(otherDecision, reviews, {
      authorityId: "maintainer@example.com",
      approvedDecisionSha256: sdkQualityHumanDecisionSha256(otherDecision),
    })).toThrow(/configured authority/);
    expect(() => validateSdkQualityHumanDecision(rawDecision, reviews, undefined as never)).toThrow(/independent coordinator approval/);
    expect(() => validateSdkQualityHumanDecision({ ...rawDecision, decidedAt: "2026-08-31T12:00:01Z" }, reviews, {
      authorityId: "maintainer@example.com",
      approvedDecisionSha256: sdkQualityHumanDecisionSha256(rawDecision),
    })).toThrow(/differs from the coordinator-approved/);
    const whitespaceDecision = { ...rawDecision, decidedBy: "   " };
    expect(() => validateSdkQualityHumanDecision(whitespaceDecision, reviews, {
      authorityId: "   ",
      approvedDecisionSha256: sdkQualityHumanDecisionSha256(whitespaceDecision),
    })).toThrow(/independent coordinator approval/);
  });

  it("accepts camelCase OpenAPI references in the schema but not outside the prepared bundle set", () => {
    const { prepared } = fixture();
    const critic = reviewRun(prepared, "critic", "critic-reviewer", "critic-run-001", "critic.naming-001");
    const findings = critic.findings as Array<Record<string, unknown>>;
    const imported = { ...critic, findings: [{ ...findings[0], operationId: "getUser" }] };
    expect(parseSdkQualityReviewRun(imported).findings[0]?.operationId).toBe("getUser");
    const adversary = reviewRun(prepared, "adversary", "adversary-reviewer", "adversary-run-001", "adversary.docs-001");
    expect(() => validateSdkQualityReviews(prepared.bundleDir, imported, adversary, reviewExpectation(prepared))).toThrow(/outside the common set/);
  });

  it("replays path, line, snippet, and hash evidence", () => {
    const { prepared } = fixture();
    const critic = reviewRun(prepared, "critic", "critic-reviewer", "critic-run-001", "critic.naming-001");
    const finding = (critic.findings as Array<{ evidence: unknown[] }>)[0]!;
    expect(replaySdkQualityEvidence(prepared.bundleDir, finding.evidence[0])).toMatchObject({ lineStart: 1, lineEnd: 1 });
    const changed = { ...(finding.evidence[0] as Record<string, unknown>), snippet: "changed" };
    expect(() => replaySdkQualityEvidence(prepared.bundleDir, changed)).toThrow(/does not match/);
    expect(() => replaySdkQualityEvidence(prepared.bundleDir, { ...changed, path: "/tmp/source.ts" })).toThrow(/relative path/);
    expect(() => replaySdkQualityEvidence(prepared.bundleDir, { ...changed, path: "sources/a/../truth.json" })).toThrow(/traversal/);
  });

  it("rejects a bundle changed after deterministic preparation", () => {
    const { prepared } = fixture();
    const critic = reviewRun(prepared, "critic", "critic-reviewer", "critic-run-001", "critic.naming-001");
    const adversary = reviewRun(prepared, "adversary", "adversary-reviewer", "adversary-run-001", "adversary.docs-001");
    writeFileSync(join(prepared.bundleDir, "sources", "a", "op-001.txt"), "changed\n");
    expect(() => validateSdkQualityReviews(prepared.bundleDir, critic, adversary, reviewExpectation(prepared))).toThrow(/bundle changed/);
  });

  it("rejects patches, model decisions, changed trees, and dependent runs", () => {
    const { left, prepared } = fixture();
    const critic = reviewRun(prepared, "critic", "same-reviewer", "same-run-001", "critic.naming-001");
    const adversary = reviewRun(prepared, "adversary", "same-reviewer", "same-run-001", "adversary.docs-001");
    const dependentExpectation = {
      ...prepared,
      critic: { runId: "same-run-001", reviewerId: "same-reviewer" },
      adversary: { runId: "same-run-001", reviewerId: "same-reviewer" },
    };
    expect(() => validateSdkQualityReviews(prepared.bundleDir, critic, adversary, dependentExpectation)).toThrow(/independent run IDs/);
    const withDecision = { ...critic, accepted: true };
    expect(() => parseSdkQualityReviewRun(withDecision)).toThrow(/unknown fields: accepted/);
    const finding = (critic.findings as Array<Record<string, unknown>>)[0]!;
    const patched = { ...critic, findings: [{ ...finding, recommendation: "diff --git a/sdk.ts b/sdk.ts\n@@ -1 +1 @@" }] };
    expect(() => parseSdkQualityReviewRun(patched)).toThrow(/not a patch/);
    writeFileSync(join(left, "src", "extra.ts"), "export const changed = true;\n");
    const truth = JSON.parse(readFileSync(prepared.truthPath, "utf8")) as SdkQualityReviewTruth;
    expect(() => verifySdkQualityArtifactTrees(truth, left, dirname(left) === left ? left : join(dirname(left), "sold-right"), prepared.truthSha256)).toThrow(/changed after review/);
  });

  it("requires coordinator-assigned reviewer identities", () => {
    const { prepared } = fixture();
    const critic = reviewRun(prepared, "critic", "self-asserted-critic", "self-run-001", "critic.naming-001");
    const adversary = reviewRun(prepared, "adversary", "adversary-reviewer", "adversary-run-001", "adversary.docs-001");
    expect(() => validateSdkQualityReviews(prepared.bundleDir, critic, adversary, reviewExpectation(prepared))).toThrow(/not assigned by the coordinator/);
    expect(() => validateSdkQualityReviews(prepared.bundleDir, critic, adversary, {
      ...prepared,
      critic: undefined as never,
      adversary: { runId: "adversary-run-001", reviewerId: "adversary-reviewer" },
    })).toThrow(/not assigned by the coordinator/);
  });

  it("does not accept mutable truth.json as its own checkpoint", () => {
    const { left, right, prepared } = fixture();
    const truth = JSON.parse(readFileSync(prepared.truthPath, "utf8")) as SdkQualityReviewTruth;
    expect(() => verifySdkQualityArtifactTrees(truth, left, right, undefined as never)).toThrow(/independent expected truth/);
    truth.pairId = "tampered-pair";
    expect(() => verifySdkQualityArtifactTrees(truth, left, right, prepared.truthSha256)).toThrow(/independently supplied checkpoint/);
  });

  it("orders provenance paths by UTF-8 bytes instead of locale collation", () => {
    expect("é".localeCompare("e\u0301", "en")).toBe(0);
    expect(compareSdkQualityPathBytes("é", "e\u0301")).not.toBe(0);
    expect(compareSdkQualityPathBytes("é", "e\u0301")).toBe(Buffer.compare(Buffer.from("é"), Buffer.from("e\u0301")));
  });

  it("rejects secrets and symlinks before a bundle can be reviewed", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-sdk-quality-secret-"));
    const left = join(root, "left");
    const right = join(root, "right");
    mkdirSync(left);
    mkdirSync(right);
    writeFileSync(join(left, "client.ts"), 'const endpoint = "https://user:LockstepPassword@example.com";\n');
    writeFileSync(join(right, "client.ts"), "export const get = true;\n");
    const provenance = {
      format: 1,
      relation: "same-api",
      pairId: "secret-pair",
      snapshotDate: "2026-08-31",
      apiId: "secret-api",
      apiEvidence: { source: "local", sha256: sha256("api bytes") },
      left: { artifactId: "left-sdk", kind: "generated-sdk", language: "TypeScript", version: "1", source: "local", artifactSha256: hashSdkQualityTree(left) },
      right: { artifactId: "right-sdk", kind: "published-sdk", language: "TypeScript", version: "1", source: "local", artifactSha256: hashSdkQualityTree(right) },
      commonOperations: ["GET /v1/items"],
      limitations: [],
    };
    const options = {
      pairId: "secret-pair",
      provenance,
      provenanceAuthority: { sharedEvidence: "api bytes" },
      leftRoot: left,
      rightRoot: right,
      operations: [{
        operationId: "items.get",
        method: "GET" as const,
        path: "/v1/items",
        left: { path: "client.ts", lineStart: 1, lineEnd: 1, symbol: "get" },
        right: { path: "client.ts", lineStart: 1, lineEnd: 1, symbol: "get" },
      }],
      blindTokens: [],
      outDir: join(root, "out"),
    };
    expect(() => prepareSdkQualityReview(options)).toThrow(/secret-like/);
    expect(existsSync(options.outDir)).toBe(false);
    writeFileSync(join(left, "client.ts"), "export const get = true;\n");
    symlinkSync(join(left, "client.ts"), join(left, "alias.ts"));
    expect(() => prepareSdkQualityReview({ ...options, outDir: join(root, "out-2") })).toThrow(/symlink/);
  });

  it("rejects provenance that is not bound to the inspected artifact and spec bytes", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-sdk-quality-authority-"));
    const left = join(root, "left");
    const right = join(root, "right");
    mkdirSync(left);
    mkdirSync(right);
    writeFileSync(join(left, "client.py"), "def get(): pass\n");
    writeFileSync(join(right, "client.py"), "def get(): pass\n");
    const provenance = {
      format: 1,
      relation: "same-spec",
      pairId: "authority-pair",
      snapshotDate: "2026-08-31",
      left: { artifactId: "left-sdk", kind: "generated-sdk", language: "Python", version: "1", source: "left", artifactSha256: hashSdkQualityTree(left) },
      right: { artifactId: "right-sdk", kind: "published-sdk", language: "Python", version: "1", source: "right", artifactSha256: hashSdkQualityTree(right) },
      commonOperations: ["GET /v1/items"],
      limitations: [],
      spec: { source: "pinned", sha256: sha256("spec bytes") },
      leftSpecSha256: sha256("spec bytes"),
      rightSpecSha256: sha256("spec bytes"),
    };
    const options = {
      pairId: "authority-pair",
      provenance,
      provenanceAuthority: { sharedEvidence: "spec bytes" },
      leftRoot: left,
      rightRoot: right,
      operations: [{
        operationId: "items.get",
        method: "GET" as const,
        path: "/v1/items",
        left: { path: "client.py", lineStart: 1, lineEnd: 1, symbol: "get" },
        right: { path: "client.py", lineStart: 1, lineEnd: 1, symbol: "get" },
      }],
      blindTokens: [],
      outDir: join(root, "review"),
    };
    expect(() => prepareSdkQualityReview({
      ...options,
      provenanceAuthority: { ...options.provenanceAuthority, sharedEvidence: "different spec bytes" },
    })).toThrow(/shared spec SHA-256 differs from inspected bytes/);
    expect(existsSync(options.outDir)).toBe(false);
    provenance.left.artifactSha256 = "f".repeat(64);
    expect(() => prepareSdkQualityReview(options)).toThrow(/left artifact SHA-256 differs from inspected tree bytes/);
  });

  it("rejects realpath aliases and symlinked output ancestors before writing into sold trees", () => {
    const { root, left, right } = fixture();
    const leftAlias = join(root, "left-alias");
    symlinkSync(left, leftAlias);
    const base = {
      pairId: "alias-pair",
      provenance: {
        format: 1,
        relation: "same-api",
        pairId: "alias-pair",
        snapshotDate: "2026-08-31",
        apiId: "alias-api",
        apiEvidence: { source: "pinned", sha256: sha256("api") },
        left: { artifactId: "left-sdk", kind: "generated-sdk", language: "TypeScript", version: "1", source: "left", artifactSha256: hashSdkQualityTree(left) },
        right: { artifactId: "right-sdk", kind: "published-sdk", language: "TypeScript", version: "1", source: "right", artifactSha256: hashSdkQualityTree(right) },
        commonOperations: ["GET /v1/widgets/{p}"],
        limitations: [],
      },
      provenanceAuthority: { sharedEvidence: "api" },
      leftRoot: left,
      rightRoot: right,
      operations: [{
        operationId: "widgets.get",
        method: "GET" as const,
        path: "/v1/widgets/{id}",
        left: { path: "src/widgets.ts", lineStart: 1, lineEnd: 5, symbol: "get" },
        right: { path: "lib/widgets.ts", lineStart: 1, lineEnd: 5, symbol: "retrieve" },
      }],
      blindTokens: [],
    };
    expect(() => prepareSdkQualityReview({ ...base, rightRoot: join(left, "..", "sold-left"), outDir: join(root, "same-root-out") })).toThrow(/resolve to separate/);
    expect(() => prepareSdkQualityReview({ ...base, leftRoot: leftAlias, outDir: join(root, "alias-root-out") })).toThrow(/symlink path components/);
    expect(() => prepareSdkQualityReview({ ...base, outDir: join(leftAlias, "review-output") })).toThrow(/symlink path components/);
    expect(existsSync(join(left, "review-output"))).toBe(false);
  });
});

describe("SDK quality provenance", () => {
  it("cannot conflate same-api evidence with a same-spec claim", () => {
    const base = {
      format: 1,
      relation: "same-spec",
      pairId: "same-spec-pair",
      snapshotDate: "2026-08-31",
      left: { artifactId: "left-sdk", kind: "generated-sdk", language: "Python", version: "1", source: "left", artifactSha256: "a".repeat(64) },
      right: { artifactId: "right-sdk", kind: "published-sdk", language: "Python", version: "1", source: "right", artifactSha256: "b".repeat(64) },
      commonOperations: ["GET /v1/items"],
      limitations: [],
      spec: { source: "pinned", sha256: "c".repeat(64) },
      leftSpecSha256: "c".repeat(64),
      rightSpecSha256: "d".repeat(64),
    };
    expect(() => parseSdkQualityPairProvenance(base)).toThrow(/cannot claim same-spec/);
    expect(() => parseSdkQualityPairProvenance({
      ...base,
      relation: "same-api",
      apiId: "items-api",
      apiEvidence: { source: "pinned", sha256: "c".repeat(64) },
    })).toThrow(/unknown fields/);
  });

  it("parses the tracked pinned same-spec pair", () => {
    const raw = JSON.parse(readFileSync(resolve("experiments/sdk-quality/supermemory-python-3.59.0/provenance.json"), "utf8"));
    const provenance = parseSdkQualityPairProvenance(raw);
    expect(provenance.relation).toBe("same-spec");
    expect(provenance.commonOperations).toHaveLength(25);
    expect(provenance.limitations.join(" ")).toMatch(/not a claim/i);
  });
});
