/**
 * The parity matrix (design-pr7 4.11): every catalog example run on every surface of a kit, each cell compared
 * with the http column. Stage P1 builds the run; this file holds its types.
 */
import type { ExampleId } from "../examples/types.js";
import type { Finding } from "../findings/types.js";
import type { OperationKey } from "../match/key.js";
import type { Digest } from "../source/document.js";

export type ParitySurface = "http" | "ts" | "python" | "python-async" | "go" | "cli" | "mcp";
export type ParityStatus = "match" | "wire-diff" | "result-diff" | "error" | "refused" | "excluded" | "not-run";
export interface ParityCell {
  example: ExampleId;
  operation: OperationKey;
  surface: ParitySurface;
  status: ParityStatus;
  detail?: string;
  findings: Finding[];
  ms: number;
}
export interface ParityReport {
  schema: "lockstep.parity/1";
  graph: Digest;
  surfaces: ParitySurface[];
  cells: ParityCell[];
  totals: Record<ParityStatus, number>;
  excluded: Array<{ example: ExampleId; surface: ParitySurface; reason: string }>;
  shard?: [index: number, of: number];
  wallMs: number;
}
export interface ParityOptions {
  surfaces?: ParitySurface[];
  examples?: ExampleId[];
  shard?: [number, number];
  jobs?: number;
  record?: boolean;
  callTimeoutMs?: number;
}
