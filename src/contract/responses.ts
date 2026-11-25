/**
 * Which declared response a status code falls under: the exact code, then the range ("4XX"),
 * then `default` (OpenAPI 3.x, Responses Object).
 */
import type { ContractOperation, PickedResponse } from "./types.js";

export function pickResponse(operation: ContractOperation, status: number): PickedResponse {
  const exact = operation.responses.find((response) => response.status === status);
  if (exact) return { response: exact, via: "exact" };
  const range = `${Math.floor(status / 100)}XX`;
  const ranged = operation.responses.find((response) => response.status === range);
  if (ranged) return { response: ranged, via: "range" };
  const fallback = operation.responses.find((response) => response.status === "default");
  if (fallback) return { response: fallback, via: "default" };
  return { via: "none" };
}
