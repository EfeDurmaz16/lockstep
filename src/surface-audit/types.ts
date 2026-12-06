// The audit of a hand-built CLI or MCP server (design PR 9 sections 3.3 and 4.7). Types only; stage A1
// builds the inventory (static.ts), stage A2 the black box, the rules and auditSurface (index.ts).
import type { Finding } from "../findings/types.js";
import type { ApiGraph } from "../graph/types.js";
import type { OrgFact } from "../org/facts.js";
import type { SdkModel, SourceRef, UnreadReason } from "../read/model.js";
import type { ReferenceModel } from "../read/reference.js";
import type { JsonObject } from "../source/json.js";
import type { Disagreement } from "../triangulate/blame.js";

export interface SurfaceEntry {
  kind: "tool" | "command";
  /** The tool name, or the command path joined by one space ("issue create"). */
  name: string;
  at?: SourceRef;
  description?: string;
  inputs: Array<{ name: string; flag?: string; required: boolean; type?: string }>;
  /** MCP annotations as declared. Absent keys were not declared. */
  hints?: { readOnly?: boolean; destructive?: boolean; idempotent?: boolean; openWorld?: boolean };
  outputSchema?: JsonObject;
  /** RequestFact.id of each request this entry reaches (from the handler's summary, a table row or delegation). */
  requests: string[];
  delegates?: { sibling: string; callPath: string };
  /** How the entry is known. */
  source: "declared" | "table" | "bundled-spec" | "listed" | "help";
  /** Why `requests` is empty, when it is. "local-only" is a tool that calls no API (docs search, whoami from a file). */
  unlinked?: UnreadReason | "local-only" | "handler-not-found" | "not-observed";
}

export interface DefaultHost {
  url: string;
  host: string;
  at: SourceRef;
  envOverride?: string;
}

export interface SurfaceInventory {
  schema: "lockstep.surface-inventory/v1";
  /** "mcp:<label>" or "cli:<label>". */
  surface: `cli:${string}` | `mcp:${string}`;
  kind: "cli" | "mcp";
  label: string;
  entries: SurfaceEntry[];
  defaultHosts: DefaultHost[];
  /** A spec the surface ships and builds its entries from at run time (Notion local MCP). */
  bundledSpec?: { file: string; operations: number; specVersion?: string };
  model: SdkModel;
  mode: { static: boolean; blackbox: "none" | "list" | "call" };
}

export type BlackboxSpec =
  | { kind: "mcp-stdio"; command: string; args: string[]; env?: Record<string, string>; baseUrlEnv?: string; credentialEnv?: string }
  /** credential: a name in the CredentialStore. */
  | { kind: "mcp-http"; url: string; credential?: string }
  | { kind: "cli"; bin: string; baseUrlEnv?: string; credentialEnv?: string; helpFlag?: string };

export type NotAuditedCode =
  | "hosted-no-source-no-token" // a remote MCP server, no repository and no credential: not provable
  | "no-entries-found" // source was read and no tool or command declaration was recognized
  | "entries-unlinked" // fewer than 80 percent of entries reach a request or a local-only reason
  | "source-not-judged" // PR 4 abstained; detail carries the AbstainCode
  | "no-reference" // nothing to compare against: inventory only
  | "blackbox-failed"; // the binary did not start, or listing failed; detail carries stderr (redacted)

export interface SurfaceAuditInput {
  kind: "cli" | "mcp";
  label: string;
  /** A local checkout. Absent for a black-box-only audit. */
  root?: string;
  reference?: ReferenceModel;
  graphs?: readonly ApiGraph[];
  siblings?: readonly SdkModel[];
  blackbox?: BlackboxSpec;
  /** PR 2 facts of the same org; rows about this surface are embedded in the report, not recomputed. */
  orgFacts?: readonly OrgFact[];
  /** One GET to each default host (decision D7). */
  probe?: boolean;
  deadlineMs?: number;
}

export interface SurfaceAuditReport {
  schema: "lockstep.surface-audit/v1";
  inventory: SurfaceInventory;
  audited: boolean;
  notAudited?: { code: NotAuditedCode; detail: string };
  /** Severity low and above. */
  findings: Finding[];
  /** Severity info: coverage rows, pins from PR 2, operations without an entry. */
  facts: Finding[];
  disagreements: Disagreement[];
  coverage: { entries: number; linked: number; localOnly: number; unlinked: number; referenceOperations: number; operationsWithEntry: number };
}
