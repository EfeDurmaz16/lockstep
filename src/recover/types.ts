// Shared data shapes for `lockstep import`, `lockstep recover` and `lockstep record`.
//
// Recovery turns evidence the customer already has (SDK source, recorded HTTP
// traffic, a Postman collection, docs pages) into one draft OpenAPI 3.1
// document. Nothing in the draft is unexplained: every operation, parameter,
// body, response and schema property carries `x-lockstep-source`, naming the
// evidence that supports it, how many samples were seen and how sure the guess is.

import type { HttpVerb } from "../routes/types.js";

export type EvidenceKind = "sdk" | "traffic" | "postman" | "docs";

/** One input the user passed. Its id is what provenance cites. */
export interface EvidenceSource {
  /** Stable id: sdk:typescript, har:traffic.har, postman:Notes API, docs. */
  id: string;
  kind: EvidenceKind;
  label: string;
  /** The path or URL as the user gave it. */
  location: string;
  /** What was read: call sites, exchanges, requests, documented endpoints. */
  items: number;
  notes: string[];
}

export interface ExchangeBody {
  /** Media type without parameters, lowercased: application/json. */
  mediaType: string;
  /** Decoded text. Absent when the body was binary, too large, or not stored. */
  text?: string;
  /** Form fields, for urlencoded and multipart bodies. File parts have file: true. */
  fields?: Array<{ name: string; value?: string; file?: boolean }>;
}

/**
 * One HTTP exchange from any recorded source, already redacted. A Postman
 * request with no saved response is an exchange with no status: it says the
 * route exists and what it sends, nothing about what it returns.
 */
export interface Exchange {
  /** EvidenceSource id. */
  source: string;
  method: string;
  /** Absolute URL. Postman variables that had no value are kept as {name}. */
  url: string;
  /** A path template the source stated itself (Postman :id and {{id}}), with {holes}. */
  pathTemplate?: string;
  /** Lowercased header names. Credential values are already redacted. */
  requestHeaders: Record<string, string>;
  requestBody?: ExchangeBody;
  status?: number;
  responseHeaders: Record<string, string>;
  responseBody?: ExchangeBody;
  /** Where in the source this came from: traffic.har#4, "Notes / Get a note". */
  where: string;
  /** A human name the source gave the request (Postman item name). */
  name?: string;
  description?: string;
  /** Auth the source declared for this request when it is not visible in headers (Postman auth blocks). */
  declaredAuth?: ObservedAuth | "none";
}

/** How a request authenticated, read from headers, query or a declared auth block. Never the value. */
export type ObservedAuth =
  | { kind: "http"; scheme: "bearer" | "basic" }
  | { kind: "apiKey"; in: "header" | "query" | "cookie"; name: string };

export type Confidence = "high" | "medium" | "low";

/**
 * The `x-lockstep-source` extension. On an operation it counts exchanges and
 * call sites; on a property it counts the values that were seen for it.
 */
export interface Provenance {
  /** EvidenceSource ids that support this element, in input order. */
  sources: string[];
  /** Observations behind it: exchanges, call sites, documented mentions or values. */
  samples: number;
  confidence: Confidence;
  /** Why the confidence is what it is, or what was guessed. */
  note?: string;
  /** Up to five places a reviewer can open: sdk.ts:38, traffic.har#3. */
  evidence?: string[];
  /** For a closed enum: every value that was observed and how often. */
  observedValues?: Record<string, number>;
}

export type ReviewKind =
  /** Two sources reach the same path with different verbs. */
  | "verb-mismatch"
  /** One source writes a path with a version prefix the others do not have. */
  | "prefix-mismatch"
  /** A source calls a path one edit away from what the others call and the API answered. */
  | "path-mismatch"
  /** Sources disagree on the parameter names an operation takes. */
  | "param-mismatch"
  /** Sources disagree on the request encoding (JSON, form, multipart). */
  | "encoding-mismatch"
  /** A field was seen with more than one type. */
  | "type-conflict"
  /** The operation rests on one static source and was never observed on the wire. */
  | "not-observed"
  /** The operation was left out of the draft because traffic contradicts it. */
  | "excluded"
  /** No auth scheme could be read, or auth was seen on some calls and not others. */
  | "auth"
  /** A string was closed into an enum from observed values only. */
  | "enum-closed"
  /** The base URL was not observed and had to be assumed. */
  | "base-url"
  /** A response was seen but its body could not be typed (not JSON, not stored). */
  | "untyped-response"
  /** A credential sat where a name belongs (a URL path segment, a JSON key) and was redacted. */
  | "redacted"
  /** Literal paths that differ in one segment were folded into one templated route, or may be. */
  | "folded";

export interface ReviewItem {
  /** R1, R2, ... in report order. */
  id: string;
  kind: ReviewKind;
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  /** Route shapes (GET /v1/orders/{}) the item is about. */
  operations: string[];
  /** Places to look, as source id plus file:line or exchange. */
  evidence: Array<{ source: string; where: string }>;
  /** What the draft did about it. */
  resolution: string;
}

export interface RecoverSummary {
  operations: number;
  /** Operations backed by at least one observed response. */
  observed: number;
  /** Operations from static sources only (SDK, docs, Postman without saved responses). */
  staticOnly: number;
  excluded: number;
  schemas: number;
  confidence: Record<Confidence, number>;
  review: Record<ReviewItem["severity"], number>;
}

export interface RecoverReport {
  schema: "lockstep.recover/v1";
  title: string;
  sources: EvidenceSource[];
  /** The draft, ready for `lockstep generate` and `lockstep check`. */
  document: Record<string, unknown>;
  review: ReviewItem[];
  summary: RecoverSummary;
  notes: string[];
}

/** A static route claim from SDK source, a docs page or a Postman request with no response. */
export interface StaticRoute {
  source: string;
  verb: HttpVerb;
  /** Template with named holes, base path already aligned. */
  path: string;
  query: string[];
  body: string[];
  /** True when the query and body lists are complete. */
  paramsKnown: boolean;
  encoding?: "form" | "json" | "multipart";
  /** SDK method (Client.getCustomer) or docs snippet. */
  name?: string;
  where: string;
}
