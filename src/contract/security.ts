/**
 * Where the document says a credential goes, and whether a recorded request carries one there.
 * Presence and placement only: this never reads, compares or returns a credential's value.
 */
import { header, headers, type WireRequest } from "../wirekit/exchange.js";
import { queryPairs } from "./params.js";
import type { ContractOperation, WirePlacement, SecurityAlternative, SecurityReading } from "./types.js";

/**
 * One placement per scheme of the AND group, with the name as the document writes it (a header name
 * is matched without case). An `unsupported` scheme has none: the document does not say where it goes.
 */
export function placementsOf(alternative: SecurityAlternative): WirePlacement[] {
  const out: WirePlacement[] = [];
  for (const { decl } of alternative.schemes) {
    if (decl.kind === "bearer" || decl.kind === "oauth2" || decl.kind === "openIdConnect") out.push({ in: "header", name: "authorization", scheme: "bearer" });
    else if (decl.kind === "basic") out.push({ in: "header", name: "authorization", scheme: "basic" });
    else if (decl.kind === "apiKey") out.push({ in: decl.in, name: decl.name });
    else if (decl.kind === "inferredHeaderKey") out.push({ in: "header", name: decl.name });
  }
  return out;
}

function queryNames(request: WireRequest): Set<string> {
  return new Set(queryPairs(request.query).map(([name]) => name));
}

function cookieNames(request: WireRequest): Set<string> {
  return new Set(headers(request, "cookie").flatMap((line) => line.split(/;\s*/)).filter(Boolean).map((pair) => (pair.split("=", 1)[0] ?? "").trim()));
}

function authorizationScheme(request: WireRequest): "bearer" | "basic" | undefined {
  const value = header(request, "authorization");
  if (value === undefined) return undefined;
  if (/^bearer\s+\S/i.test(value)) return "bearer";
  if (/^basic\s+\S/i.test(value)) return "basic";
  return undefined;
}

function carries(request: WireRequest, placement: WirePlacement): boolean {
  if (placement.in === "query") return queryNames(request).has(placement.name);
  if (placement.in === "cookie") return cookieNames(request).has(placement.name);
  const value = header(request, placement.name);
  if (value === undefined || value.trim() === "") return false;
  return placement.scheme === undefined || authorizationScheme(request) === placement.scheme;
}

/** Where a credential under this name sits when it is not where the document puts it. */
function elsewhere(request: WireRequest, expected: WirePlacement): WirePlacement | undefined {
  if (expected.in === "header" && expected.scheme !== undefined) {
    // An Authorization header with another scheme, or with a bare token.
    if (header(request, "authorization") !== undefined) {
      const scheme = authorizationScheme(request);
      return { in: "header", name: "authorization", ...(scheme ? { scheme } : {}) };
    }
    return undefined;
  }
  // The same name in another place, matched without case: a header name moved into the query keeps its spelling or loses it.
  const wanted = expected.name.toLowerCase();
  if (expected.in !== "header" && header(request, expected.name) !== undefined) return { in: "header", name: expected.name };
  if (expected.in !== "query") {
    const name = [...queryNames(request)].find((candidate) => candidate.toLowerCase() === wanted);
    if (name !== undefined) return { in: "query", name };
  }
  if (expected.in !== "cookie") {
    const name = [...cookieNames(request)].find((candidate) => candidate.toLowerCase() === wanted);
    if (name !== undefined) return { in: "cookie", name };
  }
  // An API key the document names, sent as a bearer token instead.
  if (authorizationScheme(request) !== undefined && !(expected.in === "header" && expected.name.toLowerCase() === "authorization")) {
    return { in: "header", name: "authorization", scheme: authorizationScheme(request)! };
  }
  return undefined;
}

/**
 * The operation's security is an OR of AND groups. Satisfied by the first group whose every
 * placement is on the request; an operation with no group, or with an empty group, needs nothing.
 * When none is satisfied, `missing` and `misplaced` describe the group that came closest.
 */
export function readSecurity(operation: ContractOperation, request: WireRequest): SecurityReading {
  if (operation.security.length === 0) return { satisfied: true, alternative: { schemes: [] }, found: [] };
  let best: { missing: WirePlacement[] } | undefined;
  for (const alternative of operation.security) {
    const placements = placementsOf(alternative);
    const missing = placements.filter((placement) => !carries(request, placement));
    if (missing.length === 0) return { satisfied: true, alternative, found: placements };
    if (!best || missing.length < best.missing.length) best = { missing };
  }
  const misplaced: Array<{ expected: WirePlacement; found: WirePlacement }> = [];
  const missing: WirePlacement[] = [];
  for (const expected of best?.missing ?? []) {
    const found = elsewhere(request, expected);
    if (found) misplaced.push({ expected, found });
    else missing.push(expected);
  }
  return { satisfied: false, missing, misplaced };
}

/** True when every security alternative of the operation names a scheme: a call without a credential is not accepted. */
export function needsCredential(operation: Pick<ContractOperation, "security">): boolean {
  return operation.security.some((alternative) => alternative.schemes.length > 0) && !operation.security.some((alternative) => alternative.schemes.length === 0);
}
