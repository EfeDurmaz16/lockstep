// The evidence check (design PR 10 section 4.5, bench row FR-10). A judged finding may be shown only when a person can
// open each side it names and see the route there: for each side (the surface on the wrong side and the reference
// side) an evidence item with a file and a line above 0 whose text holds the first path segment of the operation it
// is about. A finding that is not about an operation (a PR 2 fact) needs two evidence links instead, PR 2's own rule.
// A finding that fails is hidden as evidence-incomplete; its line is never repaired by guessing.
import type { Evidence, Finding } from "../../findings/index.js";

export interface EvidenceVerdict {
  ok: boolean;
  /** The sides with no item that carries the route, or the reason a fact fails. Empty when ok. */
  missing: string[];
}

export interface EvidenceCheckContext {
  /** The operation keys the finding stands for: its own, or for a root-cause head the keys of its members. */
  operations: readonly string[];
  /** Sides that must be present even when the finding carries no evidence item for them (the reference side). */
  sides?: readonly string[];
  /** The text of the line an item points at, or undefined when the file cannot be read (a URL, a file not kept). */
  lineText(item: Evidence): string | undefined;
}

/**
 * The first path segment of an operation key with every hole removed, as the bench reads it (FR-10):
 * "GET /v1/orders/{id}" gives "v1", "GET /{id}/items" gives "items". undefined for a key with no static segment.
 */
export function firstSegment(operationKey: string): string | undefined {
  const path = operationKey.slice(operationKey.indexOf(" ") + 1);
  return path
    .replace(/\{[^}]*\}/g, "")
    .split("/")
    .filter(Boolean)[0];
}

const HTTPS = /^https:\/\//i;

const URL_FILE = /^https?:\/\//i;

/**
 * Whether one item lets a person see the route: a file, a line above 0, and the text of that line, read from the file,
 * that holds one of the segments. Only a page fetched by URL, which this check cannot open, is taken at its excerpt
 * (the line as the page was read). A local file that cannot be opened fails: an excerpt the adapter wrote is not the
 * line a person would see.
 */
function carriesRoute(item: Evidence, segments: readonly string[], lineText: EvidenceCheckContext["lineText"]): boolean {
  if (!item.file || !item.line || item.line <= 0) return false;
  const text = lineText(item) ?? (URL_FILE.test(item.file) ? item.excerpt : undefined) ?? "";
  return segments.some((segment) => text.includes(segment));
}

export function checkEvidence(finding: Pick<Finding, "evidence" | "blame" | "fingerprint">, ctx: EvidenceCheckContext): EvidenceVerdict {
  const missing: string[] = [];
  if (!finding.blame) missing.push("blame");
  if (!finding.fingerprint) missing.push("fingerprint");
  const segments = [...new Set(ctx.operations.map(firstSegment).filter((segment): segment is string => segment !== undefined))];
  if (!ctx.operations.length) {
    const links = finding.evidence.filter((item) => item.file !== undefined && HTTPS.test(item.file)).length;
    if (links < 2) missing.push(`two evidence links (have ${links})`);
    return { ok: missing.length === 0, missing };
  }
  if (!segments.length) {
    missing.push("a static path segment to look for");
    return { ok: false, missing };
  }
  const sides = [...new Set([...finding.evidence.map((item) => item.source), ...(ctx.sides ?? [])])].sort();
  for (const side of sides) {
    const items = finding.evidence.filter((item) => item.source === side);
    if (!items.some((item) => carriesRoute(item, segments, ctx.lineText))) missing.push(side);
  }
  return { ok: missing.length === 0, missing };
}
