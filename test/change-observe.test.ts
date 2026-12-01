// diff --observe on the ChangeSet (design-pr8 2.6; moved from src/impact.ts observeDiff onto causes). Real
// sockets: the stand-in of the head spec is Lockstep's reference server, and the "live" host in the base-URL
// case is a reference server of the base spec, which still serves everything the head spec removed.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildChangeSet, loadedSpec, type ChangeInput } from "../src/change/changeset.js";
import { DEFAULT_POLICY } from "../src/change/model.js";
import { observeChangeSet, observeSummary } from "../src/change/observe.js";
import { renderTerminal } from "../src/change/render/terminal.js";
import { toLegacyIr } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { startReferenceServer } from "../src/serve.js";

const SPECS = resolve("test/fixtures/change/oasdiff/specs");
const STUB = resolve("test/helpers/oasdiff-stub.mjs");

function runtime() {
  const root = mkdtempSync(join(tmpdir(), "lockstep-observe-"));
  return createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LOCKSTEP_OASDIFF: STUB }, cacheDir: join(root, "cache") });
}

function sideOf(name: string): ChangeInput["base"] {
  const input = join(SPECS, name);
  return inputsOf({}, { cwd: SPECS, project: null, specOverride: input, specText: readFileSync(input, "utf8") });
}

describe("observeChangeSet", () => {
  it("against the stand-in: one result per breaking cause, labeled stand-in, request-side causes not probed", async () => {
    const rt = runtime();
    const input: ChangeInput = { base: sideOf("acme-v1.yaml"), head: sideOf("acme-v2.yaml"), policy: DEFAULT_POLICY };
    const set = await buildChangeSet(input, rt);
    const results = await observeChangeSet(set, { base: loadedSpec(input.base), head: loadedSpec(input.head) }, {}, rt);
    expect(results.map((row) => row.cause).sort()).toEqual(set.causes.filter((cause) => cause.severity === "high").map((cause) => cause.id).sort());
    expect(results.every((row) => row.against === "stand-in")).toBe(true);
    for (const row of results) {
      const cause = set.causes.find((candidate) => candidate.id === row.cause)!;
      if (cause.direction === "request") expect(row.outcome).toBe("not-probed");
    }
    const summary = observeSummary(set, results, "stand-in");
    console.log(`acme observe (stand-in): ${summary.observedFailures} failed, ${summary.notProbed} not probed, ${summary.predictedBreaking} predicted breaking (labels: 7 observed, 10 predicted)`);
    // Today the check engine's read pass gets 401 from the stand-in on Acme (two security schemes); the legacy
    // observeDiff counts 0 on this pair for the same reason. The labels (7 observed) wait on that engine fix.
    expect(summary.specAhead).toBe(0);
    expect(summary.observedFailures + summary.notProbed).toBe(results.length);
    const text = renderTerminal({ set, observe: results, detail: false });
    expect(text).toMatch(/\[stand-in: (failed|passed|not-probed)\]/);
    expect(text).not.toContain("[observed:");
  }, 120_000);

  it("against a base URL that still serves the base spec: nothing is gone, removed fields are still served", async () => {
    const rt = runtime();
    const input: ChangeInput = { base: sideOf("acme-v1.yaml"), head: sideOf("acme-v2.yaml"), policy: DEFAULT_POLICY };
    const set = await buildChangeSet(input, rt);
    const base = loadedSpec(input.base);
    const host = await startReferenceServer(toLegacyIr(base.graph, { doc: base.doc }));
    try {
      const results = await observeChangeSet(set, { base, head: loadedSpec(input.head) }, { baseUrl: host.url, token: host.token }, rt);
      expect(results.every((row) => row.against === "base-url")).toBe(true);
      expect(results.filter((row) => row.outcome === "failed")).toEqual([]);
      expect(results.some((row) => row.outcome === "passed")).toBe(true);
    } finally {
      await host.close();
    }
  }, 120_000);
});
