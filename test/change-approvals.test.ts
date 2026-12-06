import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyApprovals, approve, BREAKING_OK_LABEL } from "../src/change/approvals.js";
import type { ChangeSet, WireCause } from "../src/change/model.js";
import { loadBaseline, type Baseline } from "../src/suppress/baseline.js";

const acme = (): ChangeSet => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/change/changeset/acme.json"), "utf8")) as ChangeSet;

function cause(id: string, severity: WireCause["severity"], finding: string): WireCause {
  return { id, rule: "r", level: "error", direction: "request", severity, args: [], rows: [], operations: [], finding };
}

const high = cause("wc_high", "high", "lsf_00000000000000aa");
const info = cause("wc_info", "info", "lsf_00000000000000bb");
const baseline = (expires?: string): Baseline => ({
  schema: "lockstep.baseline/v1",
  entries: [{ fingerprint: high.finding, first_seen: "2026-11-01", last_seen: "2026-11-01", reason: "v2 clients are migrated", ...(expires ? { expires } : {}) }],
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("applyApprovals", () => {
  it("approves a cause whose finding fingerprint has an active baseline entry", () => {
    const [approved, other] = applyApprovals([high, info], baseline("2027-01-01"), undefined, "2026-12-01");
    expect(approved?.approval).toEqual({ by: "baseline", reason: "v2 clients are migrated", expires: "2027-01-01" });
    expect(other?.approval).toBeUndefined();
  });

  it("does not approve from an expired entry", () => {
    expect(applyApprovals([high], baseline("2026-12-01"), undefined, "2026-12-01")[0]?.approval).toBeUndefined();
  });

  it("approves breaking causes for this run from the label or the flag, and nothing else", () => {
    const label = applyApprovals([high, info], undefined, { label: true, flag: false }, "2026-12-01");
    expect(label[0]?.approval).toEqual({ by: "label", reason: `the pull request carries the label ${BREAKING_OK_LABEL}` });
    expect(label[1]?.approval).toBeUndefined();
    expect(applyApprovals([high], undefined, { label: false, flag: true }, "2026-12-01")[0]?.approval?.by).toBe("flag");
    expect(applyApprovals([high], undefined, { label: false, flag: false }, "2026-12-01")[0]?.approval).toBeUndefined();
  });

  it("prefers the stored baseline approval over the run-scoped ones", () => {
    expect(applyApprovals([high], baseline(), { label: true, flag: true }, "2026-12-01")[0]?.approval?.by).toBe("baseline");
  });

  it("drops a stale approval a cause already carried", () => {
    const stale = { ...high, approval: { by: "flag" as const, reason: "old run" } };
    expect(applyApprovals([stale], undefined, undefined, "2026-12-01")[0]?.approval).toBeUndefined();
  });
});

describe("approve", () => {
  it("adds one baseline entry for a finding of the change set", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-approve-"));
    dirs.push(dir);
    const path = join(dir, "lockstep-baseline.json");
    const set = acme();
    const finding = set.findings[0]!;
    approve(path, set, finding.fingerprint, { reason: "reports moved, clients told", ticket: "API-12", expires: "2027-03-01" }, "2026-12-01");
    expect(loadBaseline(path).entries).toEqual([{ fingerprint: finding.fingerprint, first_seen: "2026-12-01", last_seen: "2026-12-01", reason: "reports moved, clients told", ticket: "API-12", expires: "2027-03-01" }]);
    approve(path, set, finding.fingerprint, { reason: "again" }, "2026-12-02");
    expect(loadBaseline(path).entries).toHaveLength(1);
    expect(loadBaseline(path).entries[0]).toMatchObject({ reason: "reports moved, clients told", last_seen: "2026-12-02" });
    const approved = applyApprovals(set.causes, loadBaseline(path), undefined, "2026-12-02");
    expect(approved.filter((row) => row.approval).map((row) => row.finding)).toEqual([finding.fingerprint]);
  });

  it("refuses a fingerprint the change set does not hold, and an empty reason", () => {
    const path = join(mkdtempSync(join(tmpdir(), "lockstep-approve-")), "b.json");
    dirs.push(join(path, ".."));
    expect(() => approve(path, acme(), "lsf_ffffffffffffffff", { reason: "x" }, "2026-12-01")).toThrow(/no finding with fingerprint/);
    expect(() => approve(path, acme(), acme().findings[0]!.fingerprint, { reason: "  " }, "2026-12-01")).toThrow(/needs a reason/);
  });
});

describe("a baseline approval names the operations it approved", () => {
  const spec = (paths: string[]): string =>
    `openapi: 3.0.3\ninfo: { title: Paths, version: 1.0.0 }\npaths:\n${paths.map((p) => `  /${p}:\n    get:\n      operationId: get_${p}\n      responses: { "200": { description: ok } }\n`).join("")}`;

  async function causesOf(baseText: string, headText: string, approvals?: Baseline) {
    const { buildChangeSet } = await import("../src/change/changeset.js");
    const { DEFAULT_POLICY } = await import("../src/change/model.js");
    const { inputsOf } = await import("../src/kit/inputs.js");
    const { createRuntimeContext } = await import("../src/runtime/context.js");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-approve-"));
    dirs.push(dir);
    const side = (text: string) => inputsOf({}, { cwd: dir, project: null, specOverride: join(dir, "openapi.yaml"), specText: text });
    const runtime = createRuntimeContext({ cwd: dir, processEnv: { PATH: process.env.PATH ?? "" }, cacheDir: join(dir, "cache"), now: () => new Date("2026-12-01T00:00:00Z") });
    const set = await buildChangeSet({ base: side(baseText), head: side(headText), policy: DEFAULT_POLICY, ...(approvals ? { baseline: approvals } : {}) }, runtime, { engine: "native" });
    return set.causes.filter((c) => c.operations.length > 1);
  }

  it("does not carry an approval of two removed paths over to the removal of two other paths", async () => {
    const all = spec(["alpha", "beta", "gamma", "delta"]);
    const [first] = await causesOf(all, spec(["gamma", "delta"]));
    const [second] = await causesOf(all, spec(["alpha", "beta"]));
    expect(first?.operations).toEqual(["GET /alpha", "GET /beta"]);
    expect(second?.operations).toEqual(["GET /delta", "GET /gamma"]);
    expect(second?.rule).toBe(first?.rule);
    expect(second?.finding).not.toBe(first?.finding);
    expect(second?.id).not.toBe(first?.id);
    const entry: Baseline = { schema: "lockstep.baseline/v1", entries: [{ fingerprint: first!.finding, first_seen: "2026-12-01", last_seen: "2026-12-01", reason: "alpha and beta are retired" }] };
    const [again] = await causesOf(all, spec(["alpha", "beta"]), entry);
    expect(again?.approval).toBeUndefined();
    const [same] = await causesOf(all, spec(["gamma", "delta"]), entry);
    expect(same?.approval).toMatchObject({ by: "baseline", reason: "alpha and beta are retired" });
  });
});
