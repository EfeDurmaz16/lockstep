import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decideApi, decideKit, decidePackage, nextVersion, shiftedLevel, verdictOf } from "../src/change/decide.js";
import { DEFAULT_POLICY, type ChangeSet, type FileDelta, type PackageRef, type ReleasePolicy, type SurfaceChange, type WireCause } from "../src/change/model.js";

const FIXTURES = join(import.meta.dirname, "fixtures/change/changeset");
const fixture = (name: string): ChangeSet => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as ChangeSet;
const ALL = ["acme", "no-change", "docs-only", "reduced", "pre-one", "go-major"] as const;

const ts: PackageRef = { key: "ts:@acme/sdk", target: "ts", name: "@acme/sdk", version: "1.4.2" };
const go: PackageRef = { key: "go:github.com/acme/acme-go", target: "go", name: "github.com/acme/acme-go", version: "1.4.2" };

function cause(id: string, severity: WireCause["severity"], extra: Partial<WireCause> = {}): WireCause {
  return { id, rule: "new-required-request-parameter", level: "error", direction: "request", severity, args: [], rows: [], operations: ["GET /v1/widgets"], finding: `lsf_${id.padEnd(16, "0").slice(0, 16)}`, ...extra };
}

function change(extra: Partial<SurfaceChange>): SurfaceChange {
  return {
    package: "ts:@acme/sdk",
    symbol: "ts:client.widgets.list(region)",
    symbolKind: "param",
    change: "added",
    variance: "in",
    rule: "ts.param.added-required",
    requires: "major",
    compat: "breaking",
    evidence: "witness-confirmed",
    causes: ["wc_a"],
    sentence: "",
    finding: "lsf_0000000000000001",
    ...extra,
  };
}

const file: FileDelta = { path: "sdk/resources/widgets.ts", status: "changed", added: 2, removed: 1 };

describe("nextVersion", () => {
  it("moves the digit the level names at and above 1.0", () => {
    expect(nextVersion("1.4.2", "major", true)).toBe("2.0.0");
    expect(nextVersion("1.4.2", "minor", true)).toBe("1.5.0");
    expect(nextVersion("1.4.2", "patch", true)).toBe("1.4.3");
    expect(nextVersion("1.4.2", "none", true)).toBe("1.4.2");
  });

  it("shifts below 1.0 only when the policy says so", () => {
    expect(nextVersion("0.3.1", "major", true)).toBe("0.4.0");
    expect(nextVersion("0.3.1", "minor", true)).toBe("0.3.2");
    expect(nextVersion("0.3.1", "patch", true)).toBe("0.3.2");
    expect(nextVersion("0.3.1", "major", false)).toBe("1.0.0");
    expect(nextVersion("0.3.1", "minor", false)).toBe("0.4.0");
    expect(shiftedLevel("0.3.1", "major", true)).toBe("minor");
    expect(shiftedLevel("1.0.0", "major", true)).toBe("major");
  });

  it("releases a prerelease by its own core when the core already moves the right digit", () => {
    expect(nextVersion("1.0.0-rc.1", "major", true)).toBe("1.0.0");
    expect(nextVersion("1.2.0-beta.3", "major", true)).toBe("2.0.0");
    expect(nextVersion("1.2.0-beta.3", "minor", true)).toBe("1.2.0");
    expect(nextVersion("1.2.3-rc.1", "minor", true)).toBe("1.3.0");
    expect(nextVersion("1.2.3-rc.1", "patch", true)).toBe("1.2.3");
    expect(nextVersion("0.4.0-beta.1", "major", true)).toBe("0.4.0");
    expect(nextVersion("1.2.3+build.7", "patch", true)).toBe("1.2.4");
  });

  it("refuses what is not semver", () => {
    expect(() => nextVersion("v1.2.3", "patch", true)).toThrow(/not MAJOR.MINOR.PATCH/);
    expect(() => nextVersion("1.2", "patch", true)).toThrow(/not MAJOR.MINOR.PATCH/);
  });
});

describe("decidePackage", () => {
  const causes = [cause("wc_a", "high")];

  it("takes the highest surface level and asks for approval of an unapproved break", () => {
    const decision = decidePackage(ts, [change({}), change({ requires: "minor", compat: "additive", change: "added", symbol: "ts:client.teams" })], [], [file], causes, DEFAULT_POLICY, {});
    expect(decision).toMatchObject({ required: "major", level: "major", from: "1.4.2", to: "2.0.0", gate: "needs-approval" });
    expect(decision.unproven).toBeUndefined();
    expect(decision.reasons.map((reason) => reason.source)).toEqual(["surface", "surface"]);
  });

  it("passes once every cause of the break is approved", () => {
    const approved = [cause("wc_a", "high", { approval: { by: "label", reason: "label" } })];
    expect(decidePackage(ts, [change({})], [], [file], approved, DEFAULT_POLICY, {}).gate).toBe("pass");
  });

  it("fails a breaking surface change that no wire cause explains (a generator regression)", () => {
    expect(decidePackage(ts, [change({ causes: [] })], [], [file], [], DEFAULT_POLICY, {}).gate).toBe("fail");
  });

  it("fails a Go major whose module path lacks /vN and names the path it needs", () => {
    const decision = decidePackage(go, [change({ package: go.key, rule: "go.field.removed" })], [], [file], causes.map((c) => ({ ...c, approval: { by: "flag" as const, reason: "flag" } })), DEFAULT_POLICY, { goModule: "github.com/acme/acme-go" });
    expect(decision.gate).toBe("fail");
    expect(decision.goModulePath).toEqual({ current: "github.com/acme/acme-go", required: "github.com/acme/acme-go/v2" });
    const v2 = decidePackage({ ...go, version: "2.1.0" }, [change({ package: go.key })], [], [file], causes, DEFAULT_POLICY, { goModule: "github.com/acme/acme-go/v2" });
    expect(v2.goModulePath).toEqual({ current: "github.com/acme/acme-go/v2", required: "github.com/acme/acme-go/v3" });
    const below = decidePackage({ ...go, version: "0.9.0" }, [change({ package: go.key })], [], [file], causes, DEFAULT_POLICY, { goModule: "github.com/acme/acme-go" });
    expect(below.goModulePath).toBeUndefined();
  });

  it("leaves a package's level alone for a silent wire break by default, and makes it a major when the policy says so", () => {
    expect(decidePackage(ts, [], ["wc_a"], [], causes, DEFAULT_POLICY, {})).toMatchObject({ required: "none", to: "1.4.2", gate: "pass" });
    const strict: ReleasePolicy = { ...DEFAULT_POLICY, wireOnlyBreak: "major" };
    expect(decidePackage(ts, [], ["wc_a"], [], causes, strict, {})).toMatchObject({ required: "major", gate: "needs-approval" });
  });

  it("makes changed files with no surface change a patch", () => {
    const decision = decidePackage(ts, [], [], [file], [], DEFAULT_POLICY, {});
    expect(decision).toMatchObject({ required: "patch", to: "1.4.3", gate: "pass" });
    expect(decision.reasons[0]?.source).toBe("generated-text");
  });

  it("decides from the wire alone, marked unproven, when the surface ledger is not built yet", () => {
    const mixed = [cause("wc_a", "high"), cause("wc_b", "info", { rule: "endpoint-added" }), cause("wc_c", "info", { rule: "endpoint-deprecated" })];
    const decision = decidePackage(ts, [], [], [file], mixed, DEFAULT_POLICY, { surfaceLedger: "missing" });
    expect(decision).toMatchObject({ required: "major", gate: "needs-approval", unproven: "surface ledger not built yet" });
    expect(decision.reasons.map((reason) => reason.level)).toEqual(["major", "minor", "patch"]);
    const override: ReleasePolicy = { ...DEFAULT_POLICY, rules: { "new-required-request-parameter": { requires: "minor", reason: "callers always send region" } } };
    expect(decidePackage(ts, [], [], [file], [cause("wc_a", "high")], override, { surfaceLedger: "missing" }).required).toBe("minor");
  });

  it("asks a typed SDK for a major when a response field it reads is removed or retyped, without asking an approval", () => {
    const removed = cause("wc_p", "info", { rule: "response-optional-property-removed", level: "info", direction: "response" });
    const py: PackageRef = { key: "python:acme", target: "python", name: "acme", version: "1.2.0" };
    for (const pkg of [ts, go, py]) {
      const decision = decidePackage(pkg, [], [], [file], [removed], DEFAULT_POLICY, { surfaceLedger: "missing" });
      expect(decision).toMatchObject({ required: "major", gate: "pass", unproven: "surface ledger not built yet" });
      expect(decision.reasons[0]?.note).toMatch(/typed caller/);
    }
    const native = cause("wc_q", "info", { rule: "lockstep/body.response-property-type-changed", level: "info", direction: "response" });
    expect(decidePackage(ts, [], [], [file], [native], DEFAULT_POLICY, { surfaceLedger: "missing" }).required).toBe("major");
    const cli: PackageRef = { key: "cli:acme", target: "cli", name: "acme", version: "1.2.0" };
    expect(decidePackage(cli, [], [], [file], [removed], DEFAULT_POLICY, { surfaceLedger: "missing" }).required).toBe("patch");
  });

  it("carries a missing toolchain as unproven", () => {
    expect(decidePackage(ts, [change({})], [], [file], causes, DEFAULT_POLICY, { toolchainMissing: "go toolchain not found" }).unproven).toBe("go toolchain not found");
  });
});

describe("decideApi", () => {
  it("lists high unapproved causes as breaking with a version range per package", () => {
    const decisions = [decidePackage(ts, [], [], [], [], DEFAULT_POLICY, {})];
    const causes = [cause("wc_a", "high"), cause("wc_b", "high", { approval: { by: "baseline", reason: "accepted" } }), cause("wc_c", "medium")];
    const api = decideApi(causes, decisions, {});
    expect(api.breaking).toEqual(["wc_a"]);
    expect(api.approved).toEqual(["wc_b"]);
    expect(api.warnings).toEqual(["wc_c"]);
    expect(api.affected).toEqual([{ package: "ts:@acme/sdk", versions: "<= 1.4.2", operations: ["GET /v1/widgets"], causes: ["wc_a"] }]);
  });

  it("keeps only operations the released surface exposes", () => {
    const decisions = [decidePackage(ts, [], [], [], [], DEFAULT_POLICY, {})];
    const snapshot = { format: "lockstep.surface-snapshot/1" as const, package: ts, basis: "model" as const, symbols: [{ id: "ts:client.teams.list", name: "client.teams.list", kind: "method" as const, variance: "in" as const, origin: [{ operation: "GET /v1/teams" as const }] }], unlabeled: 0, digest: "sha256:00" as const, notes: [] };
    expect(decideApi([cause("wc_a", "high")], decisions, { "ts:@acme/sdk": snapshot }).affected).toEqual([]);
  });
});

describe("decideKit", () => {
  const major = decidePackage(ts, [change({})], [], [file], [], DEFAULT_POLICY, {});
  const patch = decidePackage(go, [], [], [file], [], DEFAULT_POLICY, {});

  it("ships one version that satisfies the highest package level", () => {
    expect(decideKit([patch, major], "1.4.2", undefined, DEFAULT_POLICY)).toEqual({ from: "1.4.2", required: "major", level: "major", to: "2.0.0", satisfied: true });
    expect(decideKit([patch, major], "0.9.0", undefined, DEFAULT_POLICY)).toMatchObject({ required: "major", level: "minor", to: "0.10.0" });
  });

  it("is unsatisfied when the proposed version is below what the change needs", () => {
    expect(decideKit([major], "1.4.2", "1.5.0", DEFAULT_POLICY)).toMatchObject({ proposed: "1.5.0", satisfied: false });
    expect(decideKit([major], "1.4.2", "2.0.0", DEFAULT_POLICY).satisfied).toBe(true);
    expect(decideKit([major], "1.4.2", "2.0.0-rc.1", DEFAULT_POLICY).satisfied).toBe(false);
  });
});

describe("verdictOf", () => {
  it("agrees with every fixture", () => {
    for (const name of ALL) {
      const set = fixture(name);
      expect(verdictOf(set, DEFAULT_POLICY), name).toEqual(set.verdict);
    }
  });

  it("never says No API change when any file differs", () => {
    for (const name of ALL) {
      const set = fixture(name);
      const anyFile = Object.values(set.files).some((list) => list.length > 0);
      if (anyFile) expect(set.verdict.title, name).not.toMatch(/^No API change/);
    }
    const quiet = fixture("no-change");
    const touched = { ...quiet, files: { ...quiet.files, docs: [{ path: "README.md", status: "changed" as const, added: 1, removed: 1 }] } };
    const verdict = verdictOf(touched, DEFAULT_POLICY);
    expect(verdict.noChange).toBe(false);
    expect(verdict.title).toBe("No API or signature change. 1 generated file change (docs or comments)");
  });

  it("says No API change only when causes, surfaces and files are all empty", () => {
    expect(fixture("no-change").verdict).toEqual({ conclusion: "success", title: "No API change", noChange: true, reducedCoverage: false });
    const surfaceOnly = { ...fixture("no-change"), surface: { "ts:@acme/sdk": [change({ causes: [] })] } };
    expect(verdictOf(surfaceOnly, DEFAULT_POLICY).noChange).toBe(false);
  });

  it("is neutral, not success, when success rests on the reduced native engine", () => {
    expect(fixture("reduced").verdict).toMatchObject({ conclusion: "neutral", reducedCoverage: true });
  });

  it("fails on an unapproved break, a failed gate or an unsatisfied kit, and only when failOn is breaking", () => {
    const acme = fixture("acme");
    expect(acme.verdict.conclusion).toBe("failure");
    expect(verdictOf(acme, { ...DEFAULT_POLICY, failOn: "never" }).conclusion).toBe("success");
    expect(fixture("go-major").verdict.conclusion).toBe("failure");
    const lowKit = { ...fixture("docs-only"), kit: { ...fixture("docs-only").kit, proposed: "1.4.2", satisfied: false } };
    expect(verdictOf(lowKit, DEFAULT_POLICY)).toMatchObject({ conclusion: "failure", title: "No API or signature change. 2 generated files change (docs or comments); the proposed version 1.4.2 is below 1.4.3" });
  });
});

describe("the fixtures' decisions", () => {
  it("pre-1.0: the required level is a major, the version moves the minor", () => {
    const set = fixture("pre-one");
    expect(set.kit).toMatchObject({ from: "0.3.1", required: "major", level: "minor", to: "0.4.0" });
    expect(set.decisions["cli:acme"]).toMatchObject({ required: "major", level: "minor", to: "0.4.0", gate: "pass" });
  });

  it("Go major without /v2 fails the gate", () => {
    expect(fixture("go-major").decisions["go:github.com/acme/acme-go"]).toMatchObject({ gate: "fail", goModulePath: { required: "github.com/acme/acme-go/v2" } });
  });
});
