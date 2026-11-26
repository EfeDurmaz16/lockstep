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
  /** The last literal path segment ("customers"). Two resources that share it get the dotted chain ("orders.items"). */
  name: string;
  /**
   * The field of the resource's own body that holds its id. "id" when no response shape names
   * one; then `idDeclared` is false and no list or create of the resource produces an edge.
   */
  idField: string;
  /** Added to DESIGN 3.6. True when a get, create or list response of the resource declares `idField`. */
  idDeclared: boolean;
  /** Added to DESIGN 3.6. The collection path as the spec writes it: "/v1/orders/{id}/items". */
  path: string;
  /** Added to DESIGN 3.6. The name of the resource whose item path this collection sits under. */
  parent?: string;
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

/**
 * What a step expects of its answer. Both kinds are judged (src/judge/flow.ts). DESIGN 3.6 also
 * named "round-trip" and "visible-in-list"; they were planned and never judged, and are cut: a
 * real API normalizes what it stores and pages its lists, so neither can be told from a fault.
 */
export type Expectation =
  | { kind: "status"; status: number }
  | { kind: "gone-after-delete" };

export interface FlowStep {
  operationKey: string;
  gen: GenMode;
  mode: CallMode;
  /** CaseInput pointer to the value an earlier step returned. */
  bind: Record<string, { step: number; value: ValueRef }>;
  /**
   * Authored values. An authored value that names a capture ("$customer_id") stays in place as
   * written; the `bind` entry with the same pointer replaces it at run time.
   */
  input?: Partial<CaseInput>;
  expect: Expectation[];
  /** Added to DESIGN 3.6. An iterate step: how many pages to walk (`walkPages` of an authored step). */
  pages?: number;
  /** Added to DESIGN 3.6. false: the step is sent without the real credential (`auth: false` of an authored scenario or step). */
  auth?: false;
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
  /** Added to DESIGN 3.6: the step's `id` and `name` of the scenario format, kept for reports. */
  id?: string;
  name?: string;
  /** An operationId or an OperationKey. */
  operation: string;
  /** Named parameters. Each one goes where the operation declares it: path first, then query, header, cookie. */
  args?: Record<string, unknown>;
  body?: unknown;
  query?: Record<string, unknown>;
  headers?: Record<string, string>;
  /** Added to DESIGN 3.6: the scenario format has it (src/scenario.ts ScenarioStep.cookies). */
  cookies?: Record<string, unknown>;
  /** Capture name to a path into the response body ("$.id", "$.data.0.id"). */
  capture?: Record<string, string>;
  /** Added to DESIGN 3.6: false sends the step without the real credential. */
  auth?: boolean;
  expect?: { status?: number };
  walkPages?: number;
}

/** One scenario of the YAML format check and audit take today. */
export interface AuthoredFlow {
  /** Added to DESIGN 3.6: `id`, `description`, `auth` and `ignore` of the scenario format. */
  id?: string;
  name: string;
  description?: string;
  auth?: boolean;
  /** Field names the old comparison skipped. Carried, not acted on: the engine judges against the contract. */
  ignore?: string[];
  steps: AuthoredStep[];
}

/** Added to DESIGN 3.6. One place in an authored step that names a capture of an earlier step. */
export interface CaptureReference {
  /** CaseInput pointer: "/path/id", "/query/cursor", "/body/customer_id". */
  pointer: string;
  in: "path" | "query" | "header" | "cookie" | "body";
  /** Parameter wire name; for a body, the keys below the body joined with ".". */
  name: string;
  capture: string;
}

export interface ParsedAuthoredFlows {
  flows: AuthoredFlow[];
  problems: string[];
}
