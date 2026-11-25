/**
 * Flows: an ordered list of calls where a later call uses a value an earlier call returned.
 * Types only.
 */
import type { Confidence } from "../findings/types.js";
import type { CallMode } from "../wirekit/protocol.js";
import type { ValuePath } from "../graph/types.js";
import type { CaseInput, CaseWrites, GenMode } from "../cases/types.js";
import type { NotProvable } from "../subjects/types.js";

export type ValueRef =
  /** PR 3 ValuePath: an array of keys and indexes, never "$.a.b". */
  | { from: "body"; path: ValuePath }
  /** Location: the last path segment. */
  | { from: "header"; name: string }
  /** The first item of a list response. */
  | { from: "list-item"; itemsPath: ValuePath; field: ValuePath };

export interface DependencyEdge {
  /** Producer OperationKey. */
  from: string;
  value: ValueRef;
  /** Consumer OperationKey. */
  to: string;
  input: { in: "path" | "query" | "header" | "body"; name: string };
  evidence: "link" | "location" | "path-hierarchy" | "name-and-type" | "authored";
  confidence: Confidence;
}

export interface ResourceDef {
  name: string;
  idField: string;
  list?: string;
  create?: string;
  get?: string;
  update?: string;
  remove?: string;
}

export interface FlowGraph {
  edges: DependencyEdge[];
  resources: ResourceDef[];
  /** Operations with a required input that no edge and no example can fill. */
  unfed: Array<{ operationKey: string; inputs: string[] }>;
}

export type Expectation =
  | { kind: "status"; status: number }
  /** Every field sent on create or update reads back equal. */
  | { kind: "round-trip" }
  | { kind: "visible-in-list"; list: string }
  | { kind: "gone-after-delete" };

export interface FlowStep {
  operationKey: string;
  gen: GenMode;
  mode: CallMode;
  /** CaseInput pointer to the value an earlier step returned. */
  bind: Record<string, { step: number; value: ValueRef }>;
  /** Authored values. */
  input?: Partial<CaseInput>;
  expect: Expectation[];
}

export interface Flow {
  id: string;
  kind: "read-walk" | "lifecycle" | "single" | "authored";
  steps: FlowStep[];
  writes: CaseWrites;
  teardown: FlowStep[];
}

export interface PlanBudget {
  maxRequests: number;
  maxFlows: number;
  pagesPerList: number;
}

export interface FlowPlan {
  flows: Flow[];
  unplanned: Array<{ operationKey: string; reason: NotProvable; detail: string }>;
}

/* -------------------------------------------------------------- authored */

export interface AuthoredStep {
  /** An operationId or an OperationKey. */
  operation: string;
  args?: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
  capture?: Record<string, string>;
  expect?: { status?: number };
  walkPages?: number;
}

/** One scenario of the YAML format check and audit take today. */
export interface AuthoredFlow {
  name: string;
  steps: AuthoredStep[];
}

export interface ParsedAuthoredFlows {
  flows: AuthoredFlow[];
  problems: string[];
}
