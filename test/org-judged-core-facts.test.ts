// PR 2's facts as candidates (stage J1 sources/facts.ts): the probe's kinds of the family's shown facts, asked at the
// kind's ceiling, with the surface each is about and the artifact that is behind.
import { describe, expect, it } from "vitest";
import { makeFinding } from "../src/findings/index.js";
import type { FactDetail, OrgFact } from "../src/org/facts.js";
import { PROBES, type ProbeContext } from "../src/org/judged/probes.js";
import { adapter, factSurface, staleArtifactOfFact } from "../src/org/judged/sources/facts.js";
import { harborFleet, judgedOptions, testRuntime } from "./fixtures/org-judged/core/harbor.js";

function fact(detail: FactDetail, shown = true): OrgFact {
  const finding = makeFinding({ tool: "org", code: `LS-ORG-${detail.kind.toUpperCase()}`, kind: detail.kind, claim: detail.kind, blame: "ambiguous", subject: "sdk", evidence: [{ class: "artifact-diff", source: "a", file: "https://example.test/a" }, { class: "artifact-diff", source: "b", file: "https://example.test/b" }], severity: "info", confidence: "certain", anchors: [detail.kind] });
  return { kind: detail.kind, finding, detail, shown };
}

const lag = fact({ kind: "generator-input-lag", family: "", generator: "stainless", field: "endpointCount", values: [{ surface: "local/node", value: "40", link: "https://example.test/node" }, { surface: "local/python", value: "52", link: "https://example.test/python" }] });
const release = fact({ kind: "release-lag", surface: "local/python", package: { system: "pypi", name: "harbor-py" }, version: "1.4.0", publishedAt: "2026-01-02T00:00:00Z", ageDays: 338, codeCommitsSince: 12, compareLink: "https://example.test/compare", registryLink: "https://example.test/pypi" });
const hidden = fact({ kind: "api-version-lag", family: "", surface: "local/node", values: [], newest: "2026-01-01" }, false);
const otherFamily = fact({ kind: "generator-input-lag", family: "billing", generator: "stainless", field: "specHash", values: [{ surface: "x/a", value: "1", link: "https://example.test/1" }, { surface: "x/b", value: "2", link: "https://example.test/2" }] });

function context(facts: OrgFact[]): ProbeContext {
  const { inventory } = harborFleet(["node", "python"]);
  return { runtime: testRuntime(), inventory, family: inventory.apis[0]!, facts: { facts, notCompared: [] }, reads: new Map(), options: judgedOptions(), deadline: Date.now() + 60_000 };
}

describe("facts adapter", () => {
  it("takes the probe's kinds of the family's shown facts and asks a judged kind at its ceiling", async () => {
    const probe = PROBES.find((row) => row.id === "generator-input-current")!;
    const out = await adapter(context([lag, release, hidden, otherFamily]), probe);
    expect(out.candidates.map((row) => [row.finding.kind, row.surface, row.finding.severity])).toEqual([["generator-input-lag", "local/node", "high"]]);
    expect(out.candidates[0]!.finding.fingerprint).toBe(lag.finding.fingerprint);
    expect(out.candidates[0]!.detail).toEqual({ kind: "fact", fact: lag });
  });

  it("leaves a fact-basis kind at PR 2's severity", async () => {
    const probe = PROBES.find((row) => row.id === "release-state")!;
    const out = await adapter(context([lag, release]), probe);
    expect(out.candidates.map((row) => [row.finding.kind, row.surface, row.finding.severity])).toEqual([["release-lag", "local/python", "info"]]);
  });

  it("names the surface built from the older input and what it is behind of", () => {
    expect(factSurface(lag)).toBe("local/node");
    expect(staleArtifactOfFact(lag, "sdk-generator-input")).toEqual({ role: "sdk-generator-input", surface: "local/node", what: "built from endpointCount 40", link: "https://example.test/node", against: { what: "endpointCount 52 (local/python)", link: "https://example.test/python" } });
    expect(staleArtifactOfFact(release, "sdk")).toMatchObject({ surface: "local/python", link: "https://example.test/pypi", against: { link: "https://example.test/compare" } });
  });
});
