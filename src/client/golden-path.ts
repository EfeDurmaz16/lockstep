/**
 * The golden path (design-pr3 3.10 and 4.14): the one ranked list of
 * operations a newcomer should call first. [0] is the quickstart operation for
 * the README, the quickstart files and CLI.md, which today each pick their own
 * (rankedExampleCandidates and pickExample in src/legacy-emit/docs.ts, which
 * stay until stage m1-switch points their callers here).
 *
 * Candidates: not deprecated, not a variant, no file upload in the body, no
 * stream-only response, and every required input has an example value.
 *
 *   rank 1  a list with no path parameter
 *   rank 2  a create with a JSON body of at most 6 required fields
 *   rank 3  a get whose only path parameter is the identity of a resource that also has a list
 *   rank 4  any other candidate that is neither destructive nor money (so an API with no
 *           list, create or get still has a quickstart, as the old pick guaranteed)
 *
 * Inside a rank: the resource with the most operations first, then the
 * shortest route, then graph order.
 */
import type { OperationKey } from "../match/key.js";
import { isTypeRef } from "../graph/types.js";
import type { OperationContract, ResourceNode, WireField } from "./model.js";

/** At most this many required body fields for a create to be a quickstart. */
const CREATE_FIELD_LIMIT = 6;

function hasExample(contract: OperationContract, field: WireField): boolean {
  const examples = contract.examples;
  switch (field.in) {
    case "path": return examples.path[field.wire] !== undefined;
    case "query": return examples.query[field.wire] !== undefined;
    case "header": return examples.headers[field.wire] !== undefined;
    case "cookie": return false;
    case "body": return examples.body !== undefined;
  }
}

function uploadsFile(contract: OperationContract): boolean {
  const body = contract.body;
  if (!body || body.encoding !== "multipart") return false;
  // A body read as one value cannot be looked into here; a multipart one may hold a file.
  if (body.mode === "value") return true;
  return contract.fields.some((field) => field.in === "body" && !isTypeRef(field.type) && field.type.scalar.kind === "binary");
}

function quickstartCandidate(contract: OperationContract): boolean {
  if (contract.deprecation || contract.variant || uploadsFile(contract) || contract.response.kind === "sse") return false;
  if (contract.body?.required && contract.examples.body === undefined) return false;
  return contract.fields.every((field) => !field.required || hasExample(contract, field));
}

function pathFields(contract: OperationContract): WireField[] {
  return contract.fields.filter((field) => field.in === "path");
}

function requiredBodyFields(contract: OperationContract): number {
  if (!contract.body) return 0;
  if (contract.body.mode === "value") return contract.body.required ? 1 : 0;
  return contract.fields.filter((field) => field.in === "body" && field.required).length;
}

/** The route ends in this field, and it is not marked as anything but the item's identity. */
function isIdentity(contract: OperationContract, field: WireField): boolean {
  if (field.role !== undefined && field.role !== "identity") return false;
  return contract.route.path.replace(/\/+$/, "").endsWith(`{${field.wire}}`);
}

function rankOf(contract: OperationContract, listed: ReadonlySet<string>): number | undefined {
  const path = pathFields(contract);
  if (contract.kind === "list" && path.length === 0) return 1;
  if (contract.kind === "create" && contract.body?.encoding === "json" && requiredBodyFields(contract) <= CREATE_FIELD_LIMIT) return 2;
  if (contract.kind === "get" && path.length === 1 && isIdentity(contract, path[0]!) && listed.has(contract.resource.join("."))) return 3;
  if (contract.safety.class !== "destructive" && contract.safety.class !== "money") return 4;
  return undefined;
}

function operationCounts(tree: ResourceNode): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (node: ResourceNode): void => {
    out.set(node.path.join("."), node.operations.length);
    for (const child of node.children) walk(child);
  };
  walk(tree);
  return out;
}

export function goldenPath(operations: ReadonlyMap<OperationKey, OperationContract>, tree: ResourceNode): OperationKey[] {
  const contracts = [...operations.values()];
  const listed = new Set(contracts.filter((contract) => contract.kind === "list").map((contract) => contract.resource.join(".")));
  const counts = operationCounts(tree);
  const ranked = contracts.flatMap((contract, order) => {
    if (!quickstartCandidate(contract)) return [];
    const rank = rankOf(contract, listed);
    return rank === undefined ? [] : [{ key: contract.key, rank, size: counts.get(contract.resource.join(".")) ?? 0, route: contract.route.path.length, order }];
  });
  ranked.sort((left, right) => left.rank - right.rank || right.size - left.size || left.route - right.route || left.order - right.order);
  return ranked.map((row) => row.key);
}
