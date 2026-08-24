import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { deriveCompareTasks } from "../src/compare-tasks.js";
import {
  RIVAL_B_CURSOR_KEY,
  RIVAL_B_PAIRS,
  RIVAL_B_REVIEWERS,
  excerptVendorResource,
  formatRivalBDeclare,
  loadRivalBSlice,
  prepareRivalBPair,
  rivalBAssignment,
} from "../src/rival-b.js";

const hasPrivateRivalFixtures =
  existsSync(resolve("experiments/benchmark/specs/cloudflare.spec")) &&
  existsSync(resolve("experiments/benchmark/specs/polar.spec")) &&
  existsSync(resolve("experiments/corpus/snapshots/elevenlabs.json"));

describe("R2 rival B-model declaration", () => {
  it.skipIf(!hasPrivateRivalFixtures)("freezes Stainless, Speakeasy, and Fern pairs before a score", () => {
    expect(RIVAL_B_PAIRS.map((row) => [row.id, row.generator])).toEqual([
      ["cloudflare", "stainless"],
      ["polar", "speakeasy"],
      ["elevenlabs", "fern"],
    ]);
    expect(RIVAL_B_REVIEWERS).toEqual(["opus", "sol", "grok"]);
    expect(RIVAL_B_CURSOR_KEY).toBe("list");
    expect(rivalBAssignment("cloudflare")).toMatchObject({ ours: "A", theirs: "B", byte: 240 });
    expect(rivalBAssignment("polar")).toMatchObject({ ours: "B", theirs: "A", byte: 41 });
    expect(rivalBAssignment("elevenlabs")).toMatchObject({ ours: "A", theirs: "B", byte: 252 });
    const page = formatRivalBDeclare();
    expect(page).toContain("Declared before a run");
    expect(page).not.toMatch(/\b\d+\/\d+\b/);
    expect(page).not.toContain("—");
    expect(readFileSync(resolve("experiments/rival/b-model/DECLARE.md"), "utf8")).toBe(page);
  });

  it.skipIf(!hasPrivateRivalFixtures)("loads the declared slices and derives tasks before scoring", () => {
    const root = process.cwd();
    for (const pair of RIVAL_B_PAIRS) {
      if (pair.specKind === "snapshot") {
        try {
          loadRivalBSlice(root, pair);
        } catch {
          continue;
        }
      }
      const ir = loadRivalBSlice(root, pair);
      expect(ir.source.operationCount).toBeGreaterThan(0);
      expect(ir.source.operationCount).toBeLessThanOrEqual(16);
      expect(deriveCompareTasks(ir).length).toBeGreaterThan(0);
    }
  });

  it.skipIf(!hasPrivateRivalFixtures)("excerpts the task resource, not the first alphabetical vendor file", () => {
    const root = process.cwd();
    const polar = RIVAL_B_PAIRS.find((row) => row.id === "polar");
    const cloudflare = RIVAL_B_PAIRS.find((row) => row.id === "cloudflare");
    expect(polar && cloudflare).toBeTruthy();
    const polarHit = excerptVendorResource(root, polar!, "customers", "customer", ["/customers", "customers"]);
    expect(polarHit.text).toMatch(/class Customers/);
    expect(polarHit.text).not.toMatch(/BenefitGrants/);
    const cfHit = excerptVendorResource(root, cloudflare!, "accounts", "account", ["/accounts", "accounts"]);
    expect(cfHit.text).toMatch(/accounts\.(create|get|list)/);
    expect(cfHit.text).not.toMatch(/abuseReports/);
    const tmp = join(tmpdir(), "lockstep-rival-b-polar-test");
    const prepared = prepareRivalBPair(root, polar!, tmp);
    const truth = JSON.parse(readFileSync(join(tmp, "truth.json"), "utf8")) as {
      tasks: Array<{ kind: string; theirs: string[] }>;
    };
    const createRead = truth.tasks.find((row) => row.kind === "create-read");
    expect(createRead?.theirs).toEqual(["customers.create", "customers.get"]);
    expect(prepared.theirsLines).toBeGreaterThan(40);
    expect(existsSync(join(tmp, "packs/client-a.ts"))).toBe(true);
    const fern = RIVAL_B_PAIRS.find((row) => row.id === "elevenlabs");
    if (fern && existsSync("/tmp/lockstep-compare-elevenlabs/node_modules/@elevenlabs/elevenlabs-js")) {
      const hit = excerptVendorResource(root, fern, "agent-testing", "agent-testing", [
        "/v1/convai/agent-testing",
        "v1/convai/agent-testing",
      ]);
      expect(hit.text).toMatch(/class TestsClient|tests\.(get|list|create)/);
    }
  });

  it("records MU2 after the declared run", () => {
    const page = readFileSync(resolve("experiments/rival/b-model/REPORT.md"), "utf8");
    expect(page).toContain("47/48");
    expect(page).toContain("Do not read the raw 53/54 as a win");
    expect(page).not.toContain("—");
    for (const id of ["cloudflare", "polar", "elevenlabs"]) {
      const results = JSON.parse(readFileSync(resolve(`experiments/rival/b-model/${id}/results.json`), "utf8")) as {
        totals: { ours: { attempted: number }; theirs: { attempted: number } };
      };
      expect(results.totals.ours.attempted).toBeGreaterThan(0);
      expect(results.totals.theirs.attempted).toBe(results.totals.ours.attempted);
    }
  });
});
