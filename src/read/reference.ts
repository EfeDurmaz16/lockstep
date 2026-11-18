// What a source is compared against: an OpenAPI spec, the operations its docs name, or (for an
// API with neither) the operations its own judged SDKs agree on. One shape, so claims and absence
// proofs never care which one they hold.
import type { OperationKey } from "../match/key.js";
import { operationKey } from "../match/key.js";
import { compileRoutes, type HttpVerb, type RouteTable } from "../match/route.js";
import type { DocsExtraction } from "../routes/docs.js";
import type { SdkModel, SourceRef } from "./model.js";
import type { SpecView } from "./spec-view.js";

export interface RefOperation {
  key: OperationKey;
  method: HttpVerb;
  /** The path to match on: a spec's x-path when it carries one, else the template as written. */
  path: string;
  deprecated: boolean;
  operationId?: string;
  queryParams?: string[];
  bodyFields?: string[];
  source: SourceRef | { url: string };
}

export type ReferenceModel =
  | { kind: "spec"; view: SpecView }
  | { kind: "docs-derived"; operations: RefOperation[]; docs: { operations: number; pagesRead: number; source: string } }
  | { kind: "sdk-consensus"; operations: RefOperation[]; quorum: number; members: string[] };

export function referenceFromSpec(view: SpecView): ReferenceModel {
  return { kind: "spec", view };
}

/** From the existing docs reader's output (routes/docs.ts DocsExtraction). This file imports that type only. */
export function referenceFromDocs(docs: DocsExtraction): ReferenceModel {
  const byKey = new Map<string, RefOperation>();
  for (const endpoint of docs.endpoints) {
    const key = operationKey(endpoint.verb, endpoint.path);
    if (byKey.has(`${endpoint.verb} ${endpoint.shape}`)) continue;
    byKey.set(`${endpoint.verb} ${endpoint.shape}`, {
      key,
      method: endpoint.verb,
      path: endpoint.path,
      deprecated: false,
      queryParams: [...endpoint.query],
      bodyFields: [...endpoint.body],
      source: /^https?:\/\//i.test(endpoint.file) ? { url: endpoint.file } : { file: endpoint.file, line: endpoint.line },
    });
  }
  const operations = [...byKey.values()];
  return { kind: "docs-derived", operations, docs: { operations: operations.length, pagesRead: docs.filesRead, source: docs.source } };
}

/** An operation is in the consensus when at least `quorum` (default 2) judged sources send it with no name-guess field,
 *  or when one source's answer key lists it. Only judged sources vote. Built by stage s3-tables. */
export function referenceFromConsensus(models: readonly SdkModel[], quorum = 2): ReferenceModel {
  void models;
  void quorum;
  throw new Error("referenceFromConsensus is not built yet: stage s3-tables of PR 4 builds it");
}

/** The reference's operations in one list. */
export function referenceOperations(reference: ReferenceModel): RefOperation[] {
  if (reference.kind !== "spec") return reference.operations;
  return reference.view.operations.map((operation) => ({
    key: operation.key,
    method: operation.method,
    path: operation.matchPath,
    deprecated: operation.deprecated,
    operationId: operation.operationId,
    queryParams: operation.queryParams,
    bodyFields: operation.bodyFields,
    source: { file: operation.file, line: 0 },
  }));
}

const TABLES = new WeakMap<ReferenceModel, RouteTable<RefOperation>>();

/** compileRoutes over the reference's (method, path) rows with its base paths; one table per reference. */
export function referenceTable(reference: ReferenceModel): RouteTable<RefOperation> {
  const cached = TABLES.get(reference);
  if (cached) return cached;
  const table = compileRoutes(
    referenceOperations(reference).map((operation) => ({ method: operation.method, path: operation.path, value: operation })),
    { basePaths: referenceBasePaths(reference) },
  );
  TABLES.set(reference, table);
  return table;
}

/** Server path prefixes the reference declares ("/v1"). Docs and consensus references declare none. */
export function referenceBasePaths(reference: ReferenceModel): string[] {
  return reference.kind === "spec" ? [...reference.view.basePaths] : [];
}
