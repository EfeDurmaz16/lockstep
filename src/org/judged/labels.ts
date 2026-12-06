// The fleet door's source arguments: "label=source" as typed on the command line. No imports, so lockstep fleet can
// parse them and start the reads before the judged pipeline's modules load (src/commands/fleet.ts).

export interface ExplicitSource {
  label?: string;
  /** path | github:o/r[#sha] | npm:pkg | pypi:pkg */
  source: string;
  kind?: "sdk" | "cli" | "mcp";
}

/**
 * "node=./sdk" gives label "node" and source "./sdk"; a source with no leading "name=" has no label. npm:pkg and
 * C:\path hold no "=", so a leading name= is unambiguous. The semantics of the old fleet's splitLabel.
 */
export function splitLabel(source: string): { label?: string; source: string } {
  const match = /^([A-Za-z0-9 ._-]+)=(.+)$/.exec(source);
  return match ? { label: match[1]!.trim(), source: match[2]! } : { source };
}

/** `label=source` arguments as typed on the command line. */
export function parseSources(args: readonly string[], kind?: ExplicitSource["kind"]): ExplicitSource[] {
  return args.map((arg) => {
    const { label, source } = splitLabel(arg);
    return { ...(label ? { label } : {}), source, ...(kind ? { kind } : {}) };
  });
}
