import { describe, expect, it } from "vitest";
import { BLAMES, CONFIDENCES, type Blame, type Finding } from "../src/findings/types.js";
import { isFinding } from "../src/findings/fingerprint.js";
import { applyBaseline, type Baseline } from "../src/suppress/baseline.js";
import { buildCoverage } from "../src/verdict/coverage.js";
import { buildVerdict, causeAnchors, exitCodeOf, failingFingerprints, formatVerdict, gates, mergeByCause, nextBaseline } from "../src/verdict/verdict.js";
import type { ControlState, VerdictInput } from "../src/verdict/types.js";
import { finding, KEYS, manifest, notProvable, plan, PROVEN, ran, retyped, SIX, stages, TODAY } from "./fixtures/verdict/support.js";

const EMPTY: Baseline = { schema: "lockstep.baseline/v1", entries: [] };
const allProven = (subjects: readonly string[] = SIX, times = 2) => KEYS.flatMap((key) => subjects.flatMap((id) => Array.from({ length: times }, () => ran(id, key, PROVEN))));

function verdictOf(findings: Finding[], over: Partial<VerdictInput> = {}, calls = allProven()) {
  const thePlan = over.plan ?? plan();
  return buildVerdict({ plan: thePlan, findings, coverage: buildCoverage(thePlan, calls), manifest: manifest(), baseline: EMPTY, today: TODAY, ...over });
}

describe("one finding per cause", () => {
  const sources = ["control", "sdk:typescript", "sdk:python", "sdk:go", "kit:cli", "kit:mcp-server"];
  const thirtySix = [...KEYS].reverse().flatMap((key, op) => sources.map((source, i) => retyped(key, source, op * 10 + i)));

  it("a retyped Order.total on 6 operations through 6 subjects is one finding", () => {
    const merged = mergeByCause(thirtySix, KEYS, new Set(["control"]));
    expect(merged).toHaveLength(1);
    const { finding: one, members, operations } = merged[0]!;
    expect(members).toBe(36);
    expect(operations).toEqual([...KEYS]);
    expect(one.claim).toMatch(/on 6 operations$/);
    expect(one.operationKey).toBe(KEYS[0]);
    expect(one.subject).toBe("api");
    expect(one.anchors).toEqual(["keyword:type", "schema:#/components/schemas/Order/properties/total/type"]);
    expect(one.evidence).toHaveLength(5);
    // One observed item per operation, then the place in the spec.
    expect(one.evidence.slice(0, 4).map((item) => item.excerpt?.split(" -> ")[0])).toEqual(KEYS.slice(0, 4));
    expect(one.evidence[4]).toMatchObject({ class: "declared", source: "spec" });
    expect(isFinding(one)).toBe(true);
    // The control and two or more subjects saw it.
    expect(one.confidence).toBe("certain");
  });

  it("two keywords at one pointer stay two findings", () => {
    const other = (key: string) => finding({ ...retyped(key, "control"), anchors: ["schema:#/components/schemas/Order/properties/total/type", "keyword:minimum", "body:total"] });
    const merged = mergeByCause([retyped(KEYS[0]!, "control"), retyped(KEYS[1]!, "control"), other(KEYS[0]!), other(KEYS[1]!)], KEYS);
    expect(merged).toHaveLength(2);
    expect(merged.map((row) => row.finding.anchors?.[0]).sort()).toEqual(["keyword:minimum", "keyword:type"]);
    expect(new Set(merged.map((row) => row.finding.fingerprint)).size).toBe(2);
  });

  it("does not merge across subjects, blames, codes or kinds", () => {
    const base = finding();
    const merged = mergeByCause([base, finding({ subject: "sdk:go" }), finding({ blame: "ambiguous" }), finding({ code: "LS-REQ-BODY-FIELD-CHANGED" }), finding({ kind: "other" })], KEYS);
    expect(merged).toHaveLength(5);
  });

  it("a request issue merges by its query name, and a code with no anchor merges by the code alone", () => {
    const query = (key: string) => finding({ code: "LS-REQ-QUERY-STYLE", kind: "query-style", operationKey: key, anchors: ["query:limit"] });
    const bare = (key: string) => finding({ code: "LS-REQ-BODY-UNDECLARED", kind: "body-undeclared", operationKey: key, anchors: [] });
    const merged = mergeByCause([query(KEYS[2]!), query(KEYS[0]!), bare(KEYS[0]!), bare(KEYS[2]!), bare(KEYS[3]!)], KEYS);
    expect(merged.map((row) => [row.finding.code, row.operations.length, row.finding.operationKey])).toEqual([
      ["LS-REQ-BODY-UNDECLARED", 3, KEYS[0]],
      ["LS-REQ-QUERY-STYLE", 2, KEYS[0]],
    ]);
    expect(merged[0]!.finding.claim).toMatch(/on 3 operations$/);
  });

  it("a finding that stands alone keeps its claim and gets the fingerprint it would have as the first of many", () => {
    const alone = mergeByCause([retyped(KEYS[0]!, "control")], KEYS)[0]!.finding;
    const many = mergeByCause([retyped(KEYS[0]!, "control"), retyped(KEYS[3]!, "control")], KEYS)[0]!.finding;
    expect(alone.claim).toBe(retyped(KEYS[0]!, "control").claim);
    expect(alone.fingerprint).toBe(many.fingerprint);
    expect(causeAnchors(alone)).toEqual(alone.anchors);
  });

  it("the same finding on several cases of one operation is one finding with no operation count", () => {
    const merged = mergeByCause([finding(), finding(), finding()], KEYS);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.finding.claim).toBe(finding().claim);
    expect(merged[0]!.finding.evidence).toHaveLength(1);
  });

  it("an api finding seen through subjects only keeps the confidence the judge gave", () => {
    const merged = mergeByCause([retyped(KEYS[0]!, "sdk:typescript"), retyped(KEYS[0]!, "sdk:python"), retyped(KEYS[0]!, "sdk:go")], KEYS, new Set(["control"]));
    expect(merged[0]!.finding.confidence).toBe("medium");
    const withControl = mergeByCause([retyped(KEYS[0]!, "sdk:typescript"), retyped(KEYS[0]!, "control")], KEYS, new Set(["control"]));
    expect(withControl[0]!.finding.confidence).toBe("high");
  });

  it("is the same whatever order the findings arrive in", () => {
    const a = mergeByCause(thirtySix, KEYS, new Set(["control"]));
    const b = mergeByCause([...thirtySix].reverse(), KEYS, new Set(["control"]));
    expect(b[0]!.finding.fingerprint).toBe(a[0]!.finding.fingerprint);
    expect(b[0]!.finding.operationKey).toBe(a[0]!.finding.operationKey);
  });
});

describe("the gating rule", () => {
  const TIERS = ["gating", "advisory", undefined] as const;
  const CONTROLS: ControlState[] = ["accepted", "not-needed", "rejected", "not-sent"];

  it("truth table over blame, confidence, tier, control and baseline", () => {
    let rows = 0;
    let gated = 0;
    for (const blame of BLAMES) {
      for (const confidence of CONFIDENCES) {
        for (const tier of TIERS) {
          for (const control of CONTROLS) {
            for (const suppressed of [false, true]) {
              const party = (["sdk", "cli", "mcp", "docs", "api"] as Blame[]).includes(blame);
              const sure = confidence === "certain" || confidence === "high";
              const controlOk = blame === "api" || control === "accepted" || control === "not-needed";
              const expected = party && sure && tier === "gating" && controlOk && !suppressed;
              expect(gates({ blame, confidence }, { tier, control, suppressed }), `${blame} ${confidence} ${tier} ${control} ${suppressed}`).toBe(expected);
              rows += 1;
              if (expected) gated += 1;
            }
          }
        }
      }
    }
    expect(rows).toBe(10 * 4 * 3 * 4 * 2);
    // 4 subject blames x 2 confidences x 2 control states, plus api x 2 confidences x 4 control states.
    expect(gated).toBe(4 * 2 * 2 + 2 * 4);
  });

  it("input, standin, lockstep and ambiguous never gate, whatever else holds", () => {
    for (const blame of ["input", "standin", "lockstep", "ambiguous", "spec"] as Blame[]) {
      for (const confidence of CONFIDENCES) expect(gates({ blame, confidence }, { tier: "gating", control: "accepted", suppressed: false })).toBe(false);
    }
  });

  it("buildVerdict applies it: gating first, quarantined apart, ambiguous shown", () => {
    const sdk = finding();
    const medium = finding({ code: "LS-REQ-BODY-FIELD-CHANGED", kind: "body-field-changed", confidence: "medium" });
    const advisoryCode = finding({ code: "LS-REQ-BODY-UNDECLARED", kind: "body-undeclared", anchors: [] });
    const ambiguous = finding({ blame: "ambiguous", confidence: "low", operationKey: KEYS[2]! });
    const input = finding({ blame: "input", severity: "info" });
    const standin = finding({ blame: "standin", severity: "info", subject: "kit:cli" });
    const lockstep = finding({ blame: "lockstep", severity: "info", subject: "control" });
    const verdict = verdictOf([advisoryCode, ambiguous, input, medium, standin, sdk, lockstep]);
    expect(verdict.schema).toBe("lockstep.check/v3");
    expect(verdict.result).toBe("fail");
    expect(verdict.ok).toBe(false);
    expect(verdict.gating).toEqual([sdk.fingerprint]);
    expect(verdict.findings[0]!.fingerprint).toBe(sdk.fingerprint);
    expect(verdict.findings.map((row) => row.blame).sort()).toEqual(["ambiguous", "sdk", "sdk", "sdk"]);
    expect(verdict.quarantined.map((row) => row.blame).sort()).toEqual(["input", "lockstep", "standin"]);
    expect(verdict.findings.every((row) => isFinding(row) && row.operationKey)).toBe(true);
    expect(exitCodeOf(verdict)).toBe(1);
  });

  it("a subject's finding whose control was rejected or not sent does not gate; an accepted one does", () => {
    const sdk = finding({ confidence: "high" });
    for (const [state, exit] of [["rejected", 0], ["not-sent", 0], ["accepted", 1], ["not-needed", 1]] as Array<[ControlState, number]>) {
      const verdict = verdictOf([sdk], { controls: { [sdk.fingerprint]: state } });
      expect(exitCodeOf(verdict), state).toBe(exit);
      expect(verdict.findings).toHaveLength(1);
    }
  });

  it("a tier override makes an advisory code gate and a gating code advisory", () => {
    const advisory = finding({ code: "LS-REQ-BODY-UNDECLARED", kind: "body-undeclared" });
    expect(verdictOf([advisory]).result).toBe("pass");
    expect(verdictOf([advisory], { tiers: { "LS-REQ-BODY-UNDECLARED": "gating" } }).result).toBe("fail");
    expect(verdictOf([finding()], { tiers: { "LS-REQ-BODY-FIELD-DROPPED": "advisory" } }).result).toBe("pass");
  });

  it("a code the table does not hold is shown, does not gate, and is named in a note", () => {
    const verdict = verdictOf([finding({ code: "LS-NOT-IN-TABLE" })]);
    expect(verdict.result).toBe("pass");
    expect(verdict.notes.join("\n")).toContain("LS-NOT-IN-TABLE");
  });

  it("more than 10 percent ambiguous findings degrades the result", () => {
    const sdk = (n: number) => finding({ anchors: [`body:f${n}`] });
    const ambiguous = finding({ blame: "ambiguous", confidence: "low" });
    const nine = verdictOf([ambiguous, ...Array.from({ length: 9 }, (_, n) => sdk(n))]);
    expect(nine.budget).toMatchObject({ ambiguous: 1, ambiguousShare: 0.1, degraded: false });
    const eight = verdictOf([ambiguous, ...Array.from({ length: 8 }, (_, n) => sdk(n))]);
    expect(eight.budget.degraded).toBe(true);
    expect(eight.notes.join("\n")).toContain("degraded");
    expect(formatVerdict(eight)).toContain("degraded");
    expect(verdictOf([]).budget).toMatchObject({ ambiguous: 0, ambiguousShare: 0, degraded: false, quarantined: 0, pairsJudged: 36 });
  });
});

describe("baseline", () => {
  const sdk = finding();
  const entry = (expires?: string) => ({ fingerprint: mergeByCause([sdk], KEYS)[0]!.finding.fingerprint, first_seen: "2026-11-01", last_seen: "2026-11-01", reason: "accepted until the SDK release", ...(expires ? { expires } : {}) });
  const baseline = (expires?: string): Baseline => ({ schema: "lockstep.baseline/v1", entries: [entry(expires)] });

  it("a baselined finding does not fail the run and is listed apart", () => {
    const verdict = verdictOf([sdk], { baseline: baseline("2026-12-31") });
    expect(verdict.result).toBe("pass");
    expect(exitCodeOf(verdict)).toBe(0);
    expect(verdict.findings).toEqual([]);
    expect(verdict.baselined.map((row) => row.code)).toEqual([sdk.code]);
    expect(verdict.expired).toEqual([]);
  });

  it("from its expires day on the finding fails the run again and is listed under expired", () => {
    for (const today of ["2026-12-31", "2027-01-15"]) {
      const verdict = verdictOf([sdk], { baseline: baseline("2026-12-31"), today });
      expect(verdict.result).toBe("fail");
      expect(verdict.gating).toHaveLength(1);
      expect(verdict.expired.map((row) => row.fingerprint)).toEqual(verdict.gating);
      expect(verdict.findings.map((row) => row.fingerprint)).toEqual(verdict.gating);
      expect(verdict.baselined).toEqual([]);
      expect(verdict.notes.join("\n")).toContain("expired");
    }
    expect(verdictOf([sdk], { baseline: baseline("2026-12-31"), today: "2026-12-30" }).result).toBe("pass");
  });

  it("the suppression is the kernel's applyBaseline on the merged findings", () => {
    const merged = mergeByCause([sdk], KEYS).map((row) => row.finding);
    expect(applyBaseline(merged, baseline(), TODAY).suppressed).toHaveLength(1);
  });

  it("an update with a reason goes through updateBaseline: failing findings get an entry, advisory ones do not", () => {
    const advisory = finding({ code: "LS-REQ-BODY-UNDECLARED", kind: "body-undeclared" });
    const second = finding({ subject: "sdk:go" });
    const before = verdictOf([sdk, second, advisory], { baseline: baseline() });
    expect(before.gating).toHaveLength(1);
    const next = nextBaseline(before, baseline(), TODAY, { reason: "known, fix planned", ticket: "ENG-1", expires: "2027-01-31" });
    expect(next.entries).toHaveLength(2);
    expect(next.entries[0]).toMatchObject({ last_seen: TODAY, first_seen: "2026-11-01", reason: "accepted until the SDK release" });
    expect(next.entries[1]).toMatchObject({ fingerprint: before.gating[0], first_seen: TODAY, reason: "known, fix planned", ticket: "ENG-1", expires: "2027-01-31" });
    const after = verdictOf([sdk, second, advisory], { baseline: next });
    expect(after.result).toBe("pass");
    expect(after.baselined).toHaveLength(2);
    // Without a reason nothing is added, and an empty reason is refused by the kernel.
    expect(nextBaseline(before, baseline(), TODAY).entries).toHaveLength(1);
    expect(() => nextBaseline(before, baseline(), TODAY, { reason: " " })).toThrow(/reason/);
  });

  it("an entry no finding matched is named in a note", () => {
    expect(verdictOf([], { baseline: baseline() }).notes.join("\n")).toContain("matched no finding");
  });
});

describe("exit codes", () => {
  it("0 with nothing gating, also when operations are unproven", () => {
    const five = SIX.filter((id) => id !== "go");
    const verdict = verdictOf([], {}, [...allProven(five), ...KEYS.map((key) => notProvable("go", key, "toolchain-missing"))]);
    expect(verdict.result).toBe("pass");
    expect(exitCodeOf(verdict)).toBe(0);
    expect(verdict.notes).toEqual(["6 operation and subject pairs not proven (not-provable: toolchain-missing): go 6"]);
  });

  it("1 with a gating finding", () => {
    expect(exitCodeOf(verdictOf([finding()]))).toBe(1);
  });

  it("2 when nothing was judged, or when the engine says it cannot judge", () => {
    const nothing = verdictOf([], {}, KEYS.flatMap((key) => SIX.map((id) => notProvable(id, key, "toolchain-missing"))));
    expect(nothing.result).toBe("cannot-judge");
    expect(nothing.ok).toBe(false);
    expect(nothing.cannotJudge).toContain("no operation was judged");
    expect(exitCodeOf(nothing)).toBe(2);
    const unreachable = verdictOf([finding()], { cannotJudge: "the target is unreachable" });
    expect(unreachable.result).toBe("cannot-judge");
    expect(exitCodeOf(unreachable)).toBe(2);
    expect(formatVerdict(unreachable)).toContain("CANNOT JUDGE\n  the target is unreachable");
  });

  it("nothing judged and a kit that does not load is 1, not 2", () => {
    const compile = finding({ code: "LS-KIT-COMPILE", kind: "kit-compile", anchors: [] });
    const verdict = verdictOf([compile], {}, KEYS.map((key) => notProvable("ts", key, "load-failed")));
    expect(exitCodeOf(verdict)).toBe(1);
  });
});

describe("the text report", () => {
  it("full coverage and a pass may say verified and 100%", () => {
    expect(formatVerdict(verdictOf([]))).toMatchInlineSnapshot(`
      "lockstep check: PASS

      6 of 6 operations proven on every subject (100%): verified
      provability index 1.00 (per operation: 1 with two or more proven calls on every subject, 0.5 with one, 0 with none)

      subjects (6 subjects, target stand-in):
        ts            6 of 6 proven, 6 judged, 0 not provable
        python        6 of 6 proven, 6 judged, 0 not provable
        python-async  6 of 6 proven, 6 judged, 0 not provable
        go            6 of 6 proven, 6 judged, 0 not provable
        cli           6 of 6 proven, 6 judged, 0 not provable
        mcp           6 of 6 proven, 6 judged, 0 not provable

      engine health: 0 findings blamed on the engine's own input, stand-in or sender (quarantined, never fail the run); 0 ambiguous of 0 shown; 36 operation and subject pairs judged
      requests: 24 sent, 0 refused before sending (GET 12, POST 12)
      "
    `);
  });

  it("partial coverage never says verified or 100%", () => {
    const five = SIX.filter((id) => id !== "go");
    const calls = [...allProven(five), ...KEYS.map((key) => notProvable("go", key, "toolchain-missing"))];
    const text = formatVerdict(verdictOf([finding(), finding({ code: "LS-REQ-BODY-UNDECLARED", kind: "body-undeclared", severity: "low" }), finding({ blame: "input", severity: "info" })], {}, calls));
    expect(text).not.toMatch(/\bverified\b|\b100\s?%/i);
    expect(text).toMatchInlineSnapshot(`
      "lockstep check: FAIL (1 finding fails the run)

      0 of 6 operations proven on every subject
      provability index 0.00 (per operation: 1 with two or more proven calls on every subject, 0.5 with one, 0 with none)
        6 proven on some subjects only

      subjects (6 subjects, target stand-in):
        ts            6 of 6 proven, 6 judged, 0 not provable
        python        6 of 6 proven, 6 judged, 0 not provable
        python-async  6 of 6 proven, 6 judged, 0 not provable
        go            0 of 6 proven, 0 judged, 6 not provable
        cli           6 of 6 proven, 6 judged, 0 not provable
        mcp           6 of 6 proven, 6 judged, 0 not provable

      findings that fail the run (1):
        LS-REQ-BODY-FIELD-DROPPED [fails the run; high; confidence certain] blame sdk, subject sdk:python
          POST /orders
          Request body lacks a field the caller gave on POST /orders (body total): expected 1200, observed nothing.
          executed-wire (sdk:python, exchange 0): POST /v1/orders body {"id":"ord_1"}
          repro: lockstep replay 'POST /orders#required-only' --subject python
          fix:   SDK: send every field the caller gave.
          lsf_40f295518a5e5d72  (lockstep explain LS-REQ-BODY-FIELD-DROPPED)

      advisory findings (1, they do not fail the run):
        LS-REQ-BODY-UNDECLARED [advisory; low; confidence certain] blame sdk, subject sdk:python
          POST /orders
          Request body lacks a field the caller gave on POST /orders (body total): expected 1200, observed nothing.
          executed-wire (sdk:python, exchange 0): POST /v1/orders body {"id":"ord_1"}
          repro: lockstep replay 'POST /orders#required-only' --subject python
          fix:   SDK: send every field the caller gave.
          lsf_c663afbed949cfe4  (lockstep explain LS-REQ-BODY-UNDECLARED)

      not proven, and other notes:
        - 6 operation and subject pairs not proven (not-provable: toolchain-missing): go 6

      engine health: 1 finding blamed on the engine's own input, stand-in or sender (quarantined, never fail the run); 0 ambiguous of 2 shown; 30 operation and subject pairs judged
      requests: 24 sent, 0 refused before sending (GET 12, POST 12)
      "
    `);
  });

  it("every way of falling short keeps the two words out", () => {
    const shortBy: Array<[string, ReturnType<typeof allProven>]> = [
      ["one subject not run", allProven(SIX.slice(0, 5))],
      ["one operation not run", allProven().filter((call) => call.call.operationKey !== KEYS[5])],
      ["one cell failed", [...allProven().filter((call) => !(call.subject === "cli" && call.call.operationKey === KEYS[1])), ran("cli", KEYS[1]!, { findings: [finding({ blame: "cli", subject: "kit:cli" })], stages: stages("pass", { body: "fail" }), proven: false, errorPathOnly: false })]],
      ["nothing ran", []],
    ];
    for (const [label, calls] of shortBy) {
      const text = formatVerdict(verdictOf([], {}, calls));
      expect(text, label).not.toMatch(/\bverified\b|\b100\s?%/i);
      expect(text, label).toMatch(/\d of 6 operations proven on every subject\n/);
    }
    // Every row proven and a gating finding: still not "verified".
    expect(formatVerdict(verdictOf([finding()]))).not.toMatch(/\bverified\b|\b100\s?%/i);
  });

  it("prints the count line, the index, a line per subject and one note per reason", () => {
    const calls = [...allProven(["ts", "python"]), ...KEYS.map((key) => notProvable("go", key, "toolchain-missing")), ...KEYS.slice(0, 2).map((key) => notProvable("cli", key, "no-binding"))];
    const text = formatVerdict(verdictOf([], {}, calls));
    expect(text).toContain("0 of 6 operations proven on every subject\n");
    expect(text).toContain("provability index 0.00");
    for (const id of SIX) expect(text).toMatch(new RegExp(`\\n  ${id} +\\d of 6 proven, \\d judged, \\d not provable`));
    expect(text).toContain("6 operation and subject pairs not proven (not-provable: toolchain-missing): go 6");
    expect(text).toContain("2 operation and subject pairs not proven (not-implemented: no-binding): cli 2");
    expect(text).toContain("(not-run): python-async 6, mcp 6, cli 4");
  });

  it("holds no em dash", () => {
    expect(formatVerdict(verdictOf([finding()]))).not.toContain(String.fromCharCode(0x2014));
  });
});

describe("review fixes: a pair with a failing finding, and a subject nothing was proven for", () => {
  const OP = KEYS[0]!;
  const failing = finding({ operationKey: OP });
  const failedCall = { findings: [failing], stages: stages("pass", { body: "fail" }), proven: false, errorPathOnly: false };

  it("a pair with one proven call and one call with a finding that fails the run is failed, not proven (Clerk: PATCH proven with a gating finding)", () => {
    const thePlan = plan(["ts"]);
    const calls = [...allProven(["ts"]), ran("ts", OP, failedCall)];
    const gateInput = { plan: thePlan, findings: [failing], baseline: EMPTY, today: TODAY };
    const failingSet = failingFingerprints(gateInput);
    expect([...failingSet]).toEqual([failing.fingerprint]);
    const coverage = buildCoverage(thePlan, calls, failingSet);
    expect(coverage.cells.find((cell) => cell.operationKey === OP)).toMatchObject({ state: "failed", proven: 2 });
    expect(coverage.operations.find((row) => row.operation === OP)!.status).toBe("failed");
    // Without the set (the rule before the fix) the same pair read as proven.
    expect(buildCoverage(thePlan, calls).cells.find((cell) => cell.operationKey === OP)!.state).toBe("proven");
    // An advisory finding on a call does not fail a pair that has a proven call.
    const advisory = finding({ operationKey: OP, confidence: "low" });
    const soft = buildCoverage(thePlan, [...allProven(["ts"]), ran("ts", OP, { ...failedCall, findings: [advisory] })], failingFingerprints({ ...gateInput, findings: [advisory] }));
    expect(soft.cells.find((cell) => cell.operationKey === OP)!.state).toBe("proven");
  });

  it("a subject that made calls, proved none and has no finding cannot be judged: exit 2, not a pass", () => {
    const unproven = { findings: [], stages: stages("pass", { decode: "skipped" }), proven: false, errorPathOnly: false };
    const calls = [...allProven(["ts"]), ...KEYS.map((key) => ran("go", key, unproven))];
    const verdict = verdictOf([], { plan: plan(["ts", "go"]) }, calls);
    expect(verdict.result).toBe("cannot-judge");
    expect(exitCodeOf(verdict)).toBe(2);
    expect(verdict.cannotJudge).toMatch(/no call of go \(\d+\) could be proven/);
  });

  it("a subject that did not run at all (a missing toolchain) still leaves the run a pass", () => {
    const calls = [...allProven(["ts"]), ...KEYS.map((key) => notProvable("go", key, "toolchain-missing"))];
    expect(verdictOf([], { plan: plan(["ts", "go"]) }, calls).result).toBe("pass");
  });
});
