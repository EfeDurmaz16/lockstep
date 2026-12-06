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
  /** The cells of the kit's own surfaces, by status: every column but http. */
  totals: Record<ParityStatus, number>;
  /**
   * The http column, by status. It is PR 5's control sending the spec's own request, judged against the same
   * contract, so it matches by construction; it is what the other cells are compared with, not a surface tested.
   */
  control: Record<ParityStatus, number>;
  /**
   * What each column ran, from the kit's surface manifest. ts, cli and mcp run the compiled and bundled files, so a
   * TypeScript source edited after generation does not reach them; python and go run their source.
   */
  ran: Partial<Record<ParitySurface, { file: string; form: "compiled" | "source" }>>;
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
