// auditSurface: the audit of one hand-built CLI or MCP server (design PR 9 sections 3.3 and 4.7).
// Placeholder written by stage T0 so the parallel stages compile against this name; stage A2
// (a2-surface-blackbox) writes the body.
import type { RuntimeContext } from "../runtime/context.js";
import type { SurfaceAuditInput, SurfaceAuditReport } from "./types.js";

export type * from "./types.js";

export function auditSurface(input: SurfaceAuditInput, ctx: RuntimeContext): Promise<SurfaceAuditReport> {
  void input;
  void ctx;
  throw new Error("not built: stage a2-surface-blackbox (auditSurface)");
}
