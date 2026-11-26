// check-engine/CE-16 (owner PR 5, gate G5-13): the self-test. `check --self-test --json` plants lies
// between each subject and its target and reports how many a green run would have missed. The row
// reads the selfTest object of lockstep.check/v3 (design-pr5.md 3.9) and nothing else of the build:
// { planted, killed, bySubject: { <subject>: { planted, killed, missed[] } }, byClass, noops[] }.
// It measures the judges and the wiring to each subject. It does not prove a subject is correct;
// the mutant catalog (CE-02) is the check that does not take the build's word for its own lies.
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { checkDoc } from "./local.js";
import { absent, canned, cannedTree, exitLine, firstLine, harborSpec, runOnce, SYSTEM } from "./support.js";

export const SELF_TEST_FLAG = "--self-test";
/** The three payment classes of gate G5-01, by their self-test class names (design-pr5.md 3.9 LieClass). */
const PAYMENT_CLASSES = ["wrong-id", "double-send", "dropped-amount"];
const MIN_LIES = 10;
const MIN_CLASSES = 5;
const MIN_SUBJECTS = 2;
const MIN_RATE = 0.9;

interface Tally {
  planted?: number;
  killed?: number;
  missed?: unknown[];
}
export interface SelfTest {
  planted?: number;
  killed?: number;
  bySubject?: Record<string, Tally>;
  byClass?: Record<string, Tally>;
  /** Lies whose planted run was the same as the clean run: the lie changed nothing. Must be reported, and empty. */
  noops?: unknown[] | number;
  /** Subjects no lie was planted on because no sampled call of theirs was proven with nothing planted. */
  unproven?: unknown[];
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export function selfTestOf(doc: unknown): SelfTest | undefined {
  const value = doc && typeof doc === "object" ? (doc as { selfTest?: unknown }).selfTest : undefined;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as SelfTest) : undefined;
}

/** What is wrong with a self-test report, one line each; empty when it meets the rule. */
export function selfTestProblems(report: SelfTest): string[] {
  const problems: string[] = [];
  const subjects = Object.entries(report.bySubject ?? {}).filter(([, tally]) => count(tally.planted) > 0);
  const classes = Object.entries(report.byClass ?? {}).filter(([, tally]) => count(tally.planted) > 0);
  if (count(report.planted) < MIN_LIES) problems.push(`${count(report.planted)} lies planted (at least ${MIN_LIES} needed)`);
  if (classes.length < MIN_CLASSES) problems.push(`lies planted in ${classes.length} classes (at least ${MIN_CLASSES} needed)`);
  if (subjects.length < MIN_SUBJECTS) problems.push(`lies planted on ${subjects.length} subject(s) (at least ${MIN_SUBJECTS} needed)`);
  for (const [subject, tally] of subjects) {
    const planted = count(tally.planted);
    const killed = count(tally.killed);
    if (killed > planted) problems.push(`${subject}: ${killed} killed of ${planted} planted`);
    else if (killed / planted < MIN_RATE) problems.push(`${subject}: ${killed} of ${planted} lies killed (${Math.round((100 * killed) / planted)}%, at least ${MIN_RATE * 100}% needed)`);
    const namedMisses = Array.isArray(tally.missed) ? tally.missed.length : -1;
    if (namedMisses !== planted - killed && killed <= planted) problems.push(`${subject}: ${planted - killed} lies missed, ${namedMisses < 0 ? "none" : namedMisses} named`);
  }
  // A subject the self-test could not measure (no sampled call proven with nothing planted) has no
  // kill rate at all; leaving it out of the tally would pass a self-test that measured nothing on it.
  for (const subject of Array.isArray(report.unproven) ? report.unproven : []) problems.push(`${String(subject)}: not measured (no sampled call of the subject was proven, so no lie was planted on it)`);
  if (report.noops === undefined) problems.push("the report does not say how many lies applied as a no-op (selfTest.noops)");
  else if ((Array.isArray(report.noops) ? report.noops.length : count(report.noops)) > 0) problems.push(`${Array.isArray(report.noops) ? report.noops.length : report.noops} lie(s) applied as a no-op`);
  return problems;
}

export const ce16 = defineCriterion({
  id: "check-engine/CE-16",
  area: "check-engine",
  // v2: a subject in selfTest.unproven is a problem. v1 tallied only subjects with lies planted, so a
  // subject that sent nothing (review of 2026-11-26: a TypeScript SDK that throws before sending) left
  // the tally and the row could pass on the others.
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  timeoutMs: 600_000,
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const result = await runOnce(ctx, "check", [harborSpec(ctx), SELF_TEST_FLAG, "--json"], { timeoutMs: 540_000 });
    const evidence: EvidenceRef[] = [exitLine(`check ${SELF_TEST_FLAG} on Harbor`, result)];
    if (absent(result)) return ctx.fail(`check has no ${SELF_TEST_FLAG} (capability absent): no kill rate exists`, evidence);
    const report = selfTestOf(checkDoc(result));
    if (!report) {
      if (result.exit === 2) return ctx.fail(`check ${SELF_TEST_FLAG} exits 2 and prints no selfTest report: ${firstLine(result.stderr) || firstLine(result.stdout)}`, evidence);
      return ctx.fail(`check ${SELF_TEST_FLAG} --json prints no selfTest object (exit ${result.exit})`, evidence);
    }
    for (const [subject, tally] of Object.entries(report.bySubject ?? {})) evidence.push({ kind: "result", summary: `${subject}: ${count(tally.killed)} of ${count(tally.planted)} lies killed${Array.isArray(tally.missed) && tally.missed.length ? `; missed ${tally.missed.slice(0, 5).map(String).join(", ")}` : ""}` });
    const payment = PAYMENT_CLASSES.map((name) => `${name} ${count(report.byClass?.[name]?.killed)} of ${count(report.byClass?.[name]?.planted)}`);
    evidence.push({ kind: "result", summary: `payment classes (reported, gate G5-01 asks 100% on the mutant catalog): ${payment.join("; ")}` });
    const problems = selfTestProblems(report);
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    return ctx.pass(`${count(report.killed)} of ${count(report.planted)} planted lies killed, at least ${MIN_RATE * 100}% on each of ${Object.keys(report.bySubject ?? {}).length} subjects, every miss named, 0 no-ops`, evidence);
  },
  redFixtures: [
    {
      id: "a-subject-not-measured",
      describe: "every lie planted is killed, but the TypeScript subject proved no call and got no lie",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/check.json": canned(
            1,
            JSON.stringify({
              schema: "lockstep.check/v3",
              ok: false,
              selfTest: {
                planted: 30,
                killed: 30,
                bySubject: { python: { planted: 10, killed: 10, missed: [] }, go: { planted: 10, killed: 10, missed: [] }, cli: { planted: 10, killed: 10, missed: [] } },
                byClass: { "wrong-id": { planted: 6, killed: 6 }, "double-send": { planted: 6, killed: 6 }, "dropped-amount": { planted: 6, killed: 6 }, "response-null": { planted: 6, killed: 6 }, "dropped-rows": { planted: 6, killed: 6 } },
                noops: [],
                unproven: ["ts"],
              },
            }),
          ),
        }),
    },
    {
      id: "half-the-lies-survive",
      describe: "the self-test kills 5 of 10 lies on the CLI subject and still reports",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/check.json": canned(
            0,
            JSON.stringify({
              schema: "lockstep.check/v3",
              ok: true,
              selfTest: {
                planted: 20,
                killed: 15,
                bySubject: { ts: { planted: 10, killed: 10, missed: [] }, cli: { planted: 10, killed: 5, missed: ["wrong-id@POST /v1/orders", "double-send@POST /v1/orders", "dropped-amount@POST /v1/orders", "response-null@GET /v1/customers/{id}", "dropped-rows@GET /v1/customers"] } },
                byClass: { "wrong-id": { planted: 4, killed: 3 }, "double-send": { planted: 4, killed: 3 }, "dropped-amount": { planted: 4, killed: 3 }, "response-null": { planted: 4, killed: 3 }, "dropped-rows": { planted: 4, killed: 3 } },
                noops: [],
              },
            }),
          ),
        }),
    },
    {
      id: "no-op-lies-not-reported",
      describe: "every lie is killed but the report does not say whether a lie changed anything",
      build: (fx) =>
        cannedTree(fx, "tree", {
          "tool/check.json": canned(
            0,
            JSON.stringify({
              schema: "lockstep.check/v3",
              ok: true,
              selfTest: {
                planted: 10,
                killed: 10,
                bySubject: { ts: { planted: 5, killed: 5, missed: [] }, python: { planted: 5, killed: 5, missed: [] } },
                byClass: { "wrong-route": { planted: 2, killed: 2 }, "wrong-id": { planted: 2, killed: 2 }, "double-send": { planted: 2, killed: 2 }, "dropped-amount": { planted: 2, killed: 2 }, "status-change": { planted: 2, killed: 2 } },
              },
            }),
          ),
        }),
    },
  ],
});
