// The static inventory of a hand-built surface (design PR 9 section 4.7). Placeholder written by stage T0
// so the parallel stages compile against this name; stage A1 (a1-surface-static) writes the body.
import type { ReadResult } from "../read/index.js";
import type { SdkModel } from "../read/model.js";
import type { ReferenceModel } from "../read/reference.js";
import type { SurfaceInventory } from "./types.js";

/** What buildInventory reads. The signature is T0's (design section 1 names the function, section 3 gives none). */
export interface InventoryInput {
  kind: "cli" | "mcp";
  label: string;
  /** A local checkout. */
  root: string;
  reference?: ReferenceModel;
  siblings?: readonly SdkModel[];
  deadlineMs?: number;
}

/**
 * Entries from ProgramFacts, linked to request facts; default hosts; a bundled spec. Returns the PR 4 read
 * it was built on, so auditSurface derives claims from the same read instead of reading the source again.
 */
export function buildInventory(input: InventoryInput): Promise<{ inventory: SurfaceInventory; read: ReadResult }> {
  void input;
  throw new Error("not built: stage a1-surface-static (buildInventory)");
}
