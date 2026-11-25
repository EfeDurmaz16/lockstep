/**
 * The facts report: the inventory, the facts (shown first), what was not compared, the probe result and the fixed
 * notes, as one JSON document (lockstep.org-facts/v1). The HTML and text renderers read only this document, so
 * every format lists the same facts.
 *
 * toJson is deterministic for one snapshot: keys sorted, two-space indent, one trailing newline.
 */
import { canonicalJson } from "../../corpus-registry.js";
import { FACT_KINDS, type NotCompared, type OrgFact } from "../facts.js";
import type { OrgInventory, ProbeResult } from "../types.js";
import { REPORT_NOTES } from "./wording.js";

export interface OrgFactsReport {
  schema: "lockstep.org-facts/v1";
  tool: { name: "lockstep"; version: string };
  generatedAt: string;
  /** The command line as typed (without secrets), for the footer. */
  command?: string;
  inventory: OrgInventory;
  /** Every surface id across the API families, in family order: an index for readers that do not walk inventory.apis. */
  surfaces: string[];
  /** Shown first, each group sorted by kind then surface. */
  facts: OrgFact[];
  notCompared: NotCompared[];
  probe?: ProbeResult;
  /** What this report does not contain, as fixed sentences (no call-site reading, no judgments, no score). */
  notes: string[];
}

function factSurface(fact: OrgFact): string {
  const detail = fact.detail;
  if ("surface" in detail) return detail.surface;
  if (detail.kind === "manifest-endpoint-gap") return detail.lacks;
  if (detail.kind === "generator-input-lag") return detail.values[0]?.surface ?? "";
  return detail.operationKey;
}

/** Shown facts first; inside each group by kind (the FACT_KINDS order), then surface, then fingerprint. */
export function orderFacts(facts: readonly OrgFact[]): OrgFact[] {
  return [...facts].sort(
    (a, b) =>
      Number(b.shown) - Number(a.shown) ||
      FACT_KINDS.indexOf(a.kind) - FACT_KINDS.indexOf(b.kind) ||
      (factSurface(a) < factSurface(b) ? -1 : factSurface(a) > factSurface(b) ? 1 : 0) ||
      (a.finding.fingerprint < b.finding.fingerprint ? -1 : a.finding.fingerprint > b.finding.fingerprint ? 1 : 0),
  );
}

function orderNotCompared(rows: readonly NotCompared[]): NotCompared[] {
  const rowKey = (row: NotCompared): string => `${row.family}\0${FACT_KINDS.indexOf(row.what).toString().padStart(2, "0")}\0${row.reason}\0${row.surfaces.join(",")}\0${row.detail}`;
  const seen = new Set<string>();
  return [...rows].sort((a, b) => (rowKey(a) < rowKey(b) ? -1 : rowKey(a) > rowKey(b) ? 1 : 0)).filter((row) => !seen.has(rowKey(row)) && Boolean(seen.add(rowKey(row))));
}

export function buildFactsReport(
  inventory: OrgInventory,
  derived: { facts: OrgFact[]; notCompared: NotCompared[] },
  extra: { probe?: ProbeResult; version: string; now: Date; command?: string },
): OrgFactsReport {
  return {
    schema: "lockstep.org-facts/v1",
    tool: { name: "lockstep", version: extra.version },
    generatedAt: extra.now.toISOString(),
    ...(extra.command ? { command: extra.command } : {}),
    inventory,
    surfaces: inventory.apis.flatMap((family) => family.surfaces.map((surface) => surface.id)),
    facts: orderFacts(derived.facts),
    notCompared: orderNotCompared(derived.notCompared),
    ...(extra.probe ? { probe: extra.probe } : {}),
    notes: [...REPORT_NOTES],
  };
}

/** Two-space JSON with sorted keys and a trailing newline; the same input always gives the same bytes. */
export function toJson(report: unknown): string {
  return `${JSON.stringify(JSON.parse(canonicalJson(report)), null, 2)}\n`;
}
