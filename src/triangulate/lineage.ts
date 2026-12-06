// Lineage: which artifacts are one voice (design PR 9 section 4.6). Two artifacts built from the same input
// repeat each other, so counting both would let one source outvote another. The spec and everything
// generated from that exact spec are one voice; artifacts generated from another spec are one voice per
// spec; a hand-written artifact is its own voice.
import type { ArtifactId, LineageFacts } from "./claims.js";

/** How deep a chain of delegating surfaces is followed (a CLI that wraps an SDK that wraps an SDK). */
const MAX_DELEGATION = 8;

function isSpecPointer(pointer: string | undefined, facts: LineageFacts): boolean {
  if (!pointer || !facts.spec) return false;
  return pointer === facts.spec.digest || pointer === facts.spec.url;
}

/** "spec" when the pointer names the spec, "gen:<pointer>" when it names another one, undefined for no pointer. */
function fromPointer(pointer: string | undefined, facts: LineageFacts): string | undefined {
  if (!pointer) return undefined;
  return isSpecPointer(pointer, facts) ? "spec" : `gen:${pointer}`;
}

/**
 * The lineage of one artifact, by the rules of section 4.6, in order:
 * - "spec" is "spec"; "api" is "api".
 * - "docs": a claim from a page marked reference-generated takes the lineage of the spec the site advertises
 *   (built.docs.fromSpec): "spec" when that is the spec, else "gen:" + it. Any other docs claim is "docs".
 * - A CLI or MCP entry that delegates to a sibling SDK (built[artifact].delegatesTo) has the sibling's lineage.
 * - A surface whose manifest names the spec's digest or URL is "spec"; one naming another spec X is "gen:" + X.
 * - A surface with a generator, no spec pointer and a route-set hash is "gen:<generator>:<hash>", so surfaces of
 *   one org with the same generator and equal route sets are one voice. With no route-set hash it is
 *   "gen:<generator>[:<apiVersion>]": same generator and API version, one voice. A generator named "none" or
 *   "hand-written" is no generator.
 * - Anything else is its own artifact id.
 */
export function lineageOf(artifact: ArtifactId, facts: LineageFacts, context?: { docsPageGenerated?: boolean }): string {
  return lineageWithin(artifact, facts, context, 0);
}

function lineageWithin(artifact: ArtifactId, facts: LineageFacts, context: { docsPageGenerated?: boolean } | undefined, depth: number): string {
  if (artifact === "spec") return "spec";
  if (artifact === "api") return "api";
  const built = facts.built[artifact];
  if (artifact === "docs") {
    if (context?.docsPageGenerated) return fromPointer(built?.fromSpec, facts) ?? "docs";
    return "docs";
  }
  if (built?.delegatesTo && built.delegatesTo !== artifact && depth < MAX_DELEGATION) {
    return lineageWithin(built.delegatesTo, facts, undefined, depth + 1);
  }
  const pointed = fromPointer(built?.fromSpec, facts);
  if (pointed) return pointed;
  if (built?.generator && built.routeSet) return `gen:${built.generator}:${built.routeSet}`;
  // Same generator and same API version (or none stated), no spec pointer and no route-set hash: one voice. Two Fern SDKs of
  // one org repeat the same input; counting both would let them outvote the spec on what is their own shared gap
  // (Square reporting/v1/meta). This blames less, never more: a generator voice that is really two can only turn
  // a blame into "no blame" (fix-review default, founder decision open).
  const generator = generatorOf(built?.generator);
  if (generator) return `gen:${generator}${built?.apiVersion ? `:${built.apiVersion}` : ""}`;
  return artifact;
}

/** A generator name, or undefined for none ("none (hand-written)", "hand-written", ""). */
function generatorOf(name: string | undefined): string | undefined {
  const trimmed = name?.trim();
  if (!trimmed || /^(none|hand[- ]?written|handwritten|manual)\b/i.test(trimmed)) return undefined;
  return trimmed;
}
