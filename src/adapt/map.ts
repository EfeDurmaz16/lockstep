// Map spec operations to SDK methods by the route each method sends. Names only break ties,
// and only stand in for a route when the method's route could not be read at all.
//
// Two rules carry the correctness:
//   - A method whose route was read is never mapped to an operation with a different route.
//     Name matching mapped GET /emails to emails.attachments.list because the words matched.
//   - A pair whose resource words disagree with the path (audiences.list sending GET /segments)
//     is never high, even when the route matches: it is an alias or a naming bug, and a
//     reviewer should see it.
import type { ApiIR, Operation } from "../ir.js";
import { identWords, pathShape } from "../routes/normalize.js";
import type { OperationMapping, SdkMethod, SdkRoute, SdkSurface } from "./types.js";
import { planCall } from "./plan.js";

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
  if (lower.length > 3 && lower.endsWith("s") && !lower.endsWith("ss")) return lower.slice(0, -1);
  return lower;
}

/** Static words of a path, stemmed, with kebab and snake segments also joined: api-keys gives api, key, apikey. */
export function pathWords(path: string): Set<string> {
  const out = new Set<string>();
  for (const segment of path.split("/")) {
    if (!segment || segment.startsWith("{") || /^v\d+(\.\d+)?$/i.test(segment)) continue;
    const words = segment.split(/[-_.]/).filter(Boolean);
    for (const word of words) out.add(stem(word));
    out.add(stem(words.join("")));
  }
  return out;
}

/** Resource words of a method path: contacts.segments.add gives contact, segment; listNotes gives note. */
export function methodWords(path: string): string[] {
  const parts = path.split(".").filter(Boolean);
  const words: string[] = [];
  parts.forEach((part, index) => {
    const split = identWords(part);
    const keep = index === parts.length - 1 ? split.filter((word) => !VERB_WORDS.has(word)) : split;
    words.push(...keep.map(stem));
    if (index < parts.length - 1 && split.length > 1) words.push(stem(split.join("")));
  });
  return [...new Set(words.filter((word) => word.length > 1))];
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

function fitOf(op: Operation, method: SdkMethod, route: SdkRoute, matchedBy: Fit["matchedBy"]): Fit {
  const path = pathWords(op.path);
  const words = methodWords(method.path);
  const corroborated = words.some((word) => path.has(word));
  const strangers = words.filter((word) => !path.has(word));
  let score = 0;
  if (route.via.length === 0) score += 4;
  if (!method.aliasOf) score += 2;
  if (corroborated) score += 3;
  score -= 2 * strangers.length;
  if (!method.isAsync || method.path.endsWith("_async") === false) score += 0;
  if (/_async$|Async$/.test(method.path)) score -= 1;
  if (leafVerbAgrees(op, method)) score += 1;
  if (new Set(method.routes.map((entry) => entry.shape)).size > 1) score -= 1;
  return { method, route, score, corroborated, strangers, words, matchedBy };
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
    if (!list.some((row) => row.method === entry.method && row.route.shape === entry.route.shape && row.matchedBy === entry.matchedBy)) list.push(entry);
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

/** Map every spec operation to the SDK method that sends its route. */
export function mapSurface(ir: ApiIR, surface: SdkSurface): OperationMapping[] {
  const prefix = serverPrefix(ir);
  const index = indexRoutes(surface, prefix);
  // Methods whose route could not be read are the only ones a name may speak for.
  const unreadable = surface.methods.filter((method) => method.routes.length === 0 && method.unread.length > 0);
  return opsOf(ir).map((op): OperationMapping => {
    const base = {
      operationId: op.id,
      method: op.method.toUpperCase(),
      path: op.path,
      pathParams: op.pathParams.map((param) => ({ name: param.name, integer: param.schema.kind === "integer" })),
    };
    const key = routeKey(op.method, op.path);
    const hits = index.get(key) ?? [];
    if (hits.length) {
      const exact = hits.filter((hit) => hit.matchedBy === "exact");
      const pool = exact.length ? exact : hits;
      const fits = pool.map((hit) => fitOf(op, hit.method, hit.route, hit.matchedBy)).sort((a, b) => b.score - a.score || a.method.path.length - b.method.path.length || a.method.path.localeCompare(b.method.path));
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
      }
      if (runnerUp && runnerUp.score === best.score) {
        confidence = "medium";
        reasons.push(`${runnerUp.method.path} sends the same route and scores the same`);
      }
      const alternatives = [...new Set(fits.filter((fit) => fit.method !== best.method).map((fit) => fit.method.path))];
      const call = planCall(op, best.method, best.route, surface.language);
      return {
        ...base,
        target: best.method.path,
        confidence,
        evidence: "route",
        reasons,
        sites: [...new Set(fits.filter((fit) => fit.method === best.method).map((fit) => siteOf(fit.route)))],
        ...(alternatives.length ? { alternatives } : {}),
        ...(call ? { call } : {}),
      };
    }
    // Name fallback: only methods with no readable route, and only when every resource word fits the path.
    const ranked = unreadable
      .map((method) => ({ method, score: nameScore(op, method) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score || a.method.path.localeCompare(b.method.path));
    const guess = ranked[0];
    if (guess) {
      const unread = guess.method.unread[0]!;
      const call = planCall(op, guess.method, undefined, surface.language);
      return {
        ...base,
        target: guess.method.path,
        confidence: "low",
        evidence: "name",
        reasons: [`route not readable (${unread.reason} at ${unread.file}:${unread.line}); the name agrees, unverified`],
        sites: guess.method.unread.map((site) => `${site.file}:${site.line}`),
        ...(call ? { call } : {}),
      };
    }
    // Missing. Say what the SDK does instead when it reaches the same path with another verb, or
    // when a method's name and verb fit but its path differs: both are drift a reviewer must see.
    const shapePath = pathShape(op.path);
    const otherVerb = surface.methods.flatMap((method) => method.routes.filter((route) => route.via.length === 0 && pathShape(route.path) === shapePath && route.verb !== op.method.toUpperCase()).map((route) => ({ method, route })));
    if (otherVerb.length) {
      const pick = otherVerb.sort((a, b) => nameScore(op, b.method) - nameScore(op, a.method))[0]!;
      const call = planCall(op, pick.method, pick.route, surface.language);
      return {
        ...base,
        target: "",
        confidence: "low",
        evidence: "none",
        reasons: ["no SDK method sends this route", `${pick.method.path} sends ${pick.route.verb} ${pick.route.path} (${siteOf(pick.route)}) where the spec says ${op.method.toUpperCase()}`],
        drift: { target: pick.method.path, sends: `${pick.route.verb} ${pick.route.path}`, site: siteOf(pick.route) },
        ...(call ? { call } : {}),
      };
    }
    const holeCount = op.pathParams.length;
    const fitting = surface.methods.filter((method) => method.routes.length > 0 && nameScore(op, method) > 0 && method.routes.some((route) => route.verb === op.method.toUpperCase() && route.binding.holes.length === holeCount));
    const agreeing = fitting.filter((method) => leafVerbAgrees(op, method));
    const near = (agreeing.length ? agreeing : fitting).slice(0, 3);
    const reasons = ["no SDK method sends this route"];
    const sentBy = (method: SdkMethod): SdkRoute => method.routes.find((route) => route.verb === op.method.toUpperCase() && route.binding.holes.length === holeCount)!;
    for (const method of near) {
      const sent = sentBy(method);
      reasons.push(`${method.path} has a fitting name but sends ${sent.verb} ${sent.path} (${siteOf(sent)})`);
    }
    const closest = near[0];
    if (closest && agreeing.includes(closest)) {
      const sent = sentBy(closest);
      const call = planCall(op, closest, sent, surface.language);
      return {
        ...base,
        target: "",
        confidence: "low",
        evidence: "none",
        reasons,
        drift: { target: closest.path, sends: `${sent.verb} ${sent.path}`, site: siteOf(sent) },
        ...(call ? { call } : {}),
      };
    }
    return { ...base, target: "", confidence: "low", evidence: "none", reasons };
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
