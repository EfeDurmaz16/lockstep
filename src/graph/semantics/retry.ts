import { IDEMPOTENCY_HEADER, SAFE_METHODS } from "../../ir.js";
import type { OperationNode, ParamDecl, ResponseDecl, RetryFacts } from "../types.js";

/**
 * What the spec says about repeating a request. These are facts, not a
 * policy: whether a client retries, and whether it ever sends a key of its own,
 * is decided once in the client model (DECISIONS 2026-08-25: the key is the
 * caller's, and a keyless unsafe request is not replayed).
 *
 * - `safe`: GET and QUERY (the modeled methods of `SAFE_METHODS`; HEAD is not modeled).
 * - `idempotent`: safe, PUT and DELETE.
 * - `idempotencyHeader`: the header parameter the spec declares under the one
 *   spelling every generated transport writes (`idempotency-key`, any casing),
 *   as declared, with its pointer.
 * - `retryAfter`: the first declared `Retry-After` header on any response.
 */
export function retryFacts(route: OperationNode["route"], params: readonly ParamDecl[], responses: readonly ResponseDecl[]): RetryFacts {
  const method = route.method.toUpperCase();
  const safe = (SAFE_METHODS as readonly string[]).includes(method);
  const idempotent = safe || method === "PUT" || method === "DELETE";
  const key = params.find((param) => param.in === "header" && param.wire.toLowerCase() === IDEMPOTENCY_HEADER);
  let retryAfter: RetryFacts["retryAfter"];
  for (const response of responses) {
    const header = response.headers.find((candidate) => candidate.wire.toLowerCase() === "retry-after");
    if (header) {
      retryAfter = { value: "header", source: "declared", confidence: "high", pointer: header.pointer };
      break;
    }
  }
  return {
    safe,
    idempotent,
    ...(key ? { idempotencyHeader: { value: key.wire, source: "declared" as const, confidence: "high" as const, pointer: key.pointer } } : {}),
    ...(retryAfter ? { retryAfter } : {}),
  };
}
