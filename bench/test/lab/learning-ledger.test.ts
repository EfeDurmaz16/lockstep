import { mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256Bytes, sha256Canonical } from "../../../src/corpus-registry.js";
import {
  LEARNING_PROTOCOL,
  hashLearningBlindBundle,
  learningCaseSetSha256,
  learningScoreExitCode,
  scoreLearningCampaign,
  type LearningCampaign,
  type LearningCase,
  type LearningObservation,
  type LearningObservationRow,
  type LearningProducerRun,
  type LearningReason,
  type LearningRunnerAttribution,
  type LearningValidatorRun,
} from "../../lab/learning-ledger.js";

function write(root: string, path: string, text: string): { path: string; bytes: number; sha256: string } {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  const bytes = readFileSync(full);
  return { path, bytes: bytes.byteLength, sha256: sha256Bytes(bytes) };
}

function reason(observation: LearningObservation, suffix: string): LearningReason {
  if (observation === "finding") return "wire-mismatch";
  if (observation === "no-finding") return "clean-agreement";
  return suffix === "oracle" ? "oracle-unavailable" : "harness-failure";
}

function observation(
  root: string,
  prefix: string,
  caseId: string,
  value: LearningObservation,
  suffix = "evidence",
): LearningObservationRow {
  return {
    caseId,
    observation: value,
    reason: reason(value, suffix),
    findingIds: value === "finding" ? [`${caseId}.finding`] : [],
    evidence: [write(root, `${prefix}/${caseId}.json`, `${caseId}:${value}:${suffix}\n`)],
  };
}

function runner(root: string, role: "producer" | "validator"): LearningRunnerAttribution {
  return {
    gitCommit: role === "producer" ? "a".repeat(40) : "b".repeat(40),
    clean: true,
    authority: "local-self-attested",
    runtime: { name: "codex-agent", version: "gpt-5.6-sol", platform: "darwin", arch: "arm64" },
    implementation: [write(root, `runners/${role}.txt`, `${role} measurement protocol\n`)],
  };
}

interface Fixture {
  root: string;
  bundle: string;
  campaign: LearningCampaign;
  producer: LearningProducerRun;
  validator: LearningValidatorRun;
}

function fixture(includeInconclusive = true): Fixture {
  const root = mkdtempSync(join(tmpdir(), "lockstep-learning-"));
  const bundle = join(root, "blind");
  mkdirSync(bundle);
  const definitions = [
    ["case-found", "finding", "finding"],
    ["case-missed", "no-finding", "finding"],
    ["case-false-positive", "finding", "no-finding"],
    ["case-clean", "no-finding", "no-finding"],
    ...(includeInconclusive ? [["case-unscored", "inconclusive", "no-finding"]] : []),
  ] as Array<[string, LearningObservation, LearningObservation]>;
  const cases: LearningCase[] = definitions.map(([caseId]) => ({
    caseId,
    relation: "published-sdk-vs-http",
    assertion: `Published client behavior for ${caseId} agrees with live HTTP.`,
    operationRef: "GET /v1/widgets/{id}",
    inputs: [write(root, `inputs/${caseId}.json`, `${caseId}:input\n`)],
  }));
  const caseSetSha256 = learningCaseSetSha256(cases);
  const validatorCases = definitions.map(([caseId, , value]) => ({
    caseId,
    observation: value,
    reason: reason(value, "evidence"),
    findingIds: value === "finding" ? [`${caseId}.finding`] : [],
    evidence: [write(bundle, `evidence/${caseId}.json`, `${caseId}:raw-request-response-trace\n`)],
  }));
  write(bundle, "manifest.json", `${JSON.stringify({
    format: 1,
    protocol: LEARNING_PROTOCOL,
    campaignId: "public-sdk-campaign-001",
    caseSetSha256,
    producerObservationsExcluded: true,
    cases: cases.map(({ caseId, relation, assertion, operationRef }) => ({
      caseId,
      relation,
      assertion,
      operationRef,
      evidence: validatorCases.find((item) => item.caseId === caseId)!.evidence,
    })),
  })}\n`);
  const blindBundleSha256 = hashLearningBlindBundle(bundle);
  const producerRunner = runner(root, "producer");
  const validatorRunner = runner(root, "validator");
  const campaign: LearningCampaign = {
    format: 1,
    protocol: LEARNING_PROTOCOL,
    campaignId: "public-sdk-campaign-001",
    coordinatorId: "coordinator-agent-001",
    caseSetSha256,
    blindBundleSha256,
    producer: { runId: "producer-run-001", actorId: "producer-agent-001", runnerSha256: sha256Canonical(producerRunner) },
    validator: { runId: "validator-run-001", actorId: "validator-agent-001", runnerSha256: sha256Canonical(validatorRunner) },
    cases,
  };
  const producer: LearningProducerRun = {
    format: 1,
    protocol: LEARNING_PROTOCOL,
    campaignId: campaign.campaignId,
    caseSetSha256,
    runId: campaign.producer.runId,
    actorId: campaign.producer.actorId,
    role: "producer",
    authority: "measurement-only",
    credentialMode: "none",
    externalWrites: false,
    proposalOnly: true,
    runner: producerRunner,
    cases: definitions.map(([caseId, value]) => observation(root, "producer", caseId, value)),
  };
  const validator: LearningValidatorRun = {
    format: 1,
    protocol: LEARNING_PROTOCOL,
    campaignId: campaign.campaignId,
    caseSetSha256,
    runId: campaign.validator.runId,
    actorId: campaign.validator.actorId,
    role: "validator",
    authority: "measurement-only",
    credentialMode: "none",
    externalWrites: false,
    proposalOnly: true,
    runner: validatorRunner,
    blindBundleSha256,
    cases: validatorCases,
  };
  return { root, bundle, campaign, producer, validator };
}

function score(item: Fixture) {
  return scoreLearningCampaign(item.campaign, item.producer, item.validator, {
    sourceRoot: item.root,
    blindBundleRoot: item.bundle,
  });
}

function refreezeBundle(item: Fixture): void {
  const digest = hashLearningBlindBundle(item.bundle);
  item.campaign.blindBundleSha256 = digest;
  item.validator.blindBundleSha256 = digest;
}

describe("self-learning campaign evidence ledger", () => {
  it("classifies detector results against an independent blind validator", () => {
    const item = fixture();
    const report = score(item);
    expect(report.counts).toEqual({
      total: 5,
      found: 1,
      missed: 1,
      "false-positive": 1,
      "clean-control": 1,
      unscored: 1,
    });
    expect(report.integrity).toEqual({ verdict: "fail", reasons: ["case-unscored: inconclusive observation"] });
    expect(report.promotion).toEqual({
      authority: "none",
      verdict: "not-applicable",
      reasons: ["measurement evidence cannot promote generator changes"],
    });
    expect(learningScoreExitCode(report)).toBe(1);
  });

  it("is byte-stable under case and observation input reordering", () => {
    const item = fixture(false);
    const first = score(item);
    const reordered = {
      ...item,
      campaign: { ...item.campaign, cases: [...item.campaign.cases].reverse() },
      producer: { ...item.producer, cases: [...item.producer.cases].reverse() },
      validator: { ...item.validator, cases: [...item.validator.cases].reverse() },
    };
    const second = score(reordered);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.integrity.verdict).toBe("pass");
    expect(learningScoreExitCode(first)).toBe(0);
  });

  it("binds the exact campaign case set and every scored evidence run", () => {
    const item = fixture(false);
    const first = score(item);
    const changedCampaign = { ...item.campaign, cases: item.campaign.cases.map((entry, index) => index ? entry : { ...entry, assertion: `${entry.assertion} Changed.` }) };
    expect(() => scoreLearningCampaign(changedCampaign, item.producer, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/caseSetSha256/);

    const producerEvidence = item.producer.cases[0]!.evidence[0]!;
    writeFileSync(join(item.root, producerEvidence.path), "changed producer evidence\n");
    producerEvidence.bytes = readFileSync(join(item.root, producerEvidence.path)).byteLength;
    producerEvidence.sha256 = sha256Bytes(readFileSync(join(item.root, producerEvidence.path)));
    const second = score(item);
    expect(second.producerRunSha256).not.toBe(first.producerRunSha256);
    expect(second.reportId).not.toBe(first.reportId);

    const validatorChanged = fixture(false);
    const beforeValidator = score(validatorChanged);
    const validatorEvidence = validatorChanged.validator.cases[0]!.evidence[0]!;
    const changed = write(validatorChanged.bundle, validatorEvidence.path, "changed raw request and response trace\n");
    validatorChanged.validator.cases[0]!.evidence = [changed];
    const manifestPath = join(validatorChanged.bundle, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { cases: Array<{ caseId: string; evidence: typeof validatorChanged.validator.cases[0]["evidence"] }> };
    manifest.cases.find((entry) => entry.caseId === validatorChanged.validator.cases[0]!.caseId)!.evidence = [changed];
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    refreezeBundle(validatorChanged);
    const afterValidator = score(validatorChanged);
    expect(afterValidator.validatorRunSha256).not.toBe(beforeValidator.validatorRunSha256);
    expect(afterValidator.reportId).not.toBe(beforeValidator.reportId);
  });

  it("requires the exact case union with no duplicate or foreign ids", () => {
    const item = fixture(false);
    const missing = { ...item.producer, cases: item.producer.cases.slice(1) };
    expect(() => scoreLearningCampaign(item.campaign, missing, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/exact campaign case set/);
    const duplicate = { ...item.producer, cases: [...item.producer.cases, item.producer.cases[0]] };
    expect(() => scoreLearningCampaign(item.campaign, duplicate, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/duplicate/);
    const foreign = { ...item.producer, cases: item.producer.cases.map((entry, index) => index ? entry : { ...entry, caseId: "foreign-case" }) };
    expect(() => scoreLearningCampaign(item.campaign, foreign, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/exact campaign case set/);
  });

  it("fails closed on path traversal, byte drift, digest drift, and symlinks", () => {
    const traversal = fixture(false);
    traversal.campaign.cases[0]!.inputs[0]!.path = "../outside.json";
    traversal.campaign.caseSetSha256 = learningCaseSetSha256(traversal.campaign.cases);
    expect(() => score(traversal)).toThrow(/relative POSIX path/);

    const bytes = fixture(false);
    bytes.producer.cases[0]!.evidence[0]!.bytes += 1;
    expect(() => score(bytes)).toThrow(/byte count/);

    const digest = fixture(false);
    digest.producer.cases[0]!.evidence[0]!.sha256 = "f".repeat(64);
    expect(() => score(digest)).toThrow(/SHA-256/);

    const linked = fixture(false);
    const target = join(linked.root, "target.json");
    writeFileSync(target, "target\n");
    const evidence = linked.producer.cases[0]!.evidence[0]!;
    const link = join(linked.root, evidence.path);
    writeFileSync(link, "remove me\n");
    unlinkSync(link);
    symlinkSync(target, link);
    expect(() => score(linked)).toThrow(/symlink/);

    const linkedBundle = fixture(false);
    const bundleAlias = join(linkedBundle.root, "blind-alias");
    symlinkSync(linkedBundle.bundle, bundleAlias);
    expect(() => scoreLearningCampaign(linkedBundle.campaign, linkedBundle.producer, linkedBundle.validator, {
      sourceRoot: linkedBundle.root,
      blindBundleRoot: bundleAlias,
    })).toThrow(/root must not be a symlink/);
  });

  it("enforces coordinator-assigned independent identities", () => {
    const item = fixture(false);
    const reused = { ...item.campaign, validator: { ...item.campaign.validator, actorId: item.campaign.producer.actorId } };
    expect(() => scoreLearningCampaign(reused, item.producer, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/identities must be distinct/);
    const reusedRunner = {
      ...item.campaign,
      validator: { ...item.campaign.validator, runnerSha256: item.campaign.producer.runnerSha256 },
    };
    expect(() => scoreLearningCampaign(reusedRunner, item.producer, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/runner identities must be distinct/);
    const impersonated = { ...item.validator, actorId: "different-validator-agent" };
    expect(() => scoreLearningCampaign(item.campaign, item.producer, impersonated, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/coordinator assignment/);
    const wrongCaseSet = { ...item.producer, caseSetSha256: "f".repeat(64) };
    expect(() => scoreLearningCampaign(item.campaign, wrongCaseSet, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/different campaign case set/);
  });

  it("binds validator evidence to the frozen blind bundle", () => {
    const item = fixture(false);
    writeFileSync(join(item.bundle, "new-file.txt"), "post-freeze change\n");
    expect(() => score(item)).toThrow(/blind bundle SHA-256/);

    const outside = fixture(false);
    outside.validator.cases[0]!.evidence = [outside.producer.cases[0]!.evidence[0]!];
    expect(() => score(outside)).toThrow(/does not cite its exact blind evidence/);

    const manifestMismatch = fixture(false);
    const manifestPath = join(manifestMismatch.bundle, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { cases: Array<{ assertion: string }> };
    manifest.cases[0]!.assertion = "Changed only inside the blind manifest.";
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    const changedBundleSha256 = hashLearningBlindBundle(manifestMismatch.bundle);
    manifestMismatch.campaign.blindBundleSha256 = changedBundleSha256;
    manifestMismatch.validator.blindBundleSha256 = changedBundleSha256;
    expect(() => score(manifestMismatch)).toThrow(/does not match the exact campaign cases/);

    const extra = fixture(false);
    write(extra.bundle, "producer-observations.json", "producer result must stay outside the blind bundle\n");
    refreezeBundle(extra);
    expect(() => score(extra)).toThrow(/not the exact manifest evidence union/);
  });

  it("leaves root-cause disagreements unscored", () => {
    const item = fixture(false);
    item.producer.cases[0]!.reason = "operation-omitted";
    const report = score(item);
    expect(report.counts.unscored).toBe(1);
    expect(report.cases.find((entry) => entry.caseId === item.producer.cases[0]!.caseId)).toMatchObject({
      classification: "unscored",
      reason: "wire-mismatch",
    });
    expect(report.integrity.reasons).toEqual([`${item.producer.cases[0]!.caseId}: producer and validator disagree on reason`]);
  });

  it("rejects authority, credential, external-write, and semantic reason drift", () => {
    const item = fixture(false);
    expect(() => scoreLearningCampaign(item.campaign, { ...item.producer, credentialMode: "ambient" }, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/credentialMode/);
    expect(() => scoreLearningCampaign(item.campaign, { ...item.producer, externalWrites: true }, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/externalWrites/);
    const invalidReason = {
      ...item.producer,
      cases: item.producer.cases.map((entry, index) => index ? entry : { ...entry, reason: "clean-agreement" }),
    };
    expect(() => scoreLearningCampaign(item.campaign, invalidReason, item.validator, {
      sourceRoot: item.root,
      blindBundleRoot: item.bundle,
    })).toThrow(/incompatible/);

    const runnerDrift = fixture(false);
    runnerDrift.producer.runner.runtime.version = "changed-runtime";
    expect(() => score(runnerDrift)).toThrow(/runner does not match the coordinator assignment/);

    const secret = fixture(false);
    const evidence = secret.producer.cases[0]!.evidence[0]!;
    secret.producer.cases[0]!.evidence = [write(secret.root, evidence.path, "Authorization: Bearer sk-not-a-real-but-secret-shaped-value\n")];
    expect(() => score(secret)).toThrow(/credential-like material/);

    for (const line of [
      "X-API-Key: live_secret_1234567890",
      "Authorization: Token live_secret_1234567890",
      "Cookie: session=live_secret_1234567890",
    ]) {
      const variant = fixture(false);
      const target = variant.producer.cases[0]!.evidence[0]!;
      variant.producer.cases[0]!.evidence = [write(variant.root, target.path, `${line}\n`)];
      expect(() => score(variant), line).toThrow(/credential-like material/);
    }
    const redacted = fixture(false);
    const redactedTarget = redacted.producer.cases[0]!.evidence[0]!;
    redacted.producer.cases[0]!.evidence = [write(redacted.root, redactedTarget.path, [
      "Authorization: Bearer <redacted>",
      "X-API-Key: your-api-key",
      "Cookie: session=redacted",
      "",
    ].join("\n"))];
    expect(() => score(redacted)).not.toThrow();
  });

  it("rejects credentials in structured JSON evidence without rejecting placeholders", () => {
    for (const body of [
      { request: { headers: { authorization: "Bearer live_secret_1234567890" } } },
      { request: { headers: { cookie: "session=live_secret_1234567890" } } },
      { request: { headers: [{ name: "X-API-Key", value: "live_secret_1234567890" }] } },
      { log: { entries: [{ request: { headers: [{ name: "Authorization", value: "Bearer live_secret_1234567890" }] } }] } },
      { request: { cookies: [{ name: "session", value: "live_secret_1234567890" }] } },
    ]) {
      const secret = fixture(false);
      const target = secret.producer.cases[0]!.evidence[0]!;
      secret.producer.cases[0]!.evidence = [write(secret.root, target.path, `${JSON.stringify(body)}\n`)];
      expect(() => score(secret), JSON.stringify(body)).toThrow(/credential-like material/);
    }

    const safe = fixture(false);
    const target = safe.producer.cases[0]!.evidence[0]!;
    safe.producer.cases[0]!.evidence = [write(safe.root, target.path, `${JSON.stringify({
      request: {
        headers: [
          { name: "Authorization", value: "Bearer <redacted>" },
          { name: "X-API-Key", value: "your-api-key" },
        ],
        cookies: [{ name: "session", value: "redacted" }],
      },
    })}\n`)];
    expect(() => score(safe)).not.toThrow();
  });

  it("catches credential keys that a word boundary would skip", () => {
    for (const line of [
      "PROXY_AUTHORIZATION=Bearer live_secret_1234567890",
      "HTTP_COOKIE: session=live_secret_1234567890",
      `${JSON.stringify({ env: { http_authorization: "Bearer live_secret_1234567890" } })}`,
    ]) {
      const variant = fixture(false);
      const target = variant.producer.cases[0]!.evidence[0]!;
      variant.producer.cases[0]!.evidence = [write(variant.root, target.path, `${line}\n`)];
      expect(() => score(variant), line).toThrow(/credential-like material/);
    }
  });

  it("scans campaign inputs, runner implementation, and the blind manifest", () => {
    const inputs = fixture(false);
    const input = inputs.campaign.cases[0]!.inputs[0]!;
    inputs.campaign.cases[0]!.inputs = [write(inputs.root, input.path, "Authorization: Bearer live_secret_1234567890\n")];
    inputs.campaign.caseSetSha256 = learningCaseSetSha256(inputs.campaign.cases);
    inputs.producer.caseSetSha256 = inputs.campaign.caseSetSha256;
    inputs.validator.caseSetSha256 = inputs.campaign.caseSetSha256;
    expect(() => score(inputs)).toThrow(/credential-like material/);

    const implementation = fixture(false);
    const runnerFile = implementation.producer.runner.implementation[0]!;
    implementation.producer.runner.implementation = [
      write(implementation.root, runnerFile.path, "X-API-Key: live_secret_1234567890\n"),
    ];
    implementation.campaign.producer.runnerSha256 = sha256Canonical(implementation.producer.runner);
    expect(() => score(implementation)).toThrow(/credential-like material/);

    const blind = fixture(false);
    const manifestPath = join(blind.bundle, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { cases: Array<{ assertion: string }> };
    manifest.cases[0]!.assertion = "Replayed with Authorization: Bearer live_secret_1234567890";
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    refreezeBundle(blind);
    expect(() => score(blind)).toThrow(/credential-like material/);
  });

  it("leaves findings that cite different findingIds unscored", () => {
    const item = fixture(false);
    expect(score(item).counts.found).toBe(1);
    item.producer.cases.find((entry) => entry.caseId === "case-found")!.findingIds = ["case-found.other-finding"];
    const report = score(item);
    expect(report.counts).toMatchObject({ found: 0, unscored: 1 });
    expect(report.integrity).toEqual({
      verdict: "fail",
      reasons: ["case-found: producer and validator cite different findings"],
    });
    expect(learningScoreExitCode(report)).toBe(1);
  });

  it("does not write files while scoring", () => {
    const item = fixture(false);
    const beforeSource = readdirSync(item.root, { recursive: true }).map(String).sort();
    const beforeBundle = readdirSync(item.bundle, { recursive: true }).map(String).sort();
    score(item);
    expect(readdirSync(item.root, { recursive: true }).map(String).sort()).toEqual(beforeSource);
    expect(readdirSync(item.bundle, { recursive: true }).map(String).sort()).toEqual(beforeBundle);
  });
});
