/**
 * The example catalog (design-pr7 4.9): one entry per call of one operation with one set of values, written once
 * per surface as a tested file. Stage D1 builds the catalog and the programs; this file holds the types and the
 * id rule, which is pure, so the kit table (src/kit-table/build.ts) and the catalog agree without sharing state.
 */
import type { ExampleValues, OperationContract } from "../client/model.js";
import type { OperationKey } from "../match/key.js";
import type { Digest } from "../source/document.js";
import type { JsonValue } from "../source/json.js";
import type { CallMode } from "../wirekit/protocol.js";

/** "<operationId with no space, or a slug of the key>#<purpose>": "customers.create#minimal". Stable across regenerations. */
export type ExampleId = string;
export type ExampleLang = "curl" | "ts" | "python" | "python-async" | "go" | "cli" | "mcp";
export type ExamplePurpose = "minimal" | "page" | "stream" | "not-found";
export interface ExampleEntry {
  id: ExampleId;
  operation: OperationKey;
  purpose: ExamplePurpose;
  /** PR 3's values; never recomputed here. */
  values: ExampleValues;
  /** wirekit: call, iterate, stream. */
  mode: CallMode;
  /** Where the tested text lives, per language. */
  files: Partial<Record<ExampleLang, { path: string; tag: string }>>;
  /** Why a language has no example for this entry ("the Go target omits multipart bodies", from the ledger). */
  skip: Partial<Record<ExampleLang, string>>;
}
export interface ExampleCatalog { schema: "lockstep.examples/1"; graph: Digest; entries: ExampleEntry[] }
export interface Recording {
  example: ExampleId;
  /** contractDigest of the operation. */
  contract: Digest;
  request: { method: string; path: string; query: string };
  status: number;
  result: JsonValue;
}
export interface RecordingFile { schema: "lockstep.recordings/1"; graph: Digest; entries: Record<ExampleId, Recording> }

/**
 * The slug part of an example id: the operationId when the spec gives one that is one word of a docs marker
 * (`<!-- example: <id> <lang> -->`), else the key in lower case words. Some specs (Sentry's) use titles with spaces
 * as operationIds; an id with a space cannot be named in a marker, so every fence that includes it would fail.
 */
function exampleSlug(contract: Pick<OperationContract, "key" | "operationId">): string {
  if (contract.operationId && !/\s/.test(contract.operationId)) return contract.operationId;
  return contract.key.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "operation";
}

/** The id of one example of an operation. The only id rule. */
export function exampleIdOf(contract: Pick<OperationContract, "key" | "operationId">, purpose: ExamplePurpose): ExampleId {
  return `${exampleSlug(contract)}#${purpose}`;
}

/**
 * The purposes an operation has an example for: a minimal call always, a page walk when it pages, a stream when
 * it streams. D1's catalog builder reads this rule; the kit table lists the same ids.
 */
export function examplePurposesOf(contract: Pick<OperationContract, "page" | "response">): ExamplePurpose[] {
  return [
    "minimal",
    ...(contract.page ? ["page" as const] : []),
    ...(contract.response.kind === "sse" || contract.response.kind === "jsonOrSse" ? ["stream" as const] : []),
  ];
}
