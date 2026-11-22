// Map spec operations to SDK methods by the route each method sends. Names only break ties,
// and only stand in for a route when the method's route could not be read at all.
//
// Two rules carry the correctness:
//   - A method whose route was read is never mapped to an operation with a different route.
//     Name matching mapped GET /emails to emails.attachments.list because the words matched.
//   - A pair whose resource words disagree with the path (audiences.list sending GET /segments,
//     emails.attachments.list sending GET /emails, emails.get sending GET /emails/{id}/attachments)
//     is never high, even when the route matches: it is an alias or a naming bug, and a
//     reviewer should see it. One shared word is not agreement.
//   - A name stands in for at most one operation, never for a verb its own name contradicts
//     (orders.get is not DELETE /orders/{id}), and never counts as mapped in the headline.
//   - Drift is named only when the SDK plausibly meant this operation: same path with another
//     verb, or a path one static segment off. A method that already serves another operation
//     is that operation's, not a drifted copy of this one.
import type { ApiIR, Operation } from "../ir.js";
import { pathShape } from "../match/route.js";
import { identWords } from "../routes/normalize.js";
import type { OperationMapping, SdkMethod, SdkRoute, SdkSurface } from "./types.js";
import { opaqueFields, planCall } from "./plan.js";

const VERB_WORDS = new Set([
  "list", "get", "retrieve", "read", "fetch", "find", "search", "create", "add", "new", "post", "put", "patch", "update",
  "set", "edit", "modify", "delete", "del", "remove", "destroy", "send", "cancel", "verify", "duplicate", "publish",
  "stop", "start", "replay", "rotate", "revoke", "reply", "forward", "all", "by", "id", "for", "with", "async", "perform",
  "do", "make", "upload", "download",
]);

export function stem(word: string): string {
  const lower = word.toLowerCase();
  if (lower.length > 4 && lower.endsWith("ies")) return `${lower.slice(0, -3)}y`;
  if (lower.length > 3 && lower.endsWith("ses")) return lower.slice(0, -2);
  // inboxes, batches, pushes: the plural adds "es", not "s".
  if (lower.length > 4 && /(x|ch|sh|z)es$/.test(lower)) return lower.slice(0, -2);
  if (lower.length > 3 && lower.endsWith("s") && !lower.endsWith("ss")) return lower.slice(0, -1);
  return lower;
}

/**
 * Static words of a path, stemmed, with kebab and snake segments also joined (api-keys gives
 * api, key, apikey) and two adjacent static segments joined (/oauth/grants gives oauthgrant,
 * the word oauthGrants carries).
 */
export function pathWords(path: string): Set<string> {
  const out = new Set<string>();
  let previous: string | undefined;
  for (const segment of path.split("/")) {
    if (!segment || segment.startsWith("{") || /^v\d+(\.\d+)?$/i.test(segment)) {
      previous = undefined;
      continue;
    }
    const words = segment.split(/[-_.]/).filter(Boolean);
    for (const word of words) out.add(stem(word));
    out.add(stem(words.join("")));
    if (previous) out.add(stem(`${previous}${words.join("")}`));
    previous = words.join("");
  }
  return out;
}

/** Resource words of a method path: contacts.segments.add gives contact, segment; listNotes gives note. */
export function methodWords(path: string, groupings?: ReadonlySet<string>): string[] {
  const parts = path.split(".").filter(Boolean);
  const words: string[] = [];
  parts.forEach((part, index) => {
    // A namespace that only groups others (groupingsOf) names no resource.
    if (groupings && index < parts.length - 1 && groupings.has(parts.slice(0, index + 1).join("."))) return;
    const split = identWords(part);
    const keep = index === parts.length - 1 ? split.filter((word) => !VERB_WORDS.has(word)) : split;
    words.push(...keep.map(stem));
    if (index < parts.length - 1 && split.length > 1) words.push(stem(split.join("")));
  });
  return [...new Set(words.filter((word) => word.length > 1))];
}

/** Verb words grouped by what they do: a leaf in one group contradicts an operation in another. */
const VERB_CLASSES: Record<string, string[]> = {
  read: ["get", "retrieve", "read", "fetch", "find", "list", "all", "search"],
  create: ["create", "add", "new", "post"],
  update: ["update", "set", "edit", "modify", "patch", "put"],
  delete: ["delete", "del", "remove", "destroy"],
};

function verbClassOf(op: Operation): string | undefined {
  const verb = op.method.toUpperCase();
  if (verb === "GET" || verb === "HEAD") return "read";
  if (verb === "POST") return "create";
  if (verb === "PUT" || verb === "PATCH") return "update";
  if (verb === "DELETE") return "delete";
  return undefined;
}

/** The method's leaf verb says another kind of action than the operation: get for DELETE, delete for GET. */
export function leafVerbContradicts(op: Operation, method: SdkMethod): boolean {
  const leaf = identWords(method.path.split(".").pop() ?? "")[0] ?? "";
  const leafClass = Object.entries(VERB_CLASSES).find(([, words]) => words.includes(leaf))?.[0];
  if (!leafClass) return false;
  const opClass = verbClassOf(op);
  // POST also carries actions and reads by body (search, list with filters); only a write verb of another kind contradicts it.
  if (opClass === "create") return leafClass === "update" || leafClass === "delete";
  return opClass !== undefined && leafClass !== opClass;
}

/** Words the method's leaf says, verbs included: inboxes.threads.emails.reply says reply. */
function leafWords(method: SdkMethod): string[] {
  return identWords(method.path.split(".").pop() ?? "").map(stem);
}

/** The last static segment of the path is not among the method's words: emails.get sending GET /emails/{id}/attachments. */
function lastSegmentUnnamed(op: Operation, method: SdkMethod, words: string[]): string | undefined {
  if (!words.length) return undefined;
  const last = op.path.split("/").filter((part) => part && !part.startsWith("{") && !/^v\d+(\.\d+)?$/i.test(part)).pop();
  if (!last) return undefined;
  const said = new Set([...words, ...leafWords(method)]);
  return [...pathWords(last)].some((word) => said.has(word)) ? undefined : last;
}

function leafVerbAgrees(op: Operation, method: SdkMethod): boolean {
  const leaf = identWords(method.path.split(".").pop() ?? "")[0] ?? "";
  const verb = op.method.toUpperCase();
  if (verb === "GET") return op.kind === "list" ? ["list", "all", "search", "find"].includes(leaf) : ["get", "retrieve", "read", "fetch", "find"].includes(leaf);
  if (verb === "POST") return ["create", "add", "new", "send", "post"].includes(leaf);
  if (verb === "PATCH" || verb === "PUT") return ["update", "set", "edit", "modify", "patch", "put"].includes(leaf);
  if (verb === "DELETE") return ["delete", "del", "remove", "destroy"].includes(leaf);
  return false;
}

interface Fit {
  method: SdkMethod;
  route: SdkRoute;
  score: number;
  corroborated: boolean;
  /** Resource words of the method that the path does not have. */
  strangers: string[];
  words: string[];
  matchedBy: "exact" | "base-path";
}

/**
 * Namespaces of the surface that hold no method of their own, only other namespaces: openai's `admin` and
 * `beta` (admin.organization.users.list, beta.assistants.create). They group resources and name none, so
 * their words are no stranger to a path. A namespace with a method of its own (emails, with emails.send)
 * names a resource, and `emails.attachments.list` sending GET /emails still names another one.
 */
function groupingsOf(surface: SdkSurface): ReadonlySet<string> {
  const parents = new Set<string>();
  const prefixes = new Set<string>();
  for (const method of surface.methods) {
    const parts = method.path.split(".").filter(Boolean);
    parents.add(parts.slice(0, -1).join("."));
    for (let end = 1; end < parts.length; end += 1) prefixes.add(parts.slice(0, end).join("."));
  }
  return new Set([...prefixes].filter((prefix) => !parents.has(prefix)));
}

function fitOf(op: Operation, method: SdkMethod, route: SdkRoute, matchedBy: Fit["matchedBy"], groupings: ReadonlySet<string> = new Set()): Fit {
  const path = pathWords(op.path);
  const words = methodWords(method.path);
  const naming = groupings.size ? new Set(methodWords(method.path, groupings)) : undefined;
  const corroborated = words.some((word) => path.has(word));
  // A joined word (inboxthreademail from InboxThreadEmails) is no stranger when each of its words is in the path.
  const joined = new Map(method.path.split(".").slice(0, -1).map((part) => identWords(part)).filter((split) => split.length > 1).map((split) => [stem(split.join("")), split.map(stem)] as const));
  // OAuthGrants splits into o, auth, grants: "auth" is part of the path word oauth, not another resource.
  const inPathWord = (word: string): boolean => word.length >= 4 && [...path].some((entry) => entry.length > word.length && (entry.startsWith(word) || entry.endsWith(word)));
  const strangers = words.filter((word) => (naming === undefined || naming.has(word)) && !path.has(word) && !inPathWord(word) && !(joined.get(word)?.every((part) => path.has(part) || inPathWord(part)) ?? false));
  let score = 0;
  if (route.via.length === 0) score += 4;
  if (!method.aliasOf) score += 2;
  if (corroborated) score += 3;
  score -= 2 * strangers.length;
  // A grouping namespace's words are no stranger, but a method without them is the plainer one
  // (responses.create over beta.responses.create when both send POST /responses).
  if (naming) score -= words.filter((word) => !naming.has(word) && !path.has(word)).length;
  if (!method.isAsync || method.path.endsWith("_async") === false) score += 0;
  if (/_async$|Async$/.test(method.path)) score -= 1;
  if (leafVerbAgrees(op, method)) score += 1;
  if (new Set(method.routes.map((entry) => entry.shape)).size > 1) score -= 1;
  return { method, route, score, corroborated, strangers, words, matchedBy };
}

/** The hole names of a path template in order: /contacts/{id}/topics gives "id". */
function holeNames(path: string): string {
  return [...path.matchAll(/\{([^}]*)\}/g)].map((match) => match[1]).join(",");
}

/** Path prefix the spec's server URL carries: https://api.x.test/v1 gives /v1. */
function serverPrefix(ir: ApiIR): string {
  try {
    const path = new URL(ir.baseUrl).pathname.replace(/\/+$/, "");
    return path === "/" ? "" : path;
  } catch {
    return "";
  }
}

function routeKey(verb: string, path: string): string {
  return `${verb.toUpperCase()} ${pathShape(path)}`;
}

function siteOf(route: SdkRoute): string {
  return `${route.file}:${route.line}`;
}

/** Index every route the SDK sends by verb and path shape, with the spec's base path both ways. */
function indexRoutes(surface: SdkSurface, prefix: string): Map<string, { method: SdkMethod; route: SdkRoute; matchedBy: Fit["matchedBy"] }[]> {
  const index = new Map<string, { method: SdkMethod; route: SdkRoute; matchedBy: Fit["matchedBy"] }[]>();
  const add = (key: string, entry: { method: SdkMethod; route: SdkRoute; matchedBy: Fit["matchedBy"] }): void => {
    const list = index.get(key) ?? [];
    // One entry per method and shape, except two alternatives of one send with other hole names (byRouteRow picks).
    if (!list.some((row) => row.method === entry.method && row.route.shape === entry.route.shape && row.matchedBy === entry.matchedBy && holeNames(row.route.path) === holeNames(entry.route.path))) list.push(entry);
    index.set(key, list);
  };
  for (const method of surface.methods) {
    for (const route of method.routes) {
      add(routeKey(route.verb, route.path), { method, route, matchedBy: "exact" });
      if (prefix && route.path.startsWith(`${prefix}/`)) add(routeKey(route.verb, route.path.slice(prefix.length)), { method, route, matchedBy: "base-path" });
      if (prefix && !route.path.startsWith(`${prefix}/`)) add(routeKey(route.verb, `${prefix}${route.path}`), { method, route, matchedBy: "base-path" });
    }
  }
  return index;
}

function nameScore(op: Operation, method: SdkMethod): number {
  const path = pathWords(op.path);
  const words = methodWords(method.path);
  if (!words.length || !words.every((word) => path.has(word))) return 0;
  // The last static segment of the path must be among the method's words: GET /emails/{id}/attachments needs attachment.
  const last = [...pathWords(op.path.split("/").filter((part) => part && !part.startsWith("{")).pop() ?? "")];
  if (last.length && !last.some((word) => words.includes(word))) return 0;
  return words.length + (leafVerbAgrees(op, method) ? 2 : 0);
}

function opsOf(ir: ApiIR): Operation[] {
  return ir.resources.flatMap((resource) => resource.operations);
}

/** Static segments of a path, and how many segments it has: /v1/shipments/{id} gives [v1, shipments] of 3. */
function segments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/** Same number of segments, holes in the same places, and exactly one static segment different. */
function oneSegmentOff(a: string, b: string): boolean {
  const left = segments(pathShape(a));
  const right = segments(pathShape(b));
  if (left.length !== right.length) return false;
  let differ = 0;
  for (let index = 0; index < left.length; index += 1) {
    const x = left[index]!;
    const y = right[index]!;
    if ((x === "{}") !== (y === "{}")) return false;
    if (x !== y) differ += 1;
  }
  return differ === 1;
}

type Base = Pick<OperationMapping, "operationId" | "method" | "path" | "pathParams">;

function baseOf(op: Operation): Base {
  return {
    operationId: op.id,
    method: op.method.toUpperCase(),
    path: op.path,
    pathParams: op.pathParams.map((param) => ({ name: param.name, integer: param.schema.kind === "integer" })),
  };
}

/** Pass 1: the method that sends this operation's route, if any. */
function byRouteRow(op: Operation, surface: SdkSurface, index: ReturnType<typeof indexRoutes>, prefix: string, groupings: ReadonlySet<string> = new Set()): { row: OperationMapping; method: SdkMethod } | undefined {
  const hits = index.get(routeKey(op.method, op.path)) ?? [];
  if (!hits.length) return undefined;
  const exact = hits.filter((hit) => hit.matchedBy === "exact");
  const pool = exact.length ? exact : hits;
  // Last, between two alternatives of one method's send (`/contacts/${o.email ? o.email : o.id}`): the one whose holes the spec names.
  const named = (fit: Fit): number => Number(holeNames(fit.route.path) === holeNames(op.path));
  const fits = pool
    .map((hit) => fitOf(op, hit.method, hit.route, hit.matchedBy, groupings))
    .sort((a, b) => b.score - a.score || a.method.path.length - b.method.path.length || a.method.path.localeCompare(b.method.path) || named(b) - named(a));
  const best = fits[0]!;
  // The same implementation reached by a second path (InboxThreadEmails.list and
  // InboxThreads.Emails.list) is one method, not a competing one.
  const sameCode = (fit: typeof best): boolean => fit.method.impl === best.method.impl && siteOf(fit.route) === siteOf(best.route);
  const runnerUp = fits.find((fit) => fit.method !== best.method && !sameCode(fit));
  const reasons: string[] = [`sends ${best.route.verb} ${best.route.path} at ${siteOf(best.route)}`];
  if (best.route.via.length) reasons.push(`through ${best.route.via.join(" -> ")}`);
  if (best.matchedBy === "base-path") reasons.push(`matched after aligning the base path ${prefix}`);
  let confidence: "high" | "medium" = "high";
  if (best.method.aliasOf) {
    confidence = "medium";
    reasons.push(`alias: ${best.method.path} is ${best.method.aliasOf} under another name`);
  }
  if (best.words.length > 0 && !best.corroborated) {
    confidence = "medium";
    reasons.push(`resource words disagree: the method says ${best.words.join(", ")}, the path says ${[...pathWords(op.path)].join(", ") || "nothing"}`);
  } else if (best.strangers.length > 0) {
    // emails.attachments.list sending GET /emails shares "email" and still names another resource.
    confidence = "medium";
    reasons.push(`resource words disagree: the method names ${best.strangers.join(", ")}, which ${op.path} does not have`);
  }
  const unnamed = lastSegmentUnnamed(op, best.method, best.words);
  if (unnamed && !(best.words.length > 0 && !best.corroborated)) {
    confidence = "medium";
    reasons.push(`the path ends in ${unnamed}, which ${best.method.path} does not name`);
  }
  if (runnerUp && runnerUp.score === best.score) {
    confidence = "medium";
    reasons.push(`${runnerUp.method.path} sends the same route and scores the same`);
  }
  // The route is right, but the adapter cannot promise every body field reaches the wire in the
  // SDK's spelling: audit may then report a field the SDK did send under another key as dropped.
  // Only an operation that sends a body can lose body keys (plan.ts places a body on the same terms).
  const opaque = Boolean(op.body) && op.method !== "get" ? opaqueFields(best.route.binding.body) : [];
  if (opaque.length) {
    confidence = "medium";
    reasons.push(`body keys sent as given, not renamed: ${opaque.join("; ")}`);
  }
  const alternatives = [...new Set(fits.filter((fit) => fit.method !== best.method).map((fit) => fit.method.path))];
  const call = planCall(op, best.method, best.route, surface.language);
  return {
    method: best.method,
    row: {
      ...baseOf(op),
      target: best.method.path,
      confidence,
      evidence: "route",
      reasons,
      sites: [...new Set(fits.filter((fit) => fit.method === best.method).map((fit) => siteOf(fit.route)))],
      ...(alternatives.length ? { alternatives } : {}),
      ...(call ? { call } : {}),
    },
  };
}

/** Map every spec operation to the SDK method that sends its route. */
export function mapSurface(ir: ApiIR, surface: SdkSurface): OperationMapping[] {
  const prefix = serverPrefix(ir);
  const index = indexRoutes(surface, prefix);
  const groupings = groupingsOf(surface);
  const ops = opsOf(ir);
  const rows = new Map<string, OperationMapping>();
  /** Methods that serve an operation by the route they send. They are that operation's, and nothing else's drift. */
  const claimed = new Set<SdkMethod>();
  for (const op of ops) {
    const found = byRouteRow(op, surface, index, prefix, groupings);
    if (!found) continue;
    rows.set(op.id, found.row);
    claimed.add(found.method);
  }

  // Pass 2, name fallback: only methods with no readable route, only when every resource word
  // fits the path and the leaf verb does not contradict the operation, and one operation per method.
  const unreadable = surface.methods.filter((method) => method.routes.length === 0 && method.unread.length > 0);
  const candidates = ops
    .filter((op) => !rows.has(op.id))
    .flatMap((op) => unreadable
      .filter((method) => !leafVerbContradicts(op, method))
      .map((method) => ({ op, method, score: nameScore(op, method), arity: method.params.filter((param) => !param.optional && !param.rest).length === op.pathParams.length ? 1 : 0 }))
      .filter((row) => row.score > 0))
    .sort((a, b) => b.score - a.score || b.arity - a.arity || a.method.path.localeCompare(b.method.path) || a.op.id.localeCompare(b.op.id));
  const standsIn = new Map<SdkMethod, string>();
  for (const { op, method } of candidates) {
    if (rows.has(op.id) || standsIn.has(method)) continue;
    standsIn.set(method, op.id);
    const unread = method.unread[0]!;
    const call = planCall(op, method, undefined, surface.language);
    rows.set(op.id, {
      ...baseOf(op),
      target: method.path,
      confidence: "low",
      evidence: "name",
      reasons: [`route not readable (${unread.reason} at ${unread.file}:${unread.line}); the name agrees, unverified`],
      sites: method.unread.map((site) => `${site.file}:${site.line}`),
      ...(call ? { call } : {}),
    });
  }

  // Pass 3, missing. Name what the SDK does instead only when it plausibly meant this operation.
  return ops.map((op): OperationMapping => {
    const done = rows.get(op.id);
    if (done) return done;
    const base = baseOf(op);
    const lost = candidates.find((row) => row.op === op);
    const reasons = ["no SDK method sends this route"];
    if (lost) reasons.push(`${lost.method.path} fits by name but its route is not readable and it already stands in for ${standsIn.get(lost.method)}`);
    const free = (method: SdkMethod): boolean => !claimed.has(method);
    const verb = op.method.toUpperCase();
    // Same path, another verb: updateNote sends PUT /notes/{id} where the spec says PATCH. A route that carries
    // the spec server's base path (PUT /v1/notes/{id} under https://api.notes.test/v1) is the same path, as in indexRoutes.
    const shapePath = pathShape(op.path);
    const underBase = (path: string): string => (prefix && path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : path);
    const otherVerb = surface.methods
      .filter(free)
      .flatMap((method) => method.routes.filter((route) => route.via.length === 0 && pathShape(underBase(route.path)) === shapePath && route.verb !== verb).map((route) => ({ method, route })))
      .filter((hit) => !leafVerbContradicts(op, hit.method));
    // One static segment off, same verb, and the name fits: createShipment sends POST /v1/shipment.
    const holeCount = op.pathParams.length;
    const offByOne = surface.methods
      .filter(free)
      .filter((method) => nameScore(op, method) > 0 && leafVerbAgrees(op, method))
      .flatMap((method) => method.routes.filter((route) => route.verb === verb && route.binding.holes.length === holeCount && oneSegmentOff(underBase(route.path), op.path)).map((route) => ({ method, route })));
    const pick = [...otherVerb.sort((a, b) => nameScore(op, b.method) - nameScore(op, a.method)), ...offByOne][0];
    if (!pick) return { ...base, target: "", confidence: "low", evidence: "none", reasons };
    const sameShape = pathShape(underBase(pick.route.path)) === shapePath;
    // Said in the spec's terms, under its server's base path, like the operation it stands next to.
    const sent = `${pick.route.verb} ${underBase(pick.route.path)}`;
    reasons.push(sameShape
      ? `${pick.method.path} sends ${sent} (${siteOf(pick.route)}) where the spec says ${verb}`
      : `${pick.method.path} has a fitting name but sends ${sent} (${siteOf(pick.route)})`);
    const call = planCall(op, pick.method, pick.route, surface.language);
    return {
      ...base,
      target: "",
      confidence: "low",
      evidence: "none",
      reasons,
      drift: { target: pick.method.path, sends: sent, site: siteOf(pick.route) },
      ...(call ? { call } : {}),
    };
  });
}

/** Routes the SDK sends that no spec operation declares. */
export function sdkOnlyRoutes(ir: ApiIR, surface: SdkSurface): { method: string; verb: SdkRoute["verb"]; path: string; site: string }[] {
  const prefix = serverPrefix(ir);
  const declared = new Set(opsOf(ir).flatMap((op) => {
    const keys = [routeKey(op.method, op.path)];
    if (prefix) keys.push(routeKey(op.method, `${prefix}${op.path}`));
    return keys;
  }));
  const out: { method: string; verb: SdkRoute["verb"]; path: string; site: string }[] = [];
  const seen = new Set<string>();
  for (const method of surface.methods) {
    if (method.aliasOf) continue;
    for (const route of method.routes) {
      if (route.via.length) continue;
      const key = routeKey(route.verb, route.path);
      const stripped = prefix && route.path.startsWith(`${prefix}/`) ? routeKey(route.verb, route.path.slice(prefix.length)) : key;
      if (declared.has(key) || declared.has(stripped)) continue;
      const id = `${key} ${method.path}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ method: method.path, verb: route.verb, path: route.path, site: siteOf(route) });
    }
  }
  return out;
}
