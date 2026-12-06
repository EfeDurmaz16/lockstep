// proveTests in the container (the default, decision D4): the package fetched on this machine from the loopback
// fixture registry, installed inside `docker run --network none` from the local file with scripts off, the test run
// there. Only the local node:22-alpine image is used; nothing is pulled. Skipped when Docker is not running.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ReadResult } from "../src/read/index.js";
import { DEFAULT_PROVE_IMAGE, proveTests } from "../src/org/fix/prove.js";
import type { JudgedFinding } from "../src/org/judged/types.js";
import { contextOf, failingTestOf, FIX_FIXTURES, judgedOf, readFixture, startFixtureRegistry, surfaceOf, type FailingTestPlan, type FixtureRegistry } from "./fixtures/org-judged/fix/harness.js";

const docker = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: 20_000 }).status === 0;
const image = docker && spawnSync("docker", ["image", "inspect", DEFAULT_PROVE_IMAGE], { timeout: 20_000 }).status === 0;

const TS = "harbor/sdk-node";
const PY = "harbor/sdk-python";
const surfaces = [surfaceOf(TS, "javascript", { system: "npm", name: "@harbor-fixture/sdk", version: "1.0.0" }), surfaceOf(PY, "python", { system: "pypi", name: "harbor-fixture-sdk", version: "1.0.0" })];

describe.skipIf(!docker || !image)("proveTests in the container", () => {
  let scratch: string;
  let fixture: FixtureRegistry;
  let reads: Record<string, ReadResult>;
  let findings: Record<string, JudgedFinding[]>;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "lockstep-fix-docker-"));
    fixture = await startFixtureRegistry(scratch, false);
    reads = { [TS]: await readFixture(join(FIX_FIXTURES, "harbor-ts")), [PY]: await readFixture(join(FIX_FIXTURES, "harbor-py")) };
    findings = Object.fromEntries(Object.entries(reads).map(([id, read]) => [id, judgedOf(read, id)]));
  }, 120_000);

  afterAll(async () => {
    await fixture?.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("the planted TypeScript package fails as expected inside --network none; Python with no image is not-run; a missing image is never pulled", async () => {
    const ctx = contextOf(surfaces, reads);
    const planted = failingTestOf(ctx, findings[TS]!, "POST /v1/shipments", "verb-or-path-differs", "1.0.0");
    const python = failingTestOf(ctx, findings[PY]!, "POST /v1/shipments", "verb-or-path-differs", "1.0.0");
    const warnings: string[] = [];
    const proved = await proveTests(new Map([planted, python]), fixture.runtime, { where: "container", timeoutMs: 120_000, maxProofs: 5, warn: (line) => warnings.push(line) });
    const proof = (key: string): FailingTestPlan["proof"] => (proved.get(key) as FailingTestPlan).proof;
    expect(proof(planted[0]), proof(planted[0]).log).toMatchObject({ state: "failed-as-expected", where: "container" });
    expect(proof(planted[0]).log).toMatch(/LOCKSTEP-EXPECTED: expected one POST \/v1\/shipments/);
    expect(proof(python[0])).toMatchObject({ state: "not-run", error: expect.stringMatching(/^no-image: set LOCKSTEP_PROVE_IMAGE_PYTHON/) });
    expect(warnings).toEqual([]);

    const absent = await proveTests(new Map([planted]), fixture.runtime, { where: "container", image: "lockstep-absent-image:none", timeoutMs: 60_000, maxProofs: 1 });
    expect((absent.get(planted[0]) as FailingTestPlan).proof).toMatchObject({ state: "not-run", error: expect.stringContaining("is not present on this machine, and a proof never pulls one") });
    expect(spawnSync("docker", ["image", "inspect", "lockstep-absent-image:none"]).status).not.toBe(0);
    expect(fixture.sentinel.exchanges()).toHaveLength(0);
  }, 240_000);
});
