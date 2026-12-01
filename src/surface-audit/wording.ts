/**
 * Every sentence the surface audit shows, in one file, so the founder can read all of it in one sitting before a
 * report goes to anyone (design PR 9 decision 11, the same rule as PR 2 decision 6). One template per rule code of
 * design section 4.7. A sentence states what the surface sends or declares and what the reference says. It never
 * says which side is right, and it holds no word of the org report's FORBIDDEN_WORDS (checked by
 * test/surface-audit-static.test.ts).
 *
 * The finding rules themselves (rules.ts) belong to stage A2; they call surfaceSentence. To change the wording,
 * change it here and nowhere else.
 */

export type SurfaceCode =
  | "LS-SURF-CALLS-DEPRECATED"
  | "LS-SURF-CALLS-UNKNOWN"
  | "LS-SURF-VERB-DIFFERS"
  | "LS-SURF-PATH-DIFFERS"
  | "LS-SURF-HINT-CONTRADICTS"
  | "LS-SURF-DEAD-DEFAULT-HOST"
  | "LS-SURF-OUTPUT-SCHEMA"
  | "LS-SURF-OPS-WITHOUT-ENTRY";

/** "tool" for an MCP server, "command" for a CLI. */
type EntryKind = "tool" | "command";

/** What each template reads. Requests are written "VERB /path"; `reference` names the other side ("the spec", "the Notion SDK"). */
export interface SurfaceWordingFacts {
  "LS-SURF-CALLS-DEPRECATED": { kind: EntryKind; entry: string; request: string; reference: string };
  "LS-SURF-CALLS-UNKNOWN": { kind: EntryKind; entry: string; request: string; reference: string };
  "LS-SURF-VERB-DIFFERS": { kind: EntryKind; entry: string; request: string; referenceVerb: string; reference: string };
  "LS-SURF-PATH-DIFFERS": { kind: EntryKind; entry: string; request: string; referenceRequest: string; reference: string };
  "LS-SURF-HINT-CONTRADICTS": { entry: string; hint: "readOnlyHint" | "destructiveHint" | "idempotentHint"; value: boolean; request: string };
  "LS-SURF-DEAD-DEFAULT-HOST": { url: string; outcome: string };
  "LS-SURF-OUTPUT-SCHEMA": { entry: string; detail: string };
  "LS-SURF-OPS-WITHOUT-ENTRY": { reached: number; total: number; reference: string };
}

interface Template<C extends SurfaceCode> {
  /** The finding kind of design 4.7. */
  kind: string;
  /** A short title for a report row. */
  title: string;
  sentence(facts: SurfaceWordingFacts[C]): string;
}

export const SURFACE_WORDING: { readonly [C in SurfaceCode]: Template<C> } = {
  "LS-SURF-CALLS-DEPRECATED": {
    kind: "entry-calls-deprecated",
    title: "Calls a deprecated operation",
    sentence: (f) => `The ${f.kind} ${f.entry} sends ${f.request}, which ${f.reference} marks as deprecated.`,
  },
  "LS-SURF-CALLS-UNKNOWN": {
    kind: "entry-calls-unknown",
    title: "Calls an operation the reference does not list",
    sentence: (f) => `The ${f.kind} ${f.entry} sends ${f.request}, and ${f.reference} lists no operation with that method and path.`,
  },
  "LS-SURF-VERB-DIFFERS": {
    kind: "entry-verb-differs",
    title: "Method differs from the reference",
    sentence: (f) => `The ${f.kind} ${f.entry} sends ${f.request}, and ${f.reference} lists that path with ${f.referenceVerb}.`,
  },
  "LS-SURF-PATH-DIFFERS": {
    kind: "entry-path-differs",
    title: "Path differs from the reference",
    sentence: (f) => `The ${f.kind} ${f.entry} sends ${f.request}, and the closest operation ${f.reference} lists is ${f.referenceRequest}.`,
  },
  "LS-SURF-HINT-CONTRADICTS": {
    kind: "hint-contradicts-method",
    title: "Tool hint and request method disagree",
    sentence: (f) => `The tool ${f.entry} declares ${f.hint} ${String(f.value)} and sends ${f.request}.`,
  },
  "LS-SURF-DEAD-DEFAULT-HOST": {
    kind: "dead-default-host",
    title: "Default host does not answer",
    sentence: (f) => `The default host ${f.url} gave ${f.outcome} to GET / on two tries 10 seconds apart.`,
  },
  "LS-SURF-OUTPUT-SCHEMA": {
    kind: "output-schema-contradicted",
    title: "Result does not match the tool's own output schema",
    sentence: (f) => `The tool ${f.entry} returned a result its own outputSchema does not accept: ${f.detail}.`,
  },
  "LS-SURF-OPS-WITHOUT-ENTRY": {
    kind: "operations-without-entry",
    title: "Operations no tool or command reaches",
    sentence: (f) => `${f.reached} of ${f.total} operations in ${f.reference} are reached by a tool or command; ${f.total - f.reached} are not.`,
  },
};

export const SURFACE_CODES = Object.keys(SURFACE_WORDING) as SurfaceCode[];

/** The sentence for one finding. */
export function surfaceSentence<C extends SurfaceCode>(code: C, facts: SurfaceWordingFacts[C]): string {
  return (SURFACE_WORDING[code] as Template<C>).sentence(facts);
}
