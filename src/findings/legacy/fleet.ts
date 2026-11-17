// Read-only adapter: `lockstep fleet --json` (lockstep.fleet/v1) to kernel findings.
// One kernel finding per surface on the wrong side: a route missing in three SDKs is three
// defects with three owners. PR 10 deletes this with routes/fleet.ts (bench/data/kernel-debt.json).
import type { FleetReport } from "../../routes/fleet.js";
import type { Blame, Confidence, EvidenceClass, Finding, Severity } from "../types.js";
import { makeFinding } from "../fingerprint.js";
import { asArray, asObject, codePart, num, sentence, str } from "./read.js";

type FleetFinding = FleetReport["findings"][number];

const SDK_KINDS = new Set(["missing-in-sdk", "verb-drift", "prefix-drift", "param-drift", "sdk-only"]);
const RELEASE_KINDS = new Set(["unreleased-changes", "stale-release", "not-published"]);
const INPUT_KINDS = new Set(["low-confidence", "not-judged"]);

function blameOf(kind: string): Blame {
  if (SDK_KINDS.has(kind) || RELEASE_KINDS.has(kind)) return "sdk";
  if (kind === "undocumented") return "docs";
  if (INPUT_KINDS.has(kind)) return "input";
  return "ambiguous";
}

function severity(value: unknown): Severity {
  return value === "high" || value === "medium" || value === "low" ? value : "info";
}

function confidenceOf(kind: string, evidenceClass: EvidenceClass): Confidence {
  if (kind === "low-confidence") return "low";
  return evidenceClass === "registry-fact" ? "high" : "medium";
}

export function fromFleetJson(json: unknown): Finding[] {
  const doc = asObject(json, "fleet --json output");
  if (doc.schema !== "lockstep.fleet/v1") throw new Error(`fleet --json output must have schema lockstep.fleet/v1, got ${String(doc.schema)}`);
  const out: Finding[] = [];
  for (const [index, value] of asArray(doc.findings, "fleet findings").entries()) {
    const row = asObject(value, `fleet finding ${index}`) as Partial<FleetFinding> & Record<string, unknown>;
    const kind = str(row.kind) ?? "unknown";
    const blame = blameOf(kind);
    // Release facts come from a package registry; everything else was read from source text.
    const evidenceClass: EvidenceClass = RELEASE_KINDS.has(kind) ? "registry-fact" : "static-lexical";
    const routes = Array.isArray(row.operations) ? row.operations.map((route) => String(route)).sort() : [];
    const evidence = (Array.isArray(row.evidence) ? row.evidence : []).map((item) => {
      const cell = asObject(item, `fleet finding ${index} evidence`);
      return {
        class: evidenceClass,
        source: str(cell.surface) ?? "fleet",
        ...(str(cell.file) ? { file: str(cell.file) } : {}),
        // Line 0 marks a spec route the reader could not place; it is not a line.
        ...(num(cell.line) ? { line: num(cell.line) } : {}),
        ...(str(cell.anchor) ? { anchor: str(cell.anchor) } : str(cell.where) ? { anchor: str(cell.where) } : {}),
      };
    });
    const surfaces = Array.isArray(row.surfaces) && row.surfaces.length ? row.surfaces.map((surface) => String(surface)) : ["fleet"];
    for (const surface of surfaces) {
      // An undocumented route is the docs' defect, whatever SDK surfaces it was seen in.
      const subject = blame === "docs" ? "docs" : surface;
      out.push(
        makeFinding({
          code: `LS-FLEET-${codePart(kind)}`,
          tool: "fleet",
          kind,
          claim: sentence(str(row.title), str(row.detail)),
          blame,
          subject,
          evidence: evidence.length ? evidence : [{ class: evidenceClass, source: surface }],
          severity: severity(row.severity),
          confidence: confidenceOf(kind, evidenceClass),
          anchors: [...routes.map((route) => `route:${route}`), ...(blame === "docs" ? [`seen-in:${surface}`] : [])],
        }),
      );
    }
  }
  return out;
}
