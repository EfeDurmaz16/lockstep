import {
  asVerb,
  cleanPath,
  isBareVerb,
  isDataReceiver,
  isServerReceiver,
  isTransportName,
  isTransportReceiver,
  pathParams,
  routeShape,
  verbFromName,
} from "./normalize.js";
import type { Candidate, CallSite, Confidence, HttpVerb, RouteOperation, UnparsedSite } from "./types.js";

export interface Finalized {
  callSites: CallSite[];
  unparsed: UnparsedSite[];
  wrappers: string[];
}

const WRITE_VERBS = new Set<HttpVerb>(["POST", "PUT", "PATCH"]);

function transportKey(candidate: Candidate): string {
  return candidate.receiver ? `${candidate.receiver}.${candidate.callee}` : candidate.callee;
}

const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*(\[\])?$/;

function unique(values: string[]): string[] {
  return [...new Set(values.filter((value) => PARAM_NAME.test(value)))];
}

/** A computed key such as submission[{qid}] is not a name; its presence means the list is incomplete. */
function hasComputedName(values: string[]): boolean {
  return values.some((value) => !PARAM_NAME.test(value));
}

/**
 * The single place that decides what is an HTTP call site.
 *
 * A candidate becomes a call site when it has a verb (a literal at the call, or
 * the called function's name) and an argument that reduces to a path template.
 * A path with a leading slash or a host is taken as is. A path without one
 * (`user/forms`, common in PHP, Go and Ruby clients) is only taken when the
 * callee reads like a transport, so `params.put("offset", x)` and
 * `headers.get("accept")` are never routes.
 *
 * A call whose path argument is just a parameter of the enclosing function is a
 * pass-through wrapper (`get(url) { return this.inner.get(url) }`): it is not a
 * call site and not a failure. Calls to a known transport whose path could not
 * be read are reported as unparsed. Nothing is guessed.
 */
export function finalizeCandidates(candidates: Candidate[]): Finalized {
  const callSites: CallSite[] = [];
  const pending: { candidate: Candidate; verb?: HttpVerb }[] = [];
  const wrappers = new Set<string>();
  const transports = new Set<string>();
  // Transports that reached a path with a leading slash or with two or more segments. Only these
  // vouch for a bare verb on a one-segment relative path, because `request.get("api_key")` and
  // `session.get("user")` look exactly like `client.get("users")` otherwise.
  const provenTransports = new Set<string>();
  const deferred: { candidate: Candidate; site: CallSite }[] = [];
  // Candidate order, so a deferred site is sorted back to where it was read.
  const readOrder = new Map<CallSite, number>();

  for (const [index, candidate] of candidates.entries()) {
    const literal = asVerb(candidate.verbLiteral);
    const named = verbFromName(candidate.callee);
    const verb = literal ?? named;
    const cleaned = candidate.rawPath !== undefined ? cleanPath(candidate.rawPath) : undefined;
    // app.get("/health", handler) and Rails `post "/x", to: "c#a"` register server routes.
    if (isServerReceiver(candidate.receiver) || (candidate.handlerArg && !isTransportReceiver(candidate.receiver))) continue;
    if (!verb) {
      // A transport-named call with a real path and no readable verb is worth reporting.
      if (cleaned?.kind === "absolute" && isTransportName(candidate.callee) && !candidate.pathFromParam) {
        pending.push({ candidate });
      }
      continue;
    }
    if (candidate.pathFromParam) {
      wrappers.add(candidate.method);
      continue;
    }
    if (!cleaned) {
      pending.push({ candidate, verb });
      continue;
    }
    let confidence: Confidence;
    const bare = isBareVerb(candidate.callee);
    let needsProof = false;
    if (cleaned.kind === "absolute") {
      // A bare verb on a data receiver (cache.get("/users"), params.get("/x")) is a lookup.
      if (bare && !literal && isDataReceiver(candidate.receiver)) continue;
      confidence = literal || bare || isTransportName(candidate.callee) ? "high" : "medium";
    } else {
      const trusted =
        (!bare && isTransportName(candidate.callee)) ||
        (bare && isTransportReceiver(candidate.receiver)) ||
        (literal !== undefined && isTransportName(candidate.callee));
      // A verb literal next to a slash-less path (request("GET", "user")) is still weaker evidence
      // than a transport name; a bare verb on an unknown receiver (cache.get("notes/all")) is none.
      const plausible = literal !== undefined && !bare;
      if (!trusted && !plausible) continue;
      confidence = trusted ? "high" : "medium";
      // A bare verb with a one-segment, slash-less path is the shape of every dictionary lookup.
      needsProof = bare && !literal && cleaned.path.split("/").filter(Boolean).length < 2;
    }
    const payload = candidate.payload ?? [];
    const write = WRITE_VERBS.has(verb);
    const query = unique([...cleaned.query, ...(candidate.query ?? []), ...(write ? [] : payload)]);
    const body = unique([...(candidate.body ?? []), ...(write ? payload : [])]);
    const hasNames = query.length + body.length > 0;
    const site: CallSite = {
      verb,
      path: cleaned.path,
      shape: routeShape(verb, cleaned.path),
      pathParams: pathParams(cleaned.path),
      query,
      body,
      paramsEvidence: hasNames ? candidate.paramsEvidence ?? "literal" : "none",
      paramsOpen: (candidate.paramsOpen ?? false) || hasComputedName([...payload, ...(candidate.query ?? []), ...(candidate.body ?? [])]),
      ...(candidate.encoding ? { encoding: candidate.encoding } : {}),
      file: candidate.file,
      line: candidate.line,
      method: candidate.method,
      callee: transportKey(candidate),
      confidence,
      language: candidate.language,
    };
    readOrder.set(site, index);
    if (needsProof) {
      deferred.push({ candidate, site });
      continue;
    }
    transports.add(transportKey(candidate));
    provenTransports.add(transportKey(candidate));
    callSites.push(site);
  }
  for (const { candidate, site } of deferred) {
    if (!provenTransports.has(transportKey(candidate))) continue;
    transports.add(transportKey(candidate));
    callSites.push(site);
  }

  const unparsed: UnparsedSite[] = [];
  const acceptedCallees = new Set(callSites.map((site) => site.callee.split(".").pop()!));
  for (const { candidate, verb } of pending) {
    // Only calls to a function that produced a route elsewhere in this SDK are reported. That
    // keeps map.get(key), JSONObject.put(key, value) and friends out of the unparsed list.
    const known = transports.has(transportKey(candidate)) || (!isBareVerb(candidate.callee) && acceptedCallees.has(candidate.callee));
    if (!known) continue;
    // A wrapper forwarding to another wrapper is plumbing, not a missed route.
    if (wrappers.has(candidate.method) && !verb) continue;
    unparsed.push({
      file: candidate.file,
      line: candidate.line,
      callee: transportKey(candidate),
      method: candidate.method,
      reason: verb ? "dynamic-path" : "verb-unknown",
      snippet: (candidate.pathArgText ?? "").replace(/\s+/g, " ").slice(0, 160),
      language: candidate.language,
    });
  }

  callSites.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || readOrder.get(a)! - readOrder.get(b)!);
  unparsed.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  // A pass-through only counts as a transport wrapper when calls to it produced routes.
  const confirmed = [...wrappers].filter((name) => acceptedCallees.has(name.split(".").pop()!)).sort();
  return { callSites, unparsed, wrappers: confirmed };
}

export function groupOperations(callSites: CallSite[]): RouteOperation[] {
  const byShape = new Map<string, RouteOperation>();
  for (const site of callSites) {
    const existing = byShape.get(site.shape);
    if (existing) existing.sites.push(site);
    else byShape.set(site.shape, { verb: site.verb, path: site.path, shape: site.shape, sites: [site] });
  }
  return [...byShape.values()].sort((a, b) => a.shape.split(" ")[1]!.localeCompare(b.shape.split(" ")[1]!) || a.verb.localeCompare(b.verb));
}

export function confidenceOf(extracted: number, unparsed: number): { ratio: number; level: Confidence; extracted: number; unparsed: number } {
  const total = extracted + unparsed;
  const ratio = total === 0 ? 0 : extracted / total;
  const level: Confidence = total === 0 ? "low" : ratio >= 0.95 ? "high" : ratio >= 0.8 ? "medium" : "low";
  return { ratio: Number(ratio.toFixed(4)), level, extracted, unparsed };
}
