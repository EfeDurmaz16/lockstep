// The surface-audit adapter (design PR 10 stage J2): PR 9's audit of hand-built CLIs and MCP servers, its findings
// passed through unchanged (blame read from PR 9, never computed: X20), its "not audited" as one typed row. The
// fixtures are a recorded PR 9 report and a synthetic Harbor MCP server; no binary starts and nothing is fetched.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROBES, type ProbeContext } from "../src/org/judged/probes.js";
import type { FamilyReference } from "../src/org/judged/reference.js";
import { adapter, auditToJudged } from "../src/org/judged/sources/surface-audit.js";
import { DEFAULT_JUDGED_BUDGET } from "../src/org/judged/types.js";
import type { ApiFamily, OrgInventory, OrgSurface } from "../src/org/types.js";
import { readSdk, type ReadResult } from "../src/read/index.js";
import { referenceFromSpec } from "../src/read/reference.js";
import { loadSpecView } from "../src/read/spec-view.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import type { SurfaceAuditReport } from "../src/surface-audit/types.js";

const fixture = join(import.meta.dirname, "fixtures", "org-judged", "sources", "surface-audit");
const recorded = JSON.parse(readFileSync(join(fixture, "report.json"), "utf8")) as SurfaceAuditReport;
const probe = PROBES.find((row) => row.id === "handbuilt-surface-current")!;
const at = { family: "", surface: "harbor/harbor-mcp", probe: probe.id };

function surface(name: string, extra: Partial<OrgSurface> = {}): OrgSurface {
  return {
    id: `harbor/${name}`,
    kind: "mcp",
    language: "typescript",
    repo: { host: "github.com", owner: "harbor", name, sha: "b".repeat(40), defaultBranch: "main" },
    dir: "",
    otherPackages: [],
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [],
    archived: false,
    pushedAt: "2026-11-01T00:00:00Z",
    description: "",
    manifests: [],
    ...extra,
  };
}

function context(family: ApiFamily, reads: Map<string, ReadResult>, reference?: FamilyReference): ProbeContext {
  return {
    runtime: createRuntimeContext({ cwd: fixture, processEnv: {} }),
    inventory: { apis: [family] } as OrgInventory,
    family,
    facts: { facts: [], notCompared: [] },
    reads,
    ...(reference ? { reference } : {}),
    options: { prove: false, budget: DEFAULT_JUDGED_BUDGET },
    deadline: Date.now() + 60_000,
  };
}

describe("auditToJudged over a recorded PR 9 report", () => {
  it("passes each finding through unchanged, blame and severity included", () => {
    const out = auditToJudged(recorded, at);
    expect(out.notJudged).toEqual([]);
    expect(out.candidates.map((row) => row.finding)).toEqual(recorded.findings);
    expect(out.candidates.map((row) => [row.finding.kind, row.finding.blame, row.operationKey, row.surface])).toEqual([
      ["entry-calls-deprecated", "mcp", "DELETE /v1/orders/{id}", "harbor/harbor-mcp"],
      ["entry-calls-unknown", "ambiguous", "POST /v1/orders/{id}/refund", "harbor/harbor-mcp"],
    ]);
  });

  it("turns a report PR 9 did not audit into one row, with PR 4's own code when the source was not judged", () => {
    const notAudited = (code: NonNullable<SurfaceAuditReport["notAudited"]>["code"], detail: string): SurfaceAuditReport => ({ ...recorded, audited: false, notAudited: { code, detail }, findings: [] });
    const abstained = auditToJudged(notAudited("source-not-judged", "1 of 4 sites read, under the 0.8 bar (call-style-unread); 1 of 4 entries reach a request or are local-only"), at);
    expect(abstained.candidates).toEqual([]);
    expect(abstained.notJudged).toEqual([{ ...at, code: "call-style-unread", side: "reader", detail: expect.stringMatching(/^not audited: 1 of 4 sites read.*\(source-not-judged\)$/), evidence: [] }]);
    expect(auditToJudged(notAudited("no-reference", "nothing to compare against"), at).notJudged[0]).toMatchObject({ code: "no-reference", side: "input" });
    expect(auditToJudged(notAudited("hosted-no-source-no-token", "a hosted server"), at).notJudged[0]).toMatchObject({ code: "no-source-in-repo", side: "source" });
  });
});

describe("the handbuilt-surface-current adapter", () => {
  it("audits a hand-built MCP server on its checkout against the family's reference", async () => {
    const mcp = surface("harbor-mcp");
    const family: ApiFamily = { id: "", name: "harbor", specs: [], surfaces: [mcp] };
    const read = await readSdk(join(fixture, "harbor-mcp"), { label: "harbor-mcp" });
    const view = loadSpecView([join(fixture, "harbor.yaml")]);
    const reference: FamilyReference = { family: "", model: referenceFromSpec(view), from: { kind: "user-spec", link: "harbor.yaml" }, operations: view.operations.length, coverage: 1, deprecated: new Set(["DELETE /v1/orders/{id}"]) };
    const out = await adapter(context(family, new Map([[mcp.id, read]]), reference), probe);
    expect(out.notJudged).toEqual([]);
    expect(out.candidates.map((row) => [row.surface, row.finding.tool, row.finding.kind, row.finding.blame])).toEqual([
      [mcp.id, "audit-surface", "entry-calls-deprecated", "mcp"],
      [mcp.id, "audit-surface", "entry-calls-unknown", "ambiguous"],
    ]);
    expect(out.candidates.map((row) => row.finding.fingerprint)).toEqual(recorded.findings.map((finding) => finding.fingerprint));
  });

  it("is upstream-absent with 0 candidates when no hand-built CLI or MCP server was read", async () => {
    const generated = surface("harbor-cli", { kind: "cli", generator: { generator: "stainless", confidence: "certain", markers: [], also: [] } });
    const out = await adapter(context({ id: "", name: "harbor", specs: [], surfaces: [generated] }, new Map()), probe);
    expect(out.candidates).toEqual([]);
    expect(out.notJudged).toEqual([{ family: "", probe: probe.id, code: "upstream-absent", side: "reader", detail: "no hand-built CLI or MCP server of this API was read", evidence: [] }]);
  });
});
