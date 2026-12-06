// The live-deprecation adapter (design PR 10 stage J2): PR 2's ProbeResult, read and never sent again. A deprecated
// answer on a route the family calls is PR 2's own endpoint-deprecated-live fact as a candidate; a not-found answer is
// evidence on the sdk-calls-undocumented candidate that sends the route, never a finding of its own.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeFinding } from "../src/findings/index.js";
import { deriveFacts } from "../src/org/facts.js";
import { judgedKindOf } from "../src/org/judged/kinds.js";
import { PROBES, type ProbeContext } from "../src/org/judged/probes.js";
import { adapter, withProbeEvidence } from "../src/org/judged/sources/probe.js";
import { DEFAULT_JUDGED_BUDGET, type Candidate } from "../src/org/judged/types.js";
import type { ApiFamily, OrgInventory, OrgSurface, ProbeResult } from "../src/org/types.js";
import type { RuntimeContext } from "../src/runtime/index.js";

const result = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "org-judged", "sources", "probe", "probe-result.json"), "utf8")) as ProbeResult;
const probe = PROBES.find((row) => row.id === "live-deprecation")!;

function surface(name: string, language: string): OrgSurface {
  return {
    id: `harbor/${name}`,
    kind: "sdk",
    language,
    repo: { host: "github.com", owner: "harbor", name, sha: "c".repeat(40), defaultBranch: "main" },
    dir: "",
    otherPackages: [],
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [],
    archived: false,
    pushedAt: "2026-11-01T00:00:00Z",
    description: "",
    manifests: [],
  };
}

const family: ApiFamily = { id: "", name: "harbor", specs: [], surfaces: [surface("harbor-python", "python"), surface("harbor-node", "typescript")] };
const inventory = {
  schema: "lockstep.inventory/v1",
  org: "harbor",
  logins: ["harbor"],
  input: { kind: "org", login: "harbor" },
  scannedAt: "2026-11-30T00:00:00.000Z",
  apis: [family],
  skipped: [],
  limits: { restCalls: 0, rawFetches: 0, registryCalls: 0, gitFetches: 0, clones: 0, wallMs: 0, offline: true, complete: true },
} satisfies OrgInventory;

function context(withProbe: boolean): ProbeContext {
  return {
    runtime: {} as RuntimeContext,
    inventory,
    family,
    facts: { facts: [], notCompared: [] },
    reads: new Map(),
    options: { prove: false, budget: DEFAULT_JUDGED_BUDGET, ...(withProbe ? { probe: result } : {}) },
    deadline: Date.now() + 60_000,
  };
}

describe("the live-deprecation adapter", () => {
  it("gives PR 2's endpoint-deprecated-live fact for the deprecated route the family calls, and nothing else", async () => {
    const out = await adapter(context(true), probe);
    expect(out.notJudged).toEqual([]);
    const pr2 = deriveFacts(inventory, { probe: result }).facts.filter((fact) => fact.kind === "endpoint-deprecated-live");
    expect(pr2).toHaveLength(2);
    expect(out.candidates).toHaveLength(1);
    const [candidate] = out.candidates;
    // The same kernel finding PR 2 makes, so labels and baselines keyed by its fingerprint still hold.
    expect(candidate!.finding).toEqual(pr2.find((fact) => fact.finding.operationKey === "GET /v1/legacy/orders")!.finding);
    expect(candidate).toMatchObject({ family: "", surface: "harbor/harbor-node", operationKey: "GET /v1/legacy/orders", detail: { kind: "fact" } });
    expect(judgedKindOf(candidate!.finding)).toBe("deprecated-still-shipped");
    expect(candidate!.finding.evidence[0]).toMatchObject({ class: "executed-wire", source: "api", file: "https://api.harbor.test/v1/legacy/orders" });
  });

  it("is upstream-absent with 0 candidates without --probe", async () => {
    const out = await adapter(context(false), probe);
    expect(out.candidates).toEqual([]);
    expect(out.notJudged).toEqual([{ family: "", probe: "live-deprecation", code: "upstream-absent", side: "reader", detail: expect.stringContaining("--probe"), evidence: [] }]);
  });
});

describe("withProbeEvidence", () => {
  const undocumented = (on: string, key: string): Candidate => ({
    finding: makeFinding({
      code: "LS-FLEET-SDK-ONLY",
      tool: "fleet",
      kind: "sdk-only",
      claim: `The SDK sends ${key}, which the reference does not list.`,
      blame: "ambiguous",
      subject: `sdk:${on}`,
      operationKey: key,
      evidence: [{ class: "static-resolved", source: `sdk:${on}`, file: "src/notes.ts", line: 8 }],
      severity: "medium",
      confidence: "high",
    }),
    family: "",
    surface: on,
    operationKey: key as Candidate["operationKey"] & string,
  });

  it("adds the not-found answer to the sender's sdk-calls-undocumented candidate and keeps its fingerprint", () => {
    const node = undocumented("harbor/harbor-node", "GET /v1/orders/{id}/notes");
    const python = undocumented("harbor/harbor-python", "GET /v1/orders/{id}/notes");
    const out = withProbeEvidence([node, python], result);
    expect(out).toHaveLength(2);
    expect(out[0]!.finding.fingerprint).toBe(node.finding.fingerprint);
    expect(out[0]!.finding.evidenceClass).toBe(node.finding.evidenceClass);
    expect(out[0]!.finding.evidence.at(-1)).toEqual({ class: "executed-wire", source: "api", file: "https://api.harbor.test/v1/orders/1/notes", excerpt: "HTTP 404 for GET /v1/orders/{order_id}/notes" });
    // The observation names its callers; the python SDK is not one of them.
    expect(out[1]).toBe(python);
    // Adding it twice adds nothing.
    expect(withProbeEvidence(out, result)[0]!.finding.evidence).toHaveLength(out[0]!.finding.evidence.length);
  });

  it("never touches another kind and never makes a candidate of its own", () => {
    const other: Candidate = { ...undocumented("harbor/harbor-node", "GET /v1/orders/{id}/notes"), finding: makeFinding({ ...undocumented("harbor/harbor-node", "GET /v1/orders/{id}/notes").finding, code: "LS-FLEET-MISSING", kind: "missing-in-sdk" }) };
    expect(withProbeEvidence([other], result)).toEqual([other]);
    expect(withProbeEvidence([], result)).toEqual([]);
    expect(withProbeEvidence([other], undefined)).toEqual([other]);
  });
});
