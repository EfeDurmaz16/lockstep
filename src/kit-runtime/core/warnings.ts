/**
 * Warnings a result carries (design-pr7 5.6): Deprecation and Sunset response headers, a deprecated operation, an
 * old spelling used, a rate-limit wait, a cut list, and a write to a production target. The first four are given once
 * per operation per process (a WarningLog); the others every time they happen, since they are facts of one call.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { DriftNote, Warning } from "./result.js";
import type { OperationRow } from "./row.js";
import { untrusted } from "./sanitize.js";

/** Remembers which once-per-process warnings were given. */
export class WarningLog {
  private readonly given = new Set<string>();
  /** True the first time a key is seen. */
  first(key: string): boolean {
    if (this.given.has(key)) return false;
    this.given.add(key);
    return true;
  }
}

/** The log a front gets when it passes none: one per process, as the CLI and the MCP server each are. */
export const PROCESS_WARNINGS = new WarningLog();

function header(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === name) return value;
  return undefined;
}

function clean(text: string): string {
  return untrusted(text, "model", { maxChars: 200 });
}

export interface WarningFacts {
  headers?: Record<string, string>;
  /** The old spelling the caller used, when it was an alias. */
  alias?: string;
  /** The surface the alias was used on: the warning names the operation as that surface spells it (CLI by default). */
  surface?: "cli" | "mcp";
  /** Milliseconds spent waiting because the API answered 429. */
  rateLimitedMs?: number;
  truncated?: { kept: number; limit: number };
  production?: boolean;
}

export function warningsFor(row: OperationRow, facts: WarningFacts, log: WarningLog = PROCESS_WARNINGS): Warning[] {
  const out: Warning[] = [];
  const once = (kind: Warning["kind"], message: string): void => {
    if (log.first(`${kind}\u0000${row.key}`)) out.push({ kind, message: clean(message) });
  };
  if (row.deprecated) once("deprecated-operation", `${row.key} is deprecated${row.deprecated.message ? `: ${row.deprecated.message}` : ""}`);
  const deprecation = header(facts.headers, "deprecation");
  if (deprecation !== undefined) once("deprecation-header", `the API marks ${row.key} as deprecated (Deprecation: ${deprecation})`);
  const sunset = header(facts.headers, "sunset");
  if (sunset !== undefined) once("sunset-header", `the API says ${row.key} stops working at ${sunset} (Sunset)`);
  if (facts.alias !== undefined) {
    const current = facts.surface === "mcp" ? row.mcp.tool : row.cli.path.join(" ") || row.mcp.tool;
    once("alias", `${facts.alias} is an old name for ${current}; it still works, but use the new name`);
  }
  if (facts.rateLimitedMs !== undefined && facts.rateLimitedMs > 0) out.push({ kind: "rate-limited", message: clean(`waited ${Math.round(facts.rateLimitedMs)} ms because the API asked to slow down`) });
  if (facts.truncated) out.push({ kind: "truncated", message: clean(`stopped after ${facts.truncated.kept} rows (the limit is ${facts.truncated.limit}); use the next token to continue`) });
  if (facts.production && row.safety.class !== "read") out.push({ kind: "production-target", message: clean(`${row.key} changes data on a production target`) });
  return out;
}

/**
 * A result that does not match the spec, as one warning: how many places, and the first one's path and expected kind,
 * never a value. Given every time, since it is a fact of one call. The CLI prints it; the MCP server already returns the
 * notes beside an unvalidated result.
 */
export function driftWarning(row: OperationRow, drift: readonly DriftNote[]): Warning {
  const first = drift[0];
  const where = first ? `${first.where === "page" ? "a list page at " : ""}${first.instancePath || "the top"}, expected ${first.expected}, got ${first.got}` : "unknown";
  const places = drift.length === 1 ? "1 place" : `${drift.length} places`;
  return { kind: "drift", message: clean(`the API's answer to ${row.key} does not match the spec at ${places} (first: ${where}); what came back is shown as the API sent it`) };
}
