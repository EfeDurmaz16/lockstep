import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SDK_QUALITY_PROTOCOL,
  SDK_QUALITY_REVIEW_AXES,
  parseSdkQualityPairProvenance,
  parseSdkQualityReviewRun,
} from "../src/sdk-quality-schema.js";
import {
  hashSdkQualityTree,
  prepareSdkQualityReview,
  replaySdkQualityEvidence,
  sdkQualityAssignment,
  validateSdkQualityHumanDecision,
  validateSdkQualityReviews,
  verifySdkQualityArtifactTrees,
  type PreparedSdkQualityReview,
  type SdkQualityReviewTruth,
} from "../src/sdk-quality-review.js";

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
  const provenance = {
    format: 1,
    relation: "same-api",
    pairId: "widgets-ts-1",
    snapshotDate: "2026-08-31",
    apiId: "widgets-api",
    apiEvidence: { source: "https://example.invalid/widgets-openapi.json", sha256: "a".repeat(64) },
    left: {
      artifactId: "lockstep-widgets",
      kind: "generated-sdk",
      language: "TypeScript",
      version: "1.0.0",
      source: "local immutable artifact",
      artifactSha256: "b".repeat(64),
    },
    right: {
      artifactId: "stainless-widgets",
      kind: "published-sdk",
      language: "TypeScript",
      version: "1.0.0",
      source: "published package",
      artifactSha256: "c".repeat(64),
    },
    commonOperations: ["GET /v1/widgets/{p}"],
    limitations: ["Source comparison only. No live HTTP result."],
  };
  const prepared = prepareSdkQualityReview({
    pairId: "widgets-ts-1",
    provenance,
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
    verifySdkQualityArtifactTrees(truth, left, right);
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
    const reviews = validateSdkQualityReviews(prepared.bundleDir, critic, adversary, prepared);
    expect(reviews.findings).toBe(2);
    const decision = validateSdkQualityHumanDecision({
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
    }, reviews, "maintainer@example.com");
    expect(decision.authority).toBe("human");
    expect(() => validateSdkQualityHumanDecision({ ...decision, decidedBy: "critic-reviewer" }, reviews, "maintainer@example.com")).toThrow(/cannot accept its own findings/);
    expect(() => validateSdkQualityHumanDecision({ ...decision, decidedBy: "other@example.com" }, reviews, "maintainer@example.com")).toThrow(/configured authority/);
  });

  it("accepts camelCase OpenAPI references in the schema but not outside the prepared bundle set", () => {
    const { prepared } = fixture();
    const critic = reviewRun(prepared, "critic", "critic-reviewer", "critic-run-001", "critic.naming-001");
    const findings = critic.findings as Array<Record<string, unknown>>;
    const imported = { ...critic, findings: [{ ...findings[0], operationId: "getUser" }] };
    expect(parseSdkQualityReviewRun(imported).findings[0]?.operationId).toBe("getUser");
    const adversary = reviewRun(prepared, "adversary", "adversary-reviewer", "adversary-run-001", "adversary.docs-001");
    expect(() => validateSdkQualityReviews(prepared.bundleDir, imported, adversary, prepared)).toThrow(/outside the common set/);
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
    expect(() => validateSdkQualityReviews(prepared.bundleDir, critic, adversary, prepared)).toThrow(/bundle changed/);
  });

  it("rejects patches, model decisions, changed trees, and dependent runs", () => {
    const { left, prepared } = fixture();
    const critic = reviewRun(prepared, "critic", "same-reviewer", "same-run-001", "critic.naming-001");
    const adversary = reviewRun(prepared, "adversary", "same-reviewer", "same-run-001", "adversary.docs-001");
    expect(() => validateSdkQualityReviews(prepared.bundleDir, critic, adversary, prepared)).toThrow(/independent run IDs/);
    const withDecision = { ...critic, accepted: true };
    expect(() => parseSdkQualityReviewRun(withDecision)).toThrow(/unknown fields: accepted/);
    const finding = (critic.findings as Array<Record<string, unknown>>)[0]!;
    const patched = { ...critic, findings: [{ ...finding, recommendation: "diff --git a/sdk.ts b/sdk.ts\n@@ -1 +1 @@" }] };
    expect(() => parseSdkQualityReviewRun(patched)).toThrow(/not a patch/);
    writeFileSync(join(left, "src", "extra.ts"), "export const changed = true;\n");
    const truth = JSON.parse(readFileSync(prepared.truthPath, "utf8")) as SdkQualityReviewTruth;
    expect(() => verifySdkQualityArtifactTrees(truth, left, dirname(left) === left ? left : join(dirname(left), "sold-right"))).toThrow(/changed after review/);
  });

  it("rejects secrets and symlinks before a bundle can be reviewed", () => {
    const root = mkdtempSync(join(tmpdir(), "lockstep-sdk-quality-secret-"));
    const left = join(root, "left");
    const right = join(root, "right");
    mkdirSync(left);
    mkdirSync(right);
    writeFileSync(join(left, "client.ts"), 'const api_key = "sk_live_12345678901234567890";\n');
    writeFileSync(join(right, "client.ts"), "export const get = true;\n");
    const provenance = {
      format: 1,
      relation: "same-api",
      pairId: "secret-pair",
      snapshotDate: "2026-08-31",
      apiId: "secret-api",
      apiEvidence: { source: "local", sha256: "a".repeat(64) },
      left: { artifactId: "left-sdk", kind: "generated-sdk", language: "TypeScript", version: "1", source: "local", artifactSha256: "b".repeat(64) },
      right: { artifactId: "right-sdk", kind: "published-sdk", language: "TypeScript", version: "1", source: "local", artifactSha256: "c".repeat(64) },
      commonOperations: ["GET /v1/items"],
      limitations: [],
    };
    const options = {
      pairId: "secret-pair",
      provenance,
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
    writeFileSync(join(left, "client.ts"), "export const get = true;\n");
    symlinkSync(join(left, "client.ts"), join(left, "alias.ts"));
    expect(() => prepareSdkQualityReview({ ...options, outDir: join(root, "out-2") })).toThrow(/symlink/);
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
