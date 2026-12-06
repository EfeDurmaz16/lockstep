// One cause, one finding (design PR 10 section 4.4): cases A to D.
import { describe, expect, it } from "vitest";
import { makeFinding, type Finding } from "../src/findings/index.js";
import { causeGroups, driftSignature, groupByCause } from "../src/org/judged/cause.js";
import { judgedKindOf } from "../src/org/judged/kinds.js";
import type { JudgedFinding } from "../src/org/judged/types.js";
import type { AbsenceProof } from "../src/read/claims/absence.js";

function judged(finding: Finding, surface: string): JudgedFinding {
  return { finding, kind: judgedKindOf(finding)!, family: "", surface, basis: "finding", disposition: "shown" };
}

function missing(surface: string, key: string): JudgedFinding {
  return judged(makeFinding({ tool: "fleet", code: "LS-FLEET-MISSING-IN-SDK", kind: "missing-in-sdk", claim: `no ${key}`, blame: "sdk", subject: `sdk:${surface}`, operationKey: key, evidence: [{ class: "absence-proof", source: `sdk:${surface}`, file: "index.js", line: 3, excerpt: key }], severity: "high", confidence: "high" }), surface);
}

function proof(region: string, manifest: AbsenceProof["manifest"]): AbsenceProof {
  return { region, regionClosed: true, witness: [], manifest, graphShare: 1, proven: true };
}

function pathDrift(surface: string, key: string, sent: string): JudgedFinding {
  return judged(makeFinding({ tool: "fleet", code: "LS-FLEET-PATH-DRIFT", kind: "path-drift", claim: `sends ${sent}`, blame: "sdk", subject: `sdk:${surface}`, operationKey: key, evidence: [{ class: "static-resolved", source: `sdk:${surface}`, file: "client.ts", line: 4, excerpt: sent }], severity: "medium", confidence: "high", anchors: [`path:${sent}`] }), surface);
}

describe("groupByCause", () => {
  it("A. a lag finding takes the missing operations its surface's answer key omits", () => {
    const lag = judged(makeFinding({ tool: "org", code: "LS-ORG-GENERATOR-INPUT-LAG", kind: "generator-input-lag", claim: "node was built from an older spec.", blame: "ambiguous", subject: "sdk", evidence: [{ class: "artifact-diff", source: "sdk:node", file: "https://example.test/a" }], severity: "high", confidence: "certain" }), "local/node");
    const taken = [missing("local/node", "GET /v1/a"), missing("local/node", "GET /v1/b")];
    const listed = missing("local/node", "GET /v1/c");
    const other = missing("local/python", "GET /v1/a");
    const absence = new Map<string, AbsenceProof>([...taken.map((row) => [row.finding.fingerprint, proof("a", "omits-it")] as const), [listed.finding.fingerprint, proof("a", "none")], [other.finding.fingerprint, proof("a", "omits-it")]]);
    const out = groupByCause([lag, ...taken, listed, other], [], { absence });
    const head = out.find((row) => row.finding.fingerprint === lag.finding.fingerprint)!;
    expect(head.members).toEqual(taken.map((row) => row.finding.fingerprint).sort());
    expect(head.finding.claim).toBe("node was built from an older spec, and lacks 2 operations the newer input has (GET /v1/a, GET /v1/b).");
    for (const row of taken) expect(out.find((item) => item.finding.fingerprint === row.finding.fingerprint)).toMatchObject({ disposition: "hidden", hiddenBecause: "grouped-under-cause", cause: lag.finding.fingerprint });
    expect(out.find((item) => item.finding.fingerprint === listed.finding.fingerprint)?.disposition).toBe("shown");
    expect(out.find((item) => item.finding.fingerprint === other.finding.fingerprint)?.disposition).toBe("shown");
    expect(out).toHaveLength(5);
  });

  it("B. five path drifts with one signature on one surface become one prefix-drift head; four do not", () => {
    const five = ["a", "b", "c", "d", "e"].map((name) => pathDrift("local/node", `GET /v1/${name}`, `GET /api/v1/${name}`));
    expect(driftSignature(five[0]!.finding)).toBe("+api");
    const out = groupByCause(five, []);
    const heads = causeGroups(out);
    expect(heads).toHaveLength(1);
    expect(heads[0]!.head.finding).toMatchObject({ tool: "org", code: "LS-ORG-PREFIX-DRIFT", kind: "prefix-drift", anchors: ["surface:local/node", "prefix:+api"] });
    expect(heads[0]!.head.kind).toBe("verb-or-path-differs");
    expect(heads[0]!.members).toHaveLength(5);
    expect(groupByCause(five.slice(0, 4), []).filter((row) => row.members)).toHaveLength(0);
  });

  it("C. ten missing operations in one region the surface sends nothing in become one head", () => {
    const ten = Array.from({ length: 10 }, (_, index) => missing("local/node", `GET /v1/shipments/x${index}`));
    const absence = new Map(ten.map((row) => [row.finding.fingerprint, proof("shipments", "none")] as const));
    const out = groupByCause(ten, [], { absence, regionRequests: () => 0 });
    const [group] = causeGroups(out);
    expect(group!.head.finding).toMatchObject({ code: "LS-ORG-MISSING-IN-SDK", kind: "missing-in-sdk", anchors: ["surface:local/node", "region:shipments"] });
    expect(group!.members).toHaveLength(10);
    expect(causeGroups(groupByCause(ten, [], { absence, regionRequests: () => 1 }))).toHaveLength(0);
  });

  it("D. the same operation missing on several surfaces stays one finding per surface", () => {
    const rows = ["local/node", "local/python", "local/go"].map((surface) => missing(surface, "GET /v1/a"));
    const absence = new Map(rows.map((row) => [row.finding.fingerprint, proof("a", "none")] as const));
    const out = groupByCause(rows, [], { absence, regionRequests: () => 0 });
    expect(out).toEqual(rows);
  });
});
