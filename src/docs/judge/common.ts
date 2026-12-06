// Block helpers the docs judges share: a block as evidence, a docs claim, the group of a block, and the
// not-judged reason of a block outside the request judges.
import type { Evidence } from "../../findings/types.js";
import type { OperationKey } from "../../match/key.js";
import type { ArtifactClaim, ClaimAspect, ClaimValue } from "../../triangulate/claims.js";
import type { DocBlock, ExampleGroup } from "../types.js";
import type { NotJudgedReason } from "./types.js";


/** The docs block as evidence: page, line, the lowered span as the excerpt (at most 240 characters). */
export function blockEvidence(block: DocBlock, klass: Evidence["class"], span?: { start: number; end: number }): Evidence {
  const text = span ? block.code.slice(span.start, span.end) : block.code;
  const line = (block.anchor.line ?? 1) + (span ? countNewlines(block.code.slice(0, span.start)) : 0);
  return { class: klass, source: "docs", file: block.anchor.page, line, anchor: block.id, excerpt: text.trim().slice(0, 240) };
}

function countNewlines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) n += 1;
  return n;
}

/** A claim the docs make. Lineage "docs" until triangulate/lineage.ts says otherwise. */
export function docsClaim(operation: OperationKey, aspect: ClaimAspect, name: string | undefined, value: ClaimValue, evidence: Evidence): ArtifactClaim {
  return { artifact: "docs", operation, aspect, ...(name !== undefined ? { name } : {}), value, evidenceClass: evidence.class, evidence, lineage: "docs" };
}

/** The group a block is a request or response of. */
export function groupOf(groups: readonly ExampleGroup[], blockId: string): ExampleGroup | undefined {
  return groups.find((group) => group.requests.some((block) => block.id === blockId) || group.responses.some((block) => block.id === blockId));
}

/** A not-judged row for a block whose kind or host is outside a request judge, or undefined when it is in. */
export function outsideReason(block: DocBlock): NotJudgedReason | undefined {
  if (block.contract.check === "skip") return "skipped-by-contract";
  if (block.kind !== "api" && block.kind !== "response-sample") return "not-api";
  if (block.hostClass === "localhost") return "host-localhost";
  if (block.hostClass === "third-party") return "host-third-party";
  return undefined;
}
