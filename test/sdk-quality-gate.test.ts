import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ARTIFACT_CHECK_IDS, type ArtifactProofReport } from "../src/artifact-proof.js";
import { generateSurfaces } from "../src/generate.js";
import {
  SDK_QUALITY_CHECK_IDS,
  SDK_QUALITY_ARTIFACT_CHECK_IDS,
  captureSdkQualityGolden,
  formatSdkQualityReport,
  runSdkQualityGate,
  type SdkQualityGolden,
  type SdkQualityRegistry,
  type SdkSurfaceValidator,
} from "../src/sdk-quality-gate.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SPEC = `openapi: 3.1.0
info:
  title: Quality Fixture
  version: 1.2.3
servers:
  - url: https://quality.example.test
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses:
        "200":
          description: Widgets
          content:
            application/json:
              schema:
                type: array
                items:
                  type: string
`;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(",")}}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const surfaceValidator: SdkSurfaceValidator = ({ api }) => ({
  ok: true,
  checkIds: ["surface.files.present", "surface.manifest.equals-ir", "surface.operations.unique"],
  evidence: `${api.source.operationCount} operation identities agree with the generated surface manifest`,
});

function passingArtifactProof(outputDir: string): ArtifactProofReport {
  const release = JSON.parse(readFileSync(join(outputDir, "release-manifest.json"), "utf8")) as {
    version: string;
    npm: { name: string };
    python: { distribution: string };
  };
  return {
    format: 1,
    ok: true,
    package: { npm: release.npm.name, pypi: release.python.distribution, version: release.version },
    checks: ARTIFACT_CHECK_IDS.map((id) => ({ id, status: "passed", evidence: `fixture replay ${id}` })),
  };
}

function fixtureRepo(): { root: string; registryPath: string; goldenPath: string } {
  const root = mkdtempSync(join(tmpdir(), "lockstep-quality-gate-test-"));
  roots.push(root);
  mkdirSync(join(root, "examples", "demo"), { recursive: true });
  mkdirSync(join(root, "test", "fixtures", "quality"), { recursive: true });
  writeFileSync(join(root, "examples", "demo", "openapi.yaml"), SPEC);
  const registry: SdkQualityRegistry = {
    format: 1,
    scope: "generated-kit-entrypoints",
    kits: [{ id: "example.demo", input: "examples/demo/openapi.yaml", config: null, lock: null }],
  };
  const registryPath = "test/fixtures/quality/kits.json";
  const goldenPath = "test/fixtures/quality/golden.json";
  writeFileSync(join(root, registryPath), `${JSON.stringify(registry, null, 2)}\n`);
  const golden = captureSdkQualityGolden(root, registryPath, surfaceValidator, passingArtifactProof);
  writeFileSync(join(root, goldenPath), `${JSON.stringify(golden, null, 2)}\n`);
  return { root, registryPath, goldenPath };
}

function readGolden(root: string, goldenPath: string): SdkQualityGolden {
  return JSON.parse(readFileSync(join(root, goldenPath), "utf8")) as SdkQualityGolden;
}

function writeGolden(root: string, goldenPath: string, golden: SdkQualityGolden): void {
  writeFileSync(join(root, goldenPath), `${JSON.stringify(golden, null, 2)}\n`);
}

describe("deterministic all-kit SDK quality gate", () => {
  it("replays a complete hash-bound fixture and records every unchanged stable row", () => {
    const fixture = fixtureRepo();
    const report = runSdkQualityGate(fixture.root, {
      registryPath: fixture.registryPath,
      goldenPath: fixture.goldenPath,
      mode: "fixture",
    });

    expect(report.ok).toBe(true);
    expect(SDK_QUALITY_ARTIFACT_CHECK_IDS).toBe(ARTIFACT_CHECK_IDS);
    expect(report.corpus).toMatchObject({ unchangedIds: ["example.demo"], addedIds: [], removedIds: [] });
    expect(report.kits[0]?.checks.map((check) => check.id)).toEqual(SDK_QUALITY_CHECK_IDS);
    expect(report.kits[0]?.checks.every((check) => check.status === "passed")).toBe(true);
    expect(report.kits[0]?.fileCount).toBeGreaterThan(30);
    expect(formatSdkQualityReport(report)).toContain("1 unchanged, 0 added, 0 removed");
  });

  it("fails nondeterminism while retaining the complete stable check row set", () => {
    const fixture = fixtureRepo();
    let generation = 0;
    const report = runSdkQualityGate(fixture.root, {
      registryPath: fixture.registryPath,
      goldenPath: fixture.goldenPath,
      generator: (api, options) => {
        const result = generateSurfaces(api, options);
        generation += 1;
        if (generation % 2 === 0) result.files["nondeterministic.txt"] = `${generation}\n`;
        return result;
      },
    });

    expect(report.ok).toBe(false);
    expect(report.kits[0]?.checks.map((check) => check.id)).toEqual(SDK_QUALITY_CHECK_IDS);
    expect(report.kits[0]?.checks.find((check) => check.id === "tree.deterministic")).toMatchObject({ status: "failed" });
    expect(report.kits[0]?.checks.find((check) => check.id === "tree.deterministic")?.evidence).toContain("nondeterministic output");
  });

  it("names added, deleted, and mutated generated files against the golden tree", () => {
    const fixture = fixtureRepo();
    const golden = readGolden(fixture.root, fixture.goldenPath);
    const kit = golden.kits[0]!;
    const sdk = kit.files.find((file) => file.path === "sdk.ts")!;
    sdk.sha256 = "a".repeat(64);
    kit.files = kit.files.filter((file) => file.path !== "README.md");
    kit.files.push({ path: "deleted-by-generator.txt", bytes: 1, sha256: "b".repeat(64) });
    kit.files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    writeGolden(fixture.root, fixture.goldenPath, golden);

    const report = runSdkQualityGate(fixture.root, fixture);
    const evidence = report.kits[0]?.checks.find((check) => check.id === "golden.files")?.evidence ?? "";
    expect(report.ok).toBe(false);
    expect(evidence).toContain("added 1 (README.md)");
    expect(evidence).toContain("deleted 1 (deleted-by-generator.txt)");
    expect(evidence).toContain("mutated 1 (sdk.ts)");
  });

  it("reports removed corpus IDs without losing unchanged IDs", () => {
    const fixture = fixtureRepo();
    const golden = readGolden(fixture.root, fixture.goldenPath);
    golden.kits.push({ ...structuredClone(golden.kits[0]!), id: "example.removed" });
    golden.kits.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    writeGolden(fixture.root, fixture.goldenPath, golden);

    const report = runSdkQualityGate(fixture.root, fixture);
    expect(report.ok).toBe(false);
    expect(report.corpus.unchangedIds).toEqual(["example.demo"]);
    expect(report.corpus.removedIds).toEqual(["example.removed"]);
    expect(report.checks.find((check) => check.id === "corpus.ids")).toMatchObject({ status: "failed" });
  });

  it("rejects a missing or decreased artifact-proof ID set", () => {
    const fixture = fixtureRepo();
    const golden = readGolden(fixture.root, fixture.goldenPath);
    const proof = golden.kits[0]!.artifactProof;
    proof.report.checks = proof.report.checks.slice(1);
    proof.proofSha256 = sha256(canonicalJson({ artifactManifestSha256: proof.artifactManifestSha256, report: proof.report }));
    writeGolden(fixture.root, fixture.goldenPath, golden);

    const report = runSdkQualityGate(fixture.root, fixture);
    const cold = report.kits[0]?.checks.find((check) => check.id === "cold.proof");
    expect(report.ok).toBe(false);
    expect(cold).toMatchObject({ status: "failed" });
    expect(cold?.evidence).toContain("stable IDs differ: 1 removed");
  });

  it("hashes the proof report together with its artifact binding", () => {
    const fixture = fixtureRepo();
    const golden = readGolden(fixture.root, fixture.goldenPath);
    golden.kits[0]!.artifactProof.artifactManifestSha256 = "c".repeat(64);
    writeGolden(fixture.root, fixture.goldenPath, golden);

    const report = runSdkQualityGate(fixture.root, fixture);
    expect(report.ok).toBe(false);
    expect(report.checks.find((check) => check.id === "golden.parse")?.evidence).toContain("proof hash disagrees with its binding or report");
  });

  it("rejects a self-consistent proof summary bound to another artifact manifest", () => {
    const fixture = fixtureRepo();
    const golden = readGolden(fixture.root, fixture.goldenPath);
    const proof = golden.kits[0]!.artifactProof;
    proof.artifactManifestSha256 = "c".repeat(64);
    proof.proofSha256 = sha256(canonicalJson({ artifactManifestSha256: proof.artifactManifestSha256, report: proof.report }));
    writeGolden(fixture.root, fixture.goldenPath, golden);

    const report = runSdkQualityGate(fixture.root, fixture);
    expect(report.ok).toBe(false);
    expect(report.kits[0]?.checks.find((check) => check.id === "cold.proof")?.evidence).toContain("not bound");
  });

  it("fails closed in promotion mode without both external proof hooks", () => {
    const fixture = fixtureRepo();
    const report = runSdkQualityGate(fixture.root, { ...fixture, mode: "promotion" });

    expect(report.ok).toBe(false);
    expect(report.kits[0]?.checks.find((check) => check.id === "surface.contract")?.evidence).toContain("requires an external surface validator");
    expect(report.kits[0]?.checks.find((check) => check.id === "cold.proof")?.evidence).toContain("requires an executed artifact proof runner");
  });

  it("does not accept explicit surface or cold-proof failures", () => {
    const fixture = fixtureRepo();
    const failedProof = (outputDir: string): ArtifactProofReport => ({
      ...passingArtifactProof(outputDir),
      ok: false,
      checks: ARTIFACT_CHECK_IDS.map((id) => ({
        id,
        status: id === "quickstart.python.sync" ? "failed" as const : "passed" as const,
        evidence: id === "quickstart.python.sync" ? "cold quickstart failed" : "passed",
      })),
    });
    const report = runSdkQualityGate(fixture.root, {
      ...fixture,
      mode: "promotion",
      surfaceValidator: () => ({ ok: false, checkIds: ["surface.fixture"], evidence: "surface contract failed" }),
      artifactProofRunner: failedProof,
    });

    expect(report.ok).toBe(false);
    expect(report.kits[0]?.checks.find((check) => check.id === "surface.contract")?.evidence).toContain("surface contract failed");
    expect(report.kits[0]?.checks.find((check) => check.id === "cold.proof")?.evidence).toContain("not a passing format-1 report");
  });

  it("rejects generation that skips the committed IR", () => {
    const fixture = fixtureRepo();
    const report = runSdkQualityGate(fixture.root, {
      ...fixture,
      generator: (api, options) => {
        const result = generateSurfaces(api, options);
        delete result.files["ir.json"];
        result.files["ir.skipped.txt"] = "ir.json omitted by test\n";
        return result;
      },
    });

    expect(report.ok).toBe(false);
    expect(report.kits[0]?.checks.find((check) => check.id === "generate.first")?.evidence).toContain("generated IR was skipped or omitted");
    expect(report.kits[0]?.checks.find((check) => check.id === "generate.second")?.evidence).toContain("generated IR was skipped or omitted");
  });

  it("never converts missing input or omitted IR into success", () => {
    const missing = fixtureRepo();
    rmSync(join(missing.root, "examples", "demo", "openapi.yaml"));
    const missingReport = runSdkQualityGate(missing.root, missing);
    expect(missingReport.ok).toBe(false);
    expect(missingReport.kits[0]?.checks.find((check) => check.id === "input.present")).toMatchObject({ status: "failed" });

    const omitted = fixtureRepo();
    writeFileSync(join(omitted.root, "examples", "demo", "openapi.yaml"), `openapi: 3.1.0
info: {title: Omitted, version: 1.0.0}
paths:
  /unsafe:
    get:
      operationId: unsafeGet
      requestBody:
        content:
          application/json:
            schema: {type: object}
      responses:
        "200": {description: ok}
`);
    const omittedReport = runSdkQualityGate(omitted.root, omitted);
    expect(omittedReport.ok).toBe(false);
    expect(omittedReport.kits[0]?.checks.find((check) => check.id === "ir.complete")?.evidence).toContain("IR omitted 1 operations");
  });
});
