// Review nit N6 (z-fix-close): a cause-group head lists at most 24 evidence items, and its evidence class is the
// weakest of that list. A member whose only weak item falls past the 24th must still make the head that weak, so the
// ledger is not asked at a stronger class than the group's weakest member.
import { describe, expect, it } from "vitest";
import { makeFinding } from "../src/findings/index.js";
import { causeGroups, groupByCause } from "../src/org/judged/cause.js";
import { judgedKindOf } from "../src/org/judged/kinds.js";
import type { JudgedFinding } from "../src/org/judged/types.js";

function pathDrift(name: string, line: number, evidenceClass: "static-resolved" | "inferred"): JudgedFinding {
  const sent = `GET /api/v1/${name}`;
  const finding = makeFinding({ tool: "fleet", code: "LS-FLEET-PATH-DRIFT", kind: "path-drift", claim: `sends ${sent}`, blame: "sdk", subject: "sdk:node", operationKey: `GET /v1/${name}`, evidence: [{ class: evidenceClass, source: "sdk:node", file: "client.ts", line, excerpt: sent }], severity: "medium", confidence: "high", anchors: [`path:${sent}`] });
  return { finding, kind: judgedKindOf(finding)!, family: "", surface: "local/node", basis: "finding", disposition: "shown" };
}

describe("cause-group head evidence class", () => {
  it("is the weakest class of all members, also when the weak item is past the 24 listed", () => {
    const members = Array.from({ length: 30 }, (_, index) => pathDrift(`r${String(index).padStart(2, "0")}`, index + 1, index === 27 ? "inferred" : "static-resolved"));
    const [group] = causeGroups(groupByCause(members, []));
    expect(group!.members).toHaveLength(30);
    expect(group!.head.finding.evidence).toHaveLength(24);
    expect(group!.head.finding.evidenceClass).toBe("inferred");
  });

  it("keeps the first 24 items when the weakest class is among them", () => {
    const members = Array.from({ length: 30 }, (_, index) => pathDrift(`r${String(index).padStart(2, "0")}`, index + 1, index === 3 ? "inferred" : "static-resolved"));
    const [group] = causeGroups(groupByCause(members, []));
    expect(group!.head.finding.evidence.map((item) => item.line)).toEqual(Array.from({ length: 24 }, (_, index) => index + 1));
    expect(group!.head.finding.evidenceClass).toBe("inferred");
  });

  it("keeps a weak item that sits where a stronger item of another member already sits", () => {
    // Five path drifts with one signature make a prefix group (rule B); the last one's only item sits where the first's does.
    const members = ["r0", "r1", "r2", "r3", "r4"].map((name, index) => pathDrift(name, index + 1, "static-resolved"));
    const strong = members[0]!.finding.evidence[0]!;
    const last = members[4]!;
    members[4] = { ...last, finding: { ...last.finding, evidence: [{ ...strong, class: "inferred" }], evidenceClass: "inferred" } };
    const [group] = causeGroups(groupByCause(members, []));
    expect(group!.members).toHaveLength(5);
    expect(group!.head.finding.evidence).toHaveLength(5);
    expect(group!.head.finding.evidenceClass).toBe("inferred");
  });
});
