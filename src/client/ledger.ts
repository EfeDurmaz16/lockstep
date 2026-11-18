/**
 * The capability ledger (design-pr3 3.10 and 4.15): one row per construct per
 * target, saying whether the target keeps it, carries it with less fidelity,
 * or has no way to call it. Graph diagnostics of severity `operation` become
 * `omitted` rows for all six targets.
 *
 * Types only for now. `buildLedger` and `strictFailures` are added beside them
 * by the plan stage, which compares each operation's needs with
 * PROFILES[target].capabilities.
 */
import type { JsonPointer } from "../source/pointers.js";
import type { TargetId } from "./targets/registry.js";

export type LedgerConstruct =
  | "operation" | "auth.scheme" | "body.encoding" | "response.kind" | "pagination" | "param.style" | "status.range" | "stream"
  | "webhooks" | "resource.nesting" | "type.constraint" | "type.readWrite" | "type.openEnum" | "type.int64";

export type LedgerStatus = "kept" | "degraded" | "omitted";

export interface LedgerRow {
  readonly construct: LedgerConstruct;
  /** An OperationKey, a TypeId or a scheme id. */
  readonly subject: string;
  readonly target: TargetId;
  readonly status: LedgerStatus;
  readonly why?: string;
  readonly pointer: JsonPointer;
}
