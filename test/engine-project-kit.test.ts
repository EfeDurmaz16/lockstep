// check in a project judges the kit the project ships (generate.out), not a fresh one, and a kit
// that was generated from another revision of the spec is caught: the built CLI in a child process.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Verdict } from "../src/verdict/types.js";
import { HARBOR, lockstep, sandbox, type CliResult, type Sandbox } from "./fixtures/engine/cli.js";

const ROUTE = "/v1/orders/{id}/items";
const STALE = "/v1/orders/{id}/line-items";
const TS = ["--subject", "ts"];

describe("lockstep check in a project", () => {
  let box: Sandbox;
  let stale: CliResult;
  let fresh: CliResult;
  let fixed: CliResult;

  beforeAll(async () => {
    box = sandbox("project-kit");
    const truth = readFileSync(HARBOR, "utf8");
    expect(truth).toContain(`${ROUTE}:`);
    // The kit is generated from a spec whose route differs; the project then holds the true spec.
    writeFileSync(join(box.dir, "openapi.yaml"), truth.replace(`${ROUTE}:`, `${STALE}:`));
    writeFileSync(join(box.dir, "lockstep.yaml"), "name: Harbor\napi:\n  spec: ./openapi.yaml\ngenerate:\n  out: ./kit\n");
    expect((await lockstep(box, ["generate"])).status).toBe(0);
    copyFileSync(HARBOR, join(box.dir, "openapi.yaml"));
    stale = await lockstep(box, ["check", "--json", ...TS]);
    fresh = await lockstep(box, ["check", "--json", "--gen", ...TS]);
    expect((await lockstep(box, ["generate"])).status).toBe(0);
    fixed = await lockstep(box, ["check", "--json", ...TS]);
  }, 300_000);
  afterAll(() => box.remove());

  it("judges the kit at generate.out: a kit built for another route fails on that route, with the request it sent", () => {
    expect(stale.status, stale.stderr).toBe(1);
    const verdict = stale.json<Verdict>();
    const failing = verdict.findings.filter((finding) => verdict.gating.includes(finding.fingerprint));
    expect(failing.length).toBeGreaterThan(0);
    expect(failing.every((finding) => finding.operationKey?.endsWith(ROUTE))).toBe(true);
    expect(failing.every((finding) => finding.subject === "sdk:typescript")).toBe(true);
    expect(JSON.stringify(failing)).toContain("line-items");
    // Not "no binding": the operation is asked for through the kit's own method, found by its operationId.
    for (const key of [`GET ${ROUTE}`, `POST ${ROUTE}`]) {
      const cell = verdict.operations.find((row) => row.operation === key)?.subjects.find((one) => one.subject === "ts");
      expect(cell?.status, key).toBe("failed");
    }
  });

  it("--gen ignores the project's kit and judges a fresh one, which passes", () => {
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(fresh.json<Verdict>().gating).toEqual([]);
  });

  it("after generate on the true spec the same command passes", () => {
    expect(fixed.status, fixed.stderr).toBe(0);
    expect(fixed.json<Verdict>().coverage.proven).toBe(12);
  });
});
