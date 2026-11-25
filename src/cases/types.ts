/**
 * Cases: one named call with its input, the request the contract expects, and a scripted
 * response. Types only, plus the file name of the case file.
 */
import type { Exchange } from "../wirekit/exchange.js";
import type { CallArgs, CallMode } from "../wirekit/protocol.js";
import type { Script } from "../wirekit/script.js";
import type { Digest } from "../source/document.js";
import type { JsonPointer } from "../source/pointers.js";
import type { JsonValue } from "../source/json.js";
import type { SchemaHandle } from "../contract/types.js";

export const CASES_FILE = "lockstep.cases.json";

export type CaseSource = "example" | "required-only" | "all-params" | "encoding" | "forward-compat" | "docs" | "regression";

/** How the generator picks values. Not the wirekit CallMode. */
export type GenMode = "examples" | "required" | "full" | "boundary" | "negative";

/** The language-neutral intent of one call: the kernel CallArgs plus the request media type when the operation declares more than one. */
export interface CaseInput extends CallArgs {
  mediaType?: string;
}

/** Which parts of a CaseInput came from where. Pointers are into the CaseInput ("/body/amount", "/query/limit"). */
export interface BuiltMap {
  invented: readonly string[];
  fromExample: readonly string[];
  fromPool: readonly string[];
}

export interface ExpectedPart {
  name: string;
  filename?: string;
  contentType?: string;
  text?: string;
  sha256?: string;
}

export interface ExpectedBody {
  mediaType: string;
  /** json media: the exact value. */
  json?: JsonValue;
  /** urlencoded: the exact pairs, order-insensitive. */
  form?: Array<[name: string, value: string]>;
  /** multipart */
  parts?: ExpectedPart[];
  /** bytes and text media */
  sha256?: string;
}

export interface ExpectedRequest {
  method: string;
  /** Concrete and percent-encoded, with the base path: "/v1/customers/cus_1". */
  path: string;
  /** Exact: the multiset of pairs the contract's styles produce for the input. Order-insensitive. */
  query: Array<[name: string, value: string]>;
  /** Query or header names that must be present ("query:limit", "header:idempotency-key"). */
  require: string[];
  /** Names that must not be present ("query:filter" when deepObject expands it to filter[status]). */
  forbid: string[];
  /** Lower-case header name to RegExp source. Only headers the contract fixes: content-type, accept, declared header params. */
  headers: Record<string, string>;
  body?: ExpectedBody;
  /** Requests this call may cause before a retry would be a defect: 1, or pages for an iterate call. */
  maxAttempts: number;
}

export type Matcher =
  /** The default: judge against the response the subject received. */
  | { kind: "wire-projection" }
  | { kind: "exact"; value: JsonValue }
  | { kind: "subset"; value: JsonValue }
  | { kind: "items"; count: number };

export type CaseWrites = "none" | "creates" | "mutates" | "deletes";

export interface CaseExpectation {
  request: ExpectedRequest;
  decoded: Matcher;
  mustNotThrow?: boolean;
}

export interface WireCase {
  /** "<OperationKey>#<source>" plus ":<tag>" when the source has several: "POST /v1/orders#encoding:deepObject". Stable. */
  id: string;
  /** OperationKey */
  operationKey: string;
  /** OperationNode.pointer */
  specPointer: string;
  source: CaseSource;
  /** "style:deepObject", "explode:false", "pagination:cursor", "evolve:new-enum" */
  tags: string[];
  /** call, iterate, stream */
  mode: CallMode;
  input: CaseInput;
  built: BuiltMap;
  expect: CaseExpectation;
  /** The stand-in answer for this case: at least one step that matches the expected request. Ignored on a live or replay target. */
  respond: Script;
  writes: CaseWrites;
  seed: number;
}

export interface CaseFile {
  schema: "lockstep.cases/v1";
  contract: Digest;
  cases: WireCase[];
  /** Operations with no case, with the reason: "no contract-valid input: <pointer>", "unsupported media type". Never dropped in silence. */
  skipped: Array<{ operationKey: string; reason: string }>;
}

/* ---------------------------------------------------------------- values */

export interface ValueWant {
  name: string;
  schema: SchemaHandle;
  resourceWords: readonly string[];
}

export interface ValuePool {
  /** Remember ids and field values a target returned, keyed by the operation and the schema they came from. */
  offer(operationKey: string, exchange: Exchange): void;
  take(want: ValueWant): JsonValue | undefined;
}

/**
 * `tags` is added to DESIGN 3.3: what the mode did to the value, for the case that carries it
 * ("boundary:maxLength:/body/name", "negative:/body/amount", "negative-kind:drop-required").
 */
export type Generated<T> =
  | { ok: true; value: T; built: BuiltMap; seed: number; tags?: readonly string[] }
  | { ok: false; reason: string; pointer: JsonPointer };

/* ------------------------------------------------------------- serialize */

/**
 * Faults a stand-in or a case script plants. Declared here, not in src/targets, because a case
 * variant names it and `cases` sits below `targets` in the import direction; src/targets/types.ts
 * re-exports it under the same name.
 */
export type FaultPlan = Array<
  | { kind: "status"; status: 429 | 500 | 502 | 503 | 409; times: number; retryAfterS?: number }
  | { kind: "timeout"; ms: number; times: number }
  | { kind: "reset"; times: number }
>;

export type EvolveChange = "unknown-field" | "new-enum-value" | "dropped-optional" | "unknown-variant" | "int64-above-2p53";

export type Variant =
  | { kind: "none" }
  | { kind: "pages"; pages: number; perPage: number }
  | { kind: "evolve"; change: EvolveChange }
  | { kind: "fault"; plan: FaultPlan };

/* ---------------------------------------------------------------- derive */

export interface DeriveOptions {
  /** Default 1. */
  seed?: number;
  /** Default: example, required-only, all-params, encoding. */
  sources?: readonly CaseSource[];
  /** Adds forward-compat cases (check --evolve). */
  evolve?: boolean;
  /** Default 6. */
  maxPerOperation?: number;
  operations?: readonly string[];
}

export interface DerivedCases {
  cases: WireCase[];
  skipped?: string;
}
