import { asVerb, cleanPath, pathParams, routeShape } from "../match/route.js";
import {
  identWords,
  isBareVerb,
  isDataReceiver,
  isRequestName,
  isServerReceiver,
  isTransportName,
  isTransportReceiver,
  verbFromName,
} from "./normalize.js";
import type { Candidate, CallSite, Confidence, HttpVerb, RouteOperation, UnparsedSite } from "./types.js";

export { confidenceOf } from "./coverage.js";

export interface Finalized {
  callSites: CallSite[];
  unparsed: UnparsedSite[];
  wrappers: string[];
  /** Methods that are the SDK's transport (wrappers and their bodies), by Class.method. */
  transportMethods: Set<string>;
  /** Last names of the functions the call sites call: get, executeGetRequest, fetch_url. */
  transportNames: Set<string>;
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
  const pending: { candidate: Candidate; verb?: HttpVerb; evident?: boolean }[] = [];
  const wrappers = new Set<string>();
  const transports = new Set<string>();
  // Transports that reached a path with a leading slash or with two or more segments. Only these
  // vouch for a bare verb on a one-segment relative path, because `request.get("api_key")` and
  // `session.get("user")` look exactly like `client.get("users")` otherwise.
  const provenTransports = new Set<string>();
  const deferred: { candidate: Candidate; site: CallSite }[] = [];
  // Candidate order, so a deferred site is sorted back to where it was read.
  const readOrder = new Map<CallSite, number>();

  const requestObjects: Candidate[] = [];
  for (const [index, candidate] of expandBranches(candidates).entries()) {
    // A lowercase verb string ("post") only counts next to a transport-named callee or receiver.
    const trustedLiteral = !candidate.verbLoose || isTransportName(candidate.callee) || isTransportReceiver(candidate.receiver);
    const literal = trustedLiteral ? asVerb(candidate.verbLiteral) : undefined;
    const named = verbFromName(candidate.callee);
    const verb = literal ?? named;
    const cleaned = candidate.rawPath !== undefined ? cleanPath(candidate.rawPath) : undefined;
    // app.get("/health", handler) and Rails `post "/x", to: "c#a"` register server routes.
    if (isServerReceiver(candidate.receiver) || (candidate.handlerArg && !isTransportReceiver(candidate.receiver))) continue;
    if (!verb) {
      // A transport-named call with a real path and no readable verb is worth reporting.
      // A one-segment relative "path" with no verb is any string argument at all ("f", "anthropic.messages.create").
      const pathShaped = cleaned !== undefined && (cleaned.kind === "absolute" || cleaned.path.split("/").filter(Boolean).length >= 2);
      if (cleaned !== undefined && !candidate.pathFromParam && (pathShaped || !isBareVerb(candidate.callee))) {
        // Kept when the callee says it sends a request and the path is path-shaped, or when the
        // callee produced routes elsewhere (loops' _makeQuery({ path }) with no method: is a GET by
        // default, which is not written at the call).
        pending.push({ candidate, evident: pathShaped && isRequestName(candidate.callee) });
      } else if (candidate.rawPath === undefined && !candidate.pathFromParam && isRequestAction(candidate.callee) && isTransportReceiver(candidate.receiver)) {
        // $this->transporter->request($payload), c.httpClient.Do(req): the request was built elsewhere.
        requestObjects.push(candidate);
      }
      continue;
    }
    if (candidate.pathFromParam) {
      wrappers.add(candidate.method);
      continue;
    }
    if (!cleaned) {
      // Reported without a matching route elsewhere when the call itself says it is HTTP: a verb
      // literal, a verb-named transport (makeGetRequest), a bare verb on a transport receiver, or a
      // template with a static path segment that only failed on an unknown prefix.
      const evident =
        literal !== undefined ||
        (!isBareVerb(candidate.callee) && isRequestName(candidate.callee)) ||
        (isBareVerb(candidate.callee) && isTransportReceiver(candidate.receiver)) ||
        (candidate.rawPath !== undefined && /\/[A-Za-z]/.test(candidate.rawPath));
      pending.push({ candidate, verb, evident });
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
        (literal !== undefined && (isTransportName(candidate.callee) || isTransportReceiver(candidate.receiver)));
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
      // A callee that is nothing but a verb names the request it sends; any other name-derived verb is a guess.
      verbFrom: literal !== undefined || bare ? "literal" : "name",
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

  // Two branches that clean to the same path (`q ? `/keys?${q}` : "/keys"`) are one call site.
  const seenSites = new Set<string>();
  for (let index = callSites.length - 1; index >= 0; index -= 1) {
    const site = callSites[index]!;
    const key = `${site.file}:${site.line}:${site.callee}:${site.shape}`;
    if (seenSites.has(key)) callSites.splice(index, 1);
    else seenSites.add(key);
  }

  const unparsed: UnparsedSite[] = [];
  const acceptedCallees = new Set(callSites.map((site) => site.callee.split(".").pop()!));
  const isPlumbing = plumbingOf(candidates, acceptedCallees, wrappers);
  for (const { candidate, verb, evident } of pending) {
    // The body of the SDK's own transport (executeHttpRequest, newRequest) builds every request
    // from its parameters; what it cannot read there is not a missed route.
    if (isPlumbing(candidate.method)) continue;
    // A verb with nothing else (method.equals("GET"), Method.from("post")) is a comparison, not a call.
    if (candidate.verbOnly) continue;
    // A call with no verb literal, no transport name and no transport receiver is only reported when
    // the same function produced a route elsewhere in this SDK. That keeps map.get(key),
    // JSONObject.put(key, value) and friends out of the unparsed list.
    const known = transports.has(transportKey(candidate)) || (!isBareVerb(candidate.callee) && acceptedCallees.has(candidate.callee));
    if (!known && !evident) continue;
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

  // One request-object report per method, and none where the method already shows a site.
  const shown = new Set([...callSites, ...unparsed].map((site) => `${site.file}#${site.method}`));
  for (const candidate of requestObjects) {
    const key = `${candidate.file}#${candidate.method}`;
    if (shown.has(key) || wrappers.has(candidate.method) || isPlumbing(candidate.method)) continue;
    shown.add(key);
    unparsed.push({
      file: candidate.file,
      line: candidate.line,
      callee: transportKey(candidate),
      method: candidate.method,
      reason: "request-object",
      snippet: (candidate.pathArgText ?? "").replace(/\s+/g, " ").slice(0, 160),
      language: candidate.language,
    });
  }

  callSites.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || readOrder.get(a)! - readOrder.get(b)!);
  unparsed.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  // A pass-through only counts as a transport wrapper when calls to it produced routes.
  const confirmed = [...wrappers].filter((name) => acceptedCallees.has(name.split(".").pop()!)).sort();
  const transportMethods = new Set([...wrappers, ...candidates.map((candidate) => candidate.method).filter(isPlumbing)]);
  return { callSites, unparsed, wrappers: confirmed, transportMethods, transportNames: acceptedCallees };
}

/**
 * Methods that are the SDK's transport: named like one (executeHttpRequest, newRequest, fetch_url,
 * perform) and reached from the call sites or wrappers by name, a few calls deep.
 */
function plumbingOf(candidates: Candidate[], acceptedCallees: Set<string>, wrappers: Set<string>): (method: string) => boolean {
  const last = (name: string): string => name.split(".").pop() ?? name;
  const calls = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const owner = last(candidate.method);
    const set = calls.get(owner) ?? new Set<string>();
    set.add(candidate.callee);
    calls.set(owner, set);
  }
  const reached = new Set<string>([...acceptedCallees, ...[...wrappers].map(last)]);
  for (let round = 0; round < 3; round += 1) {
    for (const name of [...reached]) for (const callee of calls.get(name) ?? []) reached.add(callee);
  }
  return (method: string): boolean => {
    if (wrappers.has(method)) return true;
    const name = last(method);
    return reached.has(name) && !isBareVerb(name) && (isTransportName(name) || isRequestAction(name));
  };
}

/** A candidate whose path is a conditional becomes one candidate per branch. */
function expandBranches(candidates: Candidate[]): Candidate[] {
  const out: Candidate[] = [];
  for (const candidate of candidates) {
    out.push(candidate);
    for (const alt of candidate.altPaths ?? []) out.push({ ...candidate, rawPath: alt, altPaths: [] });
  }
  return out;
}

const REQUEST_ACTIONS = new Set(["request", "send", "execute", "perform", "call", "dispatch", "invoke", "do", "exec", "fetch", "transmit", "run"]);

/** The callee hands a prepared request to the wire: request, send, Do, execute, perform. */
function isRequestAction(callee: string): boolean {
  const words = identWords(callee);
  return words.length > 0 && words.length <= 3 && REQUEST_ACTIONS.has(words[words.length - 1]!) || REQUEST_ACTIONS.has(words[0] ?? "");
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
