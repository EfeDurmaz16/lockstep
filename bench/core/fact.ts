// Facts: one property that must read the same from every surface of a kit (the credential env name,
// the base URL env name, the package version). A fact reads each surface by behavior where it can
// and by file text where only text exists, and is false when two readings differ.
import type { RunContext } from "./criterion.js";

export type FactSource =
  | "spec"
  | "manifest"
  | "ts"
  | "python"
  | "go"
  | "cli"
  | "mcp"
  | "mcp-module"
  | "kit-table"
  | "readme"
  | "agents-md"
  | "serve-banner"
  | "lockstep.yaml"
  | "package.json"
  | "pyproject"
  | "go.mod"
  | "changelog"
  | "bump"
  | "pr-check"
  | "verify"
  | "ci-workflow";
export interface FactReading {
  source: FactSource;
  value?: string;
  /** Why there is no value (a toolchain is absent, the file is missing). Never counted as a disagreement. */
  unreadable?: string;
  how: "behavior" | "file";
  detail?: string;
}
export interface FactResult {
  fact: string;
  readings: FactReading[];
  ok: boolean;
  note: string;
}
export interface Fact {
  id: string;
  describe: string;
  read(ctx: RunContext): Promise<FactReading[]>;
  /** Default: every readable value is equal. */
  agree?(readings: FactReading[]): boolean;
}

export function defaultAgree(readings: readonly FactReading[]): boolean {
  const values = new Set(readings.filter((reading) => reading.value !== undefined).map((reading) => reading.value));
  return values.size <= 1;
}

export async function runFact(fact: Fact, ctx: RunContext): Promise<FactResult> {
  const readings = await fact.read(ctx);
  const readable = readings.filter((reading) => reading.value !== undefined);
  const ok = readable.length > 0 && (fact.agree ? fact.agree(readings) : defaultAgree(readings));
  const values = [...new Set(readable.map((reading) => reading.value))];
  const note = readable.length === 0
    ? `${fact.id}: no surface could be read`
    : ok
      ? `${fact.id}: ${readable.length} readings agree on ${values[0]}`
      : `${fact.id}: ${values.length} different values over ${readable.length} readings: ${readable.map((reading) => `${reading.source}=${reading.value}`).join(", ")}`;
  return { fact: fact.id, readings, ok, note };
}
