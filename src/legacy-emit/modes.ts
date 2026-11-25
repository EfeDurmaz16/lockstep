import type { LegacyMode } from "../graph/legacy.js";

/**
 * Which legacy view each legacy emitter reads (design-pr3 3.6). The emitters
 * are the files under src/legacy-emit that turn a legacy IR into kit files;
 * shared.ts holds helpers and is not one.
 *
 * Every emitter reads the resolved view. An emitter moves to by-reference only
 * when the stage G4 measurement shows it is what keeps AR-01 red in resolved
 * mode, and only if the strict TypeScript gate, the Python import gate and the
 * Go gate on the 15-spec smoke are not worse after the switch. Each switch is
 * one commit with its numbers in the message. Before a switch, the emitter
 * must pass the by-reference checklist (design-pr3 appendix A): every
 * `schema.kind` check resolves a ref first.
 */
export const LEGACY_MODES = {
  /** The plan types, the name lookups and the GenerateOptions to generation inputs step. */
  plan: "resolved",
  /** The emitter groups generateKit renders, and the files no other emitter owns. */
  kit: "resolved",
  ts: "resolved",
  "ts-runtime": "resolved",
  py: "resolved",
  "py-types": "resolved",
  cli: "resolved",
  "mcp-code": "resolved",
  docs: "resolved",
  webhooks: "resolved",
} as const satisfies Record<string, LegacyMode>;

export type LegacyEmitter = keyof typeof LEGACY_MODES;

/**
 * The one view generation hands every legacy emitter: by-reference only when every emitter in the table
 * reads by reference, since they share one legacy IR. The commands' spec reader passes it to legacyApi.
 */
export function legacyViewMode(): LegacyMode {
  const modes = new Set<LegacyMode>(Object.values(LEGACY_MODES));
  return modes.size === 1 && modes.has("by-reference") ? "by-reference" : "resolved";
}
