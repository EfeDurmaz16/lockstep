// The recovery engine: merge static routes (SDK call sites, docs, Postman
// requests) and observed exchanges (HAR, the recording proxy, Postman saved
// responses) into one draft OpenAPI 3.1 document plus a review list.
//
// Rules that decide what goes into the draft:
//   - An operation exists when any source names it, keyed by verb + path shape.
//   - Traffic decides disputes it can see: a static route one edit away from an
//     observed route the API answered with 2xx is excluded (and reported).
//   - Disputes traffic cannot see (two SDKs, two verbs, nothing recorded) keep
//     both sides in the draft and become review items.
//   - Every element carries x-lockstep-source. Nothing is invented silently.
import { pathShape } from "../routes/normalize.js";
import { buildFleet, surfaceFromDocs, surfaceFromExtraction, type SurfaceInput } from "../routes/fleet.js";
import type { DocsExtraction } from "../routes/docs.js";
import type { HttpVerb, RouteExtraction } from "../routes/types.js";
import { confidenceFor, emptyShape, mergeShapes, observe, observeWireValue, provenanceOf, schemaFor, signature, type Kind, type Shape } from "./infer.js";
import { AUTH_QUERY, authFromRequest, isFormMedia, isJsonMedia, parseJsonText, REDACTED } from "./redact.js";
import { collectIds, splitPath, TemplateSet } from "./template.js";
import { UNKNOWN_ORIGIN } from "./postman.js";
import { chooseOrigin } from "./host.js";
import { findFolds } from "./fold.js";
import type { Confidence, EvidenceSource, Exchange, ExchangeBody, ObservedAuth, Provenance, RecoverReport, ReviewItem, StaticRoute } from "./types.js";

export interface RecoverInput {
  title?: string;
  /** Overrides the server URL read from traffic. */
  baseUrl?: string;
  sources: EvidenceSource[];
  sdks: Array<{ id: string; extraction: RouteExtraction }>;
  docs: Array<{ id: string; docs: DocsExtraction }>;
  /** Exchanges from HAR files, the recorder and Postman collections, already redacted. */
  exchanges: Exchange[];
  notes?: string[];
}

const VERB_ORDER: HttpVerb[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];
const VERSION_SEGMENT = /^(v\d+(\.\d+)?|api)$/i;
const RANK: Record<string, number> = { sdk: 3, postman: 2, docs: 1, traffic: 0 };

interface QueryDraft {
  shape?: Shape;
  seen: number;
  repeated: boolean;
  sources: Set<string>;
}

interface ResponseDraft {
  shape?: Shape;
  count: number;
  media: Set<string>;
  sources: Set<string>;
  untyped: number;
  where: string[];
}

interface OpDraft {
  verb: HttpVerb;
  path: string;
  shape: string;
  statics: StaticRoute[];
  /** Exchanges with a request (all), and the subset with a response. */
  requests: Exchange[];
  /** Requests the API refused with 400 or 422: evidence of what is required, never of shape. */
  rejected: Exchange[];
  query: Map<string, QueryDraft>;
  pathValues: Map<string, Shape>;
  body?: Shape;
  bodyCount: number;
  bodyMedia: Map<string, number>;
  bodyFiles: Map<string, number>;
  bodySources: Set<string>;
  /** Requests whose body was JSON under another label (curl -d sends form), by declared type. */
  mislabeled: Map<string, number>;
  /** Exchanges whose URL path carried a credential that redaction replaced. */
  pathSecrets: Exchange[];
  responses: Map<number, ResponseDraft>;
  auth: Map<string, { auth: ObservedAuth; count: number }>;
  publicOk: number;
  names: Array<{ name: string; source: string; rank: number }>;
  summaries: string[];
  descriptions: string[];
}

function verbOf(method: string): HttpVerb | undefined {
  const upper = method.toUpperCase();
  return (VERB_ORDER as string[]).includes(upper) ? (upper as HttpVerb) : undefined;
}

function authKey(auth: ObservedAuth): string {
  return auth.kind === "http" ? `http:${auth.scheme}` : `apiKey:${auth.in}:${auth.name.toLowerCase()}`;
}

function schemeName(auth: ObservedAuth): string {
  if (auth.kind === "http") return auth.scheme === "basic" ? "basicAuth" : "bearerAuth";
  const base = auth.name.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").map((part, index) => (index === 0 ? part.toLowerCase() : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())).join("");
  return `${base || "apiKey"}${auth.in === "query" ? "Query" : ""}`;
}

function camelWords(words: string[]): string {
  return words
    .filter(Boolean)
    .map((word, index) => (index === 0 ? word.charAt(0).toLowerCase() + word.slice(1) : word.charAt(0).toUpperCase() + word.slice(1)))
    .join("");
}

function camelName(name: string): string {
  return camelWords(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).map((word, index) => (index === 0 ? word.toLowerCase() : word)));
}

function pascal(name: string): string {
  const camel = camelName(name);
  return camel.charAt(0).toUpperCase() + camel.slice(1);
}

function singular(word: string): string {
  if (/ies$/i.test(word)) return `${word.slice(0, -3)}y`;
  if (/(ss|us|is)$/i.test(word)) return word;
  if (/s$/i.test(word)) return word.slice(0, -1);
  return word;
}

const BARE = new Set(["get", "list", "create", "update", "delete", "remove", "post", "put", "patch", "fetch", "all", "find", "retrieve", "add", "set", "send", "index", "show", "call", "request"]);
const CLASS_NOISE = /(Client|Api|API|Service|Resource|Sdk|SDK)$/;

/** Operation id from an SDK method label: HarborClient.getCustomer to getCustomer, Form.get to getForm. */
function nameFromSdk(method: string): string | undefined {
  const parts = method.split(".").filter(Boolean);
  const leaf = parts.at(-1);
  if (!leaf || /^(<|anonymous|\(|module)/.test(leaf)) return undefined;
  const name = camelName(leaf);
  if (!name) return undefined;
  const owner = parts.length > 1 ? parts[parts.length - 2]!.replace(CLASS_NOISE, "") : "";
  if (BARE.has(name.toLowerCase()) && owner) return `${name}${pascal(owner)}`;
  return name;
}

/** Operation id from a Postman item name: "Get a note" to getNote. Long sentences are not names. */
function nameFromTitle(title: string): string | undefined {
  const words = title.replace(/[^A-Za-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).filter((word) => !/^(a|an|the|of|for|by|to)$/i.test(word));
  if (!words.length || words.length > 6) return undefined;
  return camelWords(words.map((word) => word.toLowerCase()));
}

function heuristicName(verb: HttpVerb, path: string): string {
  const segments = path.split("/").filter(Boolean);
  const statics = segments.filter((segment) => !segment.startsWith("{") && !VERSION_SEGMENT.test(segment));
  const resource = statics.at(-1) ?? "root";
  const endsWithParam = (segments.at(-1) ?? "").startsWith("{");
  const verbWord: Record<HttpVerb, string> = { GET: endsWithParam ? "get" : "list", POST: "create", PUT: "replace", PATCH: "update", DELETE: "delete", HEAD: "head" };
  const owner = statics.length > 1 && !endsWithParam && verb === "GET" ? pascal(singular(statics.at(-2)!)) : "";
  const noun = endsWithParam || verb === "POST" ? singular(resource) : resource;
  return camelWords([verbWord[verb], owner, pascal(noun)]);
}

function basePathOf(paths: string[]): string | undefined {
  if (paths.length < 2) return undefined;
  const counts = new Map<string, number>();
  for (const path of paths) {
    const first = path.split("/")[1] ?? "";
    if (VERSION_SEGMENT.test(first) && path.split("/").length > 2) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] / paths.length >= 0.8 ? `/${best[0]}` : undefined;
}

/** Levenshtein distance, capped: only "one small edit" matters here. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length]!;
}

/** True when two path shapes differ in exactly one static segment by a typo or a plural. */
function nearMiss(left: string, right: string): boolean {
  const a = left.split("/");
  const b = right.split("/");
  if (a.length !== b.length) return false;
  let differs = 0;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] === b[index]) continue;
    if (a[index] === "{}" || b[index] === "{}") return false;
    if (singular(a[index]!) !== singular(b[index]!) && distance(a[index]!, b[index]!) > 2) return false;
    differs += 1;
  }
  return differs === 1;
}

/** True when the one differing segment of two near-miss shapes is a plural or a single-letter edit. */
function oneEdit(left: string, right: string): boolean {
  const a = left.split("/");
  const b = right.split("/");
  const index = a.findIndex((segment, at) => segment !== b[at]);
  if (index === -1) return false;
  return singular(a[index]!) === singular(b[index]!) || distance(a[index]!, b[index]!) === 1;
}

function success(status: number): boolean {
  return status >= 200 && status < 300;
}

function cap<T>(list: T[], max = 5): T[] {
  return list.slice(0, max);
}

function readJson(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (text === undefined || !text.trim()) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function listLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

export function recover(input: RecoverInput): RecoverReport {
  const notes = [...(input.notes ?? [])];
  const sourceById = new Map(input.sources.map((source) => [source.id, source]));
  const kindOf = (id: string): string => sourceById.get(id)?.kind ?? "traffic";
  const labelOf = (id: string): string => sourceById.get(id)?.label ?? id;
  const review: Omit<ReviewItem, "id">[] = [];

  // 1. Static routes, with every source's base path aligned to one canonical prefix.
  const staticBySource = new Map<string, StaticRoute[]>();
  for (const { id, extraction } of input.sdks) {
    staticBySource.set(id, extraction.callSites.map((site) => ({
      source: id,
      verb: site.verb,
      path: site.path,
      query: site.query,
      body: site.body,
      paramsKnown: site.paramsEvidence !== "none" && !site.paramsOpen,
      ...(site.encoding ? { encoding: site.encoding } : {}),
      name: site.method,
      where: `${site.file}:${site.line}`,
    })));
  }
  for (const { id, docs } of input.docs) {
    const surface = surfaceFromDocs(docs);
    staticBySource.set(id, surface.routes.map((route) => ({ source: id, verb: route.verb, path: route.path, query: route.query, body: route.body, paramsKnown: false, where: `${route.file}${route.line > 0 ? `:${route.line}` : ""}` })));
  }

  // Traffic origin and base path come first: the wire is what the routes must match.
  const forced = input.baseUrl ? new URL(input.baseUrl) : undefined;
  const choice = chooseOrigin(input.exchanges, {
    ...(input.baseUrl ? { forced: input.baseUrl } : {}),
    namedHosts: input.docs.flatMap((entry) => entry.docs.hosts),
    skip: UNKNOWN_ORIGIN,
    authOf: (exchange) => authFromRequest(exchange.requestHeaders, exchange.url) !== undefined || (exchange.declaredAuth !== undefined && exchange.declaredAuth !== "none"),
  });
  const mainOrigin = choice.origin;
  if (choice.ambiguous && mainOrigin) {
    review.push({
      kind: "base-url",
      severity: "high",
      title: `Traffic went to ${choice.ranked.length} hosts that look like an API; the draft uses ${mainOrigin}`,
      detail: `${choice.ranked.map((entry) => `${entry.origin} (${entry.requests} request(s), ${entry.shapes} route shape(s), ${entry.authenticated} authenticated)`).join("; ")}. The draft describes one host and leaves the others out.`,
      operations: [],
      evidence: [],
      resolution: `servers[0] is ${mainOrigin}. Pass --base-url to pick another host.`,
    });
  }
  if (choice.telemetry.length) notes.push(`Set aside telemetry hosts: ${choice.telemetry.join(", ")}.`);
  const dropped = new Map<string, number>();
  const exchanges = input.exchanges.filter((exchange) => {
    let origin: string;
    try {
      origin = new URL(exchange.url).origin;
    } catch {
      dropped.set("(bad url)", (dropped.get("(bad url)") ?? 0) + 1);
      return false;
    }
    if (origin === UNKNOWN_ORIGIN || !mainOrigin || origin === mainOrigin) return true;
    dropped.set(origin, (dropped.get(origin) ?? 0) + 1);
    return false;
  });
  if (dropped.size) notes.push(`Ignored exchanges to other hosts: ${[...dropped.entries()].map(([origin, count]) => `${origin} (${count})`).join(", ")}. Pass --base-url to pick a different API host.`);

  const trafficPaths = exchanges.map((exchange) => new URL(exchange.url).pathname);
  const staticBases = [...staticBySource.entries()].map(([id, routes]) => ({ id, base: basePathOf(routes.map((route) => route.path)) }));
  // The wire decides the base path when it is clear: 80% of recorded paths share a version
  // prefix, or none has one. Mixed traffic decides nothing and no source is rewritten.
  let canonicalBase: string | undefined | null = null;
  if (trafficPaths.length) {
    const firsts = trafficPaths.map((path) => path.split("/")[1] ?? "").filter((first) => VERSION_SEGMENT.test(first));
    const counts = new Map<string, number>();
    for (const first of firsts) counts.set(first, (counts.get(first) ?? 0) + 1);
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] / trafficPaths.length >= 0.8) canonicalBase = `/${best[0]}`;
    else if (firsts.length === 0) canonicalBase = undefined;
  } else {
    canonicalBase = staticBases.find((entry) => entry.base)?.base;
  }
  for (const { id, base } of staticBases) {
    if (canonicalBase === null || base === canonicalBase) continue;
    const routes = staticBySource.get(id)!;
    for (const route of routes) {
      const stripped = base && route.path.startsWith(`${base}/`) ? route.path.slice(base.length) : route.path;
      route.path = canonicalBase && !stripped.startsWith(`${canonicalBase}/`) ? `${canonicalBase}${stripped}` : stripped;
    }
    if (base || canonicalBase) notes.push(`${labelOf(id)}: paths were aligned from base path ${base ?? "(none)"} to ${canonicalBase ?? "(none)"} so they compare with the other sources.`);
  }

  // 2. Templates every source states, best rank naming the holes.
  const templates = new TemplateSet();
  for (const routes of staticBySource.values()) for (const route of routes) templates.add(route.path, RANK[kindOf(route.source)] ?? 1);
  for (const exchange of exchanges) if (exchange.pathTemplate) templates.add(exchange.pathTemplate, RANK.postman!);
  const ids = new Set<string>();
  for (const exchange of exchanges) {
    for (const body of [exchange.responseBody, exchange.requestBody]) {
      const parsed = body ? parseJsonText(body.text) : { ok: false as const };
      if (parsed.ok) collectIds(parsed.value, ids);
    }
  }

  // 2b. Literal siblings (/v1/users/octocat, /torvalds, /grace) that are one route with a parameter.
  const staticShapes = new Set([...staticBySource.values()].flatMap((routes) => routes.map((route) => `${route.verb} ${pathShape(route.path)}`)));
  const { folds, pairs } = findFolds(exchanges, templates, ids, staticShapes);
  /** Template path to the hole folding created, so its parameter says how it was guessed. */
  const foldedHoles = new Map<string, { hole: string; values: string[] }>();
  for (const fold of folds) {
    templates.add(fold.template, 0);
    foldedHoles.set(templates.canonical(fold.template), { hole: fold.hole, values: fold.values });
    review.push({
      kind: "folded",
      severity: "low",
      title: `${fold.values.length} literal paths folded into ${fold.verb} ${fold.template}`,
      detail: `Values seen in place of {${fold.hole}}: ${cap(fold.values, 8).join(", ")}${fold.values.length > 8 ? ", ..." : ""}. They are not shaped like ids, but they share every other segment and every one answered the same response shape.`,
      operations: [`${fold.verb} ${pathShape(fold.template)}`],
      evidence: cap(fold.where, 3).map((where) => ({ source: exchanges.find((exchange) => exchange.where === where)?.source ?? "traffic", where })),
      resolution: `One operation with a {${fold.hole}} path parameter at low confidence. Split it again if a value is a fixed route.`,
    });
  }
  for (const pair of pairs) {
    review.push({
      kind: "folded",
      severity: "low",
      title: `${pair.verb} ${pair.paths.join(" and ")} may be one route with a parameter`,
      detail: "The two paths differ in one segment and answered the same response shape. Two values are too few to fold them.",
      operations: pair.paths.map((path) => `${pair.verb} ${pathShape(path)}`),
      evidence: pair.where.map((where) => ({ source: exchanges.find((exchange) => exchange.where === where)?.source ?? "traffic", where })),
      resolution: "Kept as two operations. Record a third value, or template the path by hand.",
    });
  }

  // 3. Operation drafts.
  const ops = new Map<string, OpDraft>();
  const draftFor = (verb: HttpVerb, path: string): OpDraft => {
    const canonical = templates.canonical(path);
    const shape = `${verb} ${pathShape(canonical)}`;
    let op = ops.get(shape);
    if (!op) {
      op = {
        verb, path: canonical, shape, statics: [], requests: [], rejected: [], query: new Map(), pathValues: new Map(), bodyCount: 0, bodyMedia: new Map(), bodyFiles: new Map(), bodySources: new Set(), mislabeled: new Map(), pathSecrets: [],
        responses: new Map(), auth: new Map(), publicOk: 0, names: [], summaries: [], descriptions: [],
      };
      ops.set(shape, op);
    }
    return op;
  };

  for (const routes of staticBySource.values()) {
    for (const route of routes) {
      // Docs samples write example values where SDKs have a hole (/system/plan/FREE against
      // /system/plan/{name}). A docs path that only matches a better-ranked template joins it.
      if (kindOf(route.source) === "docs") {
        const matched = templates.match(route.path, (RANK.docs ?? 1) + 1);
        if (matched && pathShape(matched.path) !== pathShape(route.path)) route.path = templates.canonical(matched.path);
      }
      const op = draftFor(route.verb, route.path);
      op.statics.push(route);
      if (kindOf(route.source) === "sdk" && route.name) {
        const name = nameFromSdk(route.name);
        if (name) op.names.push({ name, source: route.source, rank: RANK.sdk! });
      }
    }
  }

  let unknownVerbs = 0;
  for (const exchange of exchanges) {
    const verb = verbOf(exchange.method);
    if (!verb) {
      unknownVerbs += 1;
      continue;
    }
    const url = new URL(exchange.url);
    const templated = templates.template(url.pathname, ids, exchange.pathTemplate);
    const op = draftFor(verb, templated.path);
    op.requests.push(exchange);
    if (url.pathname.includes(REDACTED) || url.pathname.includes("%5BREDACTED%5D")) op.pathSecrets.push(exchange);
    if (exchange.name) {
      const name = nameFromTitle(exchange.name);
      if (name) op.names.push({ name, source: exchange.source, rank: RANK.postman! });
      if (!op.summaries.includes(exchange.name)) op.summaries.push(exchange.name);
    }
    if (exchange.description && !op.descriptions.includes(exchange.description)) op.descriptions.push(exchange.description);
    for (const [name, value] of Object.entries(templated.values)) {
      if (/^\{.*\}$/.test(value)) continue;
      op.pathValues.set(name, observeWireValue(op.pathValues.get(name), value, exchange.source, "id"));
    }
    // A rejected request may be invalid on purpose: it shapes nothing, it only proves what is required.
    const rejected = exchange.status !== undefined && exchange.status >= 400 && exchange.status < 500 && exchange.status !== 404 && exchange.status !== 401 && exchange.status !== 403;
    if (rejected) op.rejected.push(exchange);
    const accepted = exchange.status === undefined || exchange.status < 400;
    // Query: every name in this request, credentials excluded.
    const names = new Set(accepted ? [...url.searchParams.keys()] : []);
    for (const name of names) {
      if (AUTH_QUERY.test(name)) continue;
      const values = url.searchParams.getAll(name);
      const draft = op.query.get(name) ?? { seen: 0, repeated: false, sources: new Set<string>() };
      draft.seen += 1;
      draft.sources.add(exchange.source);
      draft.repeated ||= values.length > 1;
      for (const value of values) if (value !== "" && value !== "[REDACTED]") draft.shape = observeWireValue(draft.shape, value, exchange.source, name);
      op.query.set(name, draft);
    }
    // Request body.
    const body = exchange.requestBody;
    if (body && accepted && verb !== "GET" && verb !== "HEAD") {
      op.bodyCount += 1;
      op.bodySources.add(exchange.source);
      // Read the body by what it holds: curl -d sends JSON labeled as a form, and a form
      // parser would turn the whole JSON text into one field name.
      const json = parseJsonText(body.text);
      const mediaType = json.ok && !isJsonMedia(body.mediaType) ? "application/json" : body.mediaType;
      if (mediaType !== body.mediaType) op.mislabeled.set(body.mediaType, (op.mislabeled.get(body.mediaType) ?? 0) + 1);
      op.bodyMedia.set(mediaType, (op.bodyMedia.get(mediaType) ?? 0) + 1);
      if (isJsonMedia(mediaType)) {
        if (json.ok) op.body = observe(op.body, json.value, exchange.source);
      } else if (isFormMedia(mediaType) || mediaType === "multipart/form-data") {
        const fields: NonNullable<ExchangeBody["fields"]> = body.fields ?? [...new URLSearchParams(body.text ?? "")].map(([name, value]) => ({ name, value }));
        const object: Record<string, unknown> = {};
        for (const field of fields) {
          if (field.file) {
            op.bodyFiles.set(field.name, (op.bodyFiles.get(field.name) ?? 0) + 1);
            object[field.name] = "file";
          } else {
            object[field.name] = field.value ?? "";
          }
        }
        // Form values are strings on the wire; type them the way a query value is typed.
        const typed = Object.fromEntries(Object.entries(object).map(([name, value]) => [name, typeof value === "string" && !op.bodyFiles.has(name) ? wireJson(value, name) : value]));
        op.body = observe(op.body, typed, exchange.source);
      }
    }
    // Auth and response.
    const auth = authFromRequest(exchange.requestHeaders, exchange.url) ?? (exchange.declaredAuth && exchange.declaredAuth !== "none" ? exchange.declaredAuth : undefined);
    if (auth) {
      const key = authKey(auth);
      const entry = op.auth.get(key) ?? { auth, count: 0 };
      entry.count += 1;
      op.auth.set(key, entry);
    } else if (exchange.status !== undefined && success(exchange.status)) {
      op.publicOk += 1;
    }
    if (exchange.status !== undefined) {
      const response = op.responses.get(exchange.status) ?? { count: 0, media: new Set<string>(), sources: new Set<string>(), untyped: 0, where: [] };
      response.count += 1;
      response.sources.add(exchange.source);
      if (response.where.length < 5) response.where.push(exchange.where);
      const payload = exchange.responseBody;
      if (payload) {
        response.media.add(payload.mediaType);
        const parsed = isJsonMedia(payload.mediaType) || /^\s*[[{]/.test(payload.text ?? "") ? readJson(payload.text) : { ok: false as const };
        if (parsed.ok) response.shape = observe(response.shape, parsed.value, exchange.source);
        else if (payload.text !== undefined && payload.text.trim() !== "" || payload.text === undefined) response.untyped += 1;
      }
      op.responses.set(exchange.status, response);
    }
  }
  if (unknownVerbs) notes.push(`${unknownVerbs} exchange(s) used a method the draft cannot model (OPTIONS, TRACE, custom) and were skipped.`);
  for (const op of ops.values()) {
    if (op.pathSecrets.length) {
      review.push({
        kind: "redacted",
        severity: "high",
        title: `${op.verb} ${op.path}: a path segment carried a credential`,
        detail: `${op.pathSecrets.length} recorded request(s) had a value shaped like a credential in the URL path (a bot token, a JWT, a vendor key, or a value sent as a credential elsewhere). Redaction replaced it, and the segment became a path parameter instead of a route name. If the API takes its key in the path, generated SDKs will ask for it as an argument.`,
        operations: [op.shape],
        evidence: cap(op.pathSecrets.map((exchange) => ({ source: exchange.source, where: exchange.where })), 3),
        resolution: "Kept as a path parameter. No credential value is in the draft. Declare the auth by hand if the key belongs to every route.",
      });
    }
    if (op.mislabeled.size) {
      const labels = [...op.mislabeled.entries()].map(([type, count]) => `${count} as ${type || "(no type)"}`).join(", ");
      review.push({
        kind: "encoding-mismatch",
        severity: "low",
        title: `${op.verb} ${op.path}: JSON bodies were sent under another content type`,
        detail: `Request bodies that parse as JSON were labeled ${labels}. That is what curl -d does without -H 'content-type: application/json'. The API accepted them, so the server may ignore the header.`,
        operations: [op.shape],
        evidence: [],
        resolution: "The draft reads and declares them as application/json.",
      });
    }
  }

  // 4. Conflicts traffic can settle: a route one edit away from an observed one.
  //    Absence of traffic is not contradiction. A route is left out only when the API
  //    refused it (requested, answered only 404 or 405), or when it was never requested,
  //    the sources that name it do not name the answered twin, another source does, and
  //    the two differ by a plural or one letter. Everything else stays in the draft at low
  //    confidence and becomes a question for the reviewer.
  const observedOk = (op: OpDraft): boolean => [...op.responses.keys()].some(success);
  const excluded: Array<{ op: OpDraft; twin: OpDraft }> = [];
  const hasTraffic = exchanges.some((exchange) => exchange.status !== undefined && kindOf(exchange.source) === "traffic");
  // A route the API only ever answered 404 or 405 is as unproven as one never called.
  const unanswered = (op: OpDraft): boolean => op.requests.length === 0 || (op.responses.size > 0 && [...op.responses.keys()].every((status) => status === 404 || status === 405));
  for (const op of [...ops.values()]) {
    if (!hasTraffic || !unanswered(op)) continue;
    const path = op.shape.split(" ")[1]!;
    const twin = [...ops.values()].find((other) => other !== op && other.verb === op.verb && observedOk(other) && nearMiss(path, other.shape.split(" ")[1]!));
    if (!twin) continue;
    const offenders = [...new Set(op.statics.map((route) => route.source))];
    const twinNamers = [...new Set(twin.statics.map((route) => route.source))];
    const agreeing = twinNamers.filter((id) => !offenders.includes(id));
    const refused = op.requests.length > 0;
    const sameSource = offenders.some((id) => twinNamers.includes(id));
    const status = [...twin.responses.keys()].find(success);
    const evidence = [...op.statics.map((route) => ({ source: route.source, where: route.where })), ...cap(op.requests.map((exchange) => exchange.where), 2).map((where) => ({ source: op.requests[0]!.source, where })), ...cap(twin.responses.get(status!)!.where, 2).map((where) => ({ source: [...twin.responses.get(status!)!.sources][0]!, where }))];
    const callers = offenders.length ? listLabels(offenders.map(labelOf)) : "the client that sent it";
    const verbWord = offenders.length > 1 ? "call" : "calls";
    if (refused || (!sameSource && agreeing.length > 0 && oneEdit(path, twin.shape.split(" ")[1]!))) {
      excluded.push({ op, twin });
      ops.delete(op.shape);
      review.push({
        kind: "path-mismatch",
        severity: "high",
        title: `${callers} ${verbWord} ${op.verb} ${op.path}; the API answered ${twin.verb} ${twin.path}`,
        detail: `Recorded traffic shows ${twin.verb} ${twin.path} returning ${status}${agreeing.length ? `, and ${listLabels(agreeing.map(labelOf))} ${agreeing.length > 1 ? "call" : "calls"} the same route` : ""}. ${op.verb} ${op.path} ${refused ? `was answered ${[...op.responses.keys()].join(", ")} on ${op.requests.length} request(s)` : "was never observed"}. It is one edit away, which reads as a bug in ${callers}.`,
        operations: [op.shape, twin.shape],
        evidence,
        resolution: `Left out of the draft. ${twin.verb} ${twin.path} is in it.`,
      });
      continue;
    }
    review.push({
      kind: "path-mismatch",
      severity: sameSource ? "low" : "medium",
      title: `${callers} ${verbWord} ${op.verb} ${op.path}, never recorded; the API answered ${twin.verb} ${twin.path}`,
      detail: sameSource
        ? `${callers} also ${verbWord} ${twin.verb} ${twin.path}, so these are most likely two real routes and the tests only exercised one.`
        : `The two paths differ in one segment. ${op.verb} ${op.path} may be a typo in ${callers}, or a real route the recorded tests never called.`,
      operations: [op.shape, twin.shape],
      evidence,
      resolution: "Kept in the draft at low confidence. One recorded request settles it.",
    });
  }

  // Verb disagreement traffic can see: the API answered one verb, a source calls another and not that one.
  for (const op of ops.values()) {
    if (op.requests.length > 0 || !hasTraffic) continue;
    const path = op.shape.split(" ")[1]!;
    const answered = [...ops.values()].filter((other) => other !== op && other.shape.split(" ")[1] === path && observedOk(other));
    if (!answered.length) continue;
    const callers = [...new Set(op.statics.map((route) => route.source))].filter((id) => !answered.some((other) => other.statics.some((route) => route.source === id)));
    if (!callers.length) continue;
    review.push({
      kind: "verb-mismatch",
      severity: "medium",
      title: `${listLabels(callers.map(labelOf))} ${callers.length > 1 ? "send" : "sends"} ${op.verb} ${op.path}; traffic only shows ${answered.map((other) => other.verb).join(" and ")}`,
      detail: `The API answered ${answered.map((other) => `${other.verb} (${[...other.responses.keys()].join(", ")})`).join(" and ")} on this path. ${op.verb} was never recorded, so it may not exist, or the tests never exercised it.`,
      operations: [op.shape, ...answered.map((other) => other.shape)],
      evidence: op.statics.map((route) => ({ source: route.source, where: route.where })),
      resolution: `Kept in the draft at low confidence. One recorded ${op.verb} request settles it.`,
    });
  }

  // 5. Conflicts between static sources, from the fleet comparison (verb, prefix and parameter drift).
  const surfaces: SurfaceInput[] = [];
  for (const { id, extraction } of input.sdks) surfaces.push({ ...surfaceFromExtraction(id, extraction), label: labelOf(id) });
  for (const { id, docs } of input.docs) surfaces.push({ ...surfaceFromDocs(docs), id, label: labelOf(id) });
  if (surfaces.length >= 2) {
    const fleet = buildFleet(surfaces, { now: new Date(0) });
    const map: Record<string, ReviewItem["kind"] | undefined> = { "verb-drift": "verb-mismatch", "prefix-drift": "prefix-mismatch", "param-drift": "param-mismatch" };
    for (const finding of fleet.findings) {
      const kind = map[finding.kind];
      if (!kind) continue;
      review.push({
        kind,
        severity: finding.severity === "info" ? "low" : finding.severity,
        title: finding.title,
        detail: finding.detail,
        operations: finding.operations,
        evidence: finding.evidence.map((evidence) => ({ source: evidence.surface, where: `${evidence.file}${evidence.line > 0 ? `:${evidence.line}` : ""}${evidence.where ? ` ${evidence.where}` : ""}` })),
        resolution: kind === "param-mismatch" ? "The draft takes the union of the parameter names." : "Both sides are in the draft; neither was observed on the wire, so a reviewer or one live request decides.",
      });
    }
  }

  // 6. Auth: the scheme most requests used is the default; operations that answered 2xx without auth are public.
  const schemeCounts = new Map<string, { auth: ObservedAuth; count: number }>();
  for (const op of ops.values()) for (const [key, entry] of op.auth) {
    const current = schemeCounts.get(key) ?? { auth: entry.auth, count: 0 };
    current.count += entry.count;
    schemeCounts.set(key, current);
  }
  const schemes = [...schemeCounts.values()].sort((a, b) => b.count - a.count);
  const primary = schemes[0];
  const securitySchemes: Record<string, unknown> = {};
  for (const entry of schemes) {
    const scheme = entry.auth.kind === "http" ? { type: "http", scheme: entry.auth.scheme } : { type: "apiKey", in: entry.auth.in, name: entry.auth.name };
    securitySchemes[schemeName(entry.auth)] = { ...scheme, "x-lockstep-source": { sources: [...new Set([...ops.values()].flatMap((op) => (op.auth.has(authKey(entry.auth)) ? op.requests.map((exchange) => exchange.source) : [])))], samples: entry.count, confidence: confidenceFor(entry.count), note: "read from request headers or declared auth; the credential value was never stored" } satisfies Provenance };
  }
  if (exchanges.length && !primary) {
    review.push({ kind: "auth", severity: "medium", title: "No credential was seen in any recorded request", detail: "Either the API is public, or the recording stripped auth before it reached Lockstep. The draft declares no security scheme, so generated SDKs will not send one.", operations: [], evidence: [], resolution: "No security scheme in the draft. Add one under components.securitySchemes if the API needs it." });
  } else if (!exchanges.length) {
    review.push({ kind: "auth", severity: "medium", title: "Auth is unknown: no traffic was recorded", detail: "SDK source and docs say which routes exist, not how requests authenticate. The draft declares no security scheme.", operations: [], evidence: [], resolution: "Record one authenticated request (lockstep record) or add the scheme by hand." });
  }
  if (schemes.length > 1) {
    review.push({ kind: "auth", severity: "low", title: `Requests used ${schemes.length} auth schemes`, detail: schemes.map((entry) => `${schemeName(entry.auth)} on ${entry.count} request(s)`).join(", "), operations: [], evidence: [], resolution: `${schemeName(primary!.auth)} is the default; operations that only used another scheme declare it themselves.` });
  }

  // 7. Names: SDK method names first, then Postman titles, then a verb + resource guess. Unique.
  const usedNames = new Set<string>();
  const sortedOps = [...ops.values()].sort((a, b) => a.path.localeCompare(b.path) || VERB_ORDER.indexOf(a.verb) - VERB_ORDER.indexOf(b.verb));
  const opIds = new Map<OpDraft, string>();
  for (const op of sortedOps) {
    const votes = new Map<string, { count: number; rank: number; first: number }>();
    op.names.forEach((entry, index) => {
      const vote = votes.get(entry.name) ?? { count: 0, rank: entry.rank, first: index };
      vote.count += 1;
      vote.rank = Math.max(vote.rank, entry.rank);
      votes.set(entry.name, vote);
    });
    const ranked = [...votes.entries()].sort((a, b) => b[1].rank - a[1].rank || b[1].count - a[1].count || a[1].first - b[1].first).map(([name]) => name);
    let id = ranked.find((name) => !usedNames.has(name)) ?? heuristicName(op.verb, op.path);
    for (let suffix = 2; usedNames.has(id); suffix += 1) id = `${id.replace(/\d+$/, "")}${suffix}`;
    usedNames.add(id);
    opIds.set(op, id);
  }

  // 8. Entities: objects with the same property names in different responses are one component.
  interface Candidate { shape: Shape; noun: string; role: "entity" | "wrapper" | "error"; op: OpDraft }
  const candidates: Candidate[] = [];
  const nounOf = (path: string): string => {
    const statics = path.split("/").filter((segment) => segment && !segment.startsWith("{") && !VERSION_SEGMENT.test(segment));
    return pascal(singular(statics.at(-1) ?? "Item"));
  };
  for (const op of sortedOps) {
    for (const [status, response] of op.responses) {
      const shape = response.shape;
      if (!shape) continue;
      const noun = status >= 400 ? "Error" : nounOf(op.path);
      if (shape.object && signature(shape)) {
        const arrays = [...shape.object.props.entries()].filter(([, child]) => child.array?.items && signature(child.array.items));
        if (status < 400 && arrays.length === 1) {
          candidates.push({ shape: arrays[0]![1].array!.items!, noun, role: "entity", op });
          candidates.push({ shape, noun, role: "wrapper", op });
        } else {
          candidates.push({ shape, noun, role: status >= 400 ? "error" : "entity", op });
        }
      } else if (shape.array?.items && signature(shape.array.items)) {
        candidates.push({ shape: shape.array.items, noun, role: "entity", op });
      }
    }
  }
  const groups = new Map<string, { shapes: Shape[]; nouns: Map<string, number>; role: Candidate["role"] }>();
  for (const candidate of candidates) {
    const key = signature(candidate.shape)!;
    const group = groups.get(key) ?? { shapes: [] as Shape[], nouns: new Map<string, number>(), role: candidate.role };
    group.shapes.push(candidate.shape);
    group.nouns.set(candidate.noun, (group.nouns.get(candidate.noun) ?? 0) + 1);
    if (candidate.role === "entity") group.role = "entity";
    groups.set(key, group);
  }
  const refs = new Map<string, string>();
  const componentShapes = new Map<string, Shape>();
  const usedComponents = new Set<string>();
  const ordered = [...groups.entries()].sort((a, b) => (a[1].role === "wrapper" ? 1 : 0) - (b[1].role === "wrapper" ? 1 : 0));
  for (const [key, group] of ordered) {
    const noun = [...group.nouns.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    let name = noun;
    if (group.role === "wrapper") {
      const keys = key.split(",");
      name = `${noun}${keys.some((prop) => /cursor|next|has_?more|page|offset|total/i.test(prop)) ? "Page" : "List"}`;
    }
    for (let suffix = 2; usedComponents.has(name); suffix += 1) name = `${name.replace(/\d+$/, "")}${suffix}`;
    usedComponents.add(name);
    refs.set(key, name);
    let merged: Shape | undefined;
    for (const shape of group.shapes) merged = mergeShapes(merged, shape);
    componentShapes.set(name, merged ?? emptyShape());
  }

  const conflicts = new Map<string, { pointer: string; kinds: Kind[]; ops: Set<string> }>();
  const enums = new Map<string, { pointer: string; values: Record<string, number>; ops: Set<string> }>();
  const contextFor = (role: "request" | "response", owner: string) => ({
    role,
    refs,
    onConflict: (pointer: string, kinds: Kind[]) => {
      const key = `${owner}${pointer.slice(1)}`;
      const entry = conflicts.get(key) ?? { pointer: key, kinds, ops: new Set<string>() };
      conflicts.set(key, entry);
    },
    onEnum: (pointer: string, values: Record<string, number>) => {
      const key = `${owner}${pointer.slice(1)}`;
      enums.set(key, { pointer: key, values, ops: new Set() });
    },
  });
  const components: Record<string, unknown> = {};
  for (const [name, shape] of componentShapes) {
    const schema = schemaFor(shape, contextFor("response", name), "$", true);
    components[name] = { ...schema, "x-lockstep-source": (schema["x-lockstep-source"] as Provenance | undefined) ?? provenanceOf(shape) };
  }

  // 9. The document.
  const paths: Record<string, Record<string, unknown>> = {};
  const opConfidence: Record<Confidence, number> = { high: 0, medium: 0, low: 0 };
  let observedCount = 0;
  let staticOnly = 0;
  const notObserved: OpDraft[] = [];
  const untyped: Array<{ op: OpDraft; status: number; media: string[] }> = [];
  for (const op of sortedOps) {
    const id = opIds.get(op)!;
    const staticSources = [...new Set(op.statics.map((route) => route.source))];
    const trafficSources = [...new Set(op.requests.map((exchange) => exchange.source))];
    const allSources = [...new Set([...staticSources, ...trafficSources])];
    const okResponses = [...op.responses.entries()].filter(([status]) => success(status));
    const okCount = okResponses.reduce((sum, [, response]) => sum + response.count, 0);
    let confidence: Confidence;
    if (okCount > 0 && (okCount >= 2 || allSources.length >= 2)) confidence = "high";
    else if (okCount > 0 || staticSources.length >= 2 || (op.requests.length > 0 && staticSources.length >= 1)) confidence = "medium";
    else confidence = "low";
    opConfidence[confidence] += 1;
    if (op.responses.size) observedCount += 1;
    if (!op.requests.length) staticOnly += 1;
    if (!okCount) notObserved.push(op);
    const evidence = cap([...op.statics.map((route) => route.where), ...op.requests.map((exchange) => exchange.where)]);
    const basis = okCount
      ? `${okCount} successful response(s) observed${staticSources.length ? `, called by ${listLabels(staticSources.map(labelOf))}` : ""}`
      : op.requests.length
        ? `requests seen, no successful response observed`
        : `named by ${listLabels(staticSources.map(labelOf))} only; never observed`;
    const provenance: Provenance = { sources: allSources, samples: op.requests.length + op.statics.length, confidence, note: basis, evidence };

    // Parameters.
    const parameters: Record<string, unknown>[] = [];
    for (const name of [...op.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!)) {
      const shape = op.pathValues.get(name);
      parameters.push({
        name,
        in: "path",
        required: true,
        schema: { type: "string" },
        "x-lockstep-source": foldedHoles.get(op.path)?.hole === name
          ? { sources: allSources, samples: shape?.count ?? 0, confidence: "low", note: `folded from literal paths: ${cap(foldedHoles.get(op.path)!.values, 8).join(", ")}` } satisfies Provenance
          : { sources: allSources, samples: (shape?.count ?? 0) + op.statics.length, confidence: shape || op.statics.length ? confidenceFor((shape?.count ?? 0) + op.statics.length) : "low", ...(shape ? {} : { note: "hole named by a source; no value was observed" }) } satisfies Provenance,
      });
    }
    const queryNames = new Map<string, { draft?: QueryDraft; staticSources: Set<string> }>();
    for (const [name, draft] of op.query) queryNames.set(name, { draft, staticSources: new Set() });
    for (const route of op.statics) {
      for (const name of route.query) {
        if (AUTH_QUERY.test(name)) continue;
        const entry = queryNames.get(name) ?? { staticSources: new Set<string>() };
        entry.staticSources.add(route.source);
        queryNames.set(name, entry);
      }
    }
    for (const [name, entry] of [...queryNames.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const draft = entry.draft;
      const requests = op.requests.filter((exchange) => exchange.status === undefined || exchange.status < 400).length;
      // Required only on proof: every accepted request sent it and the API refused one that did not.
      const refusedWithout = op.rejected.some((exchange) => !new URL(exchange.url).searchParams.has(name));
      const required = draft !== undefined && draft.seen === requests && refusedWithout;
      let schema: Record<string, unknown> = { type: "string" };
      if (draft?.shape) {
        const inner = schemaFor(draft.shape, contextFor("request", `${id}.query`), `$.${name}`);
        delete inner["x-lockstep-source"];
        schema = draft.repeated ? { type: "array", items: inner } : inner;
      } else if (draft?.repeated) {
        schema = { type: "array", items: { type: "string" } };
      }
      const sources = [...new Set([...(draft ? [...draft.sources] : []), ...entry.staticSources])];
      const samples = (draft?.seen ?? 0) + entry.staticSources.size;
      parameters.push({
        name,
        in: "query",
        required,
        schema,
        ...(draft?.repeated ? { style: "form", explode: true } : {}),
        "x-lockstep-source": {
          sources,
          samples,
          confidence: draft ? confidenceFor(draft.seen) : "low",
          note: draft ? `sent in ${draft.seen} of ${requests} request(s)` : "name only, from source code or docs; type unknown",
        } satisfies Provenance,
      });
    }

    // Request body.
    let requestBody: Record<string, unknown> | undefined;
    const staticBody = [...new Set(op.statics.flatMap((route) => route.body))];
    const staticEncoding = op.statics.map((route) => route.encoding).find(Boolean);
    if (op.bodyCount > 0 || staticBody.length > 0) {
      const media = [...op.bodyMedia.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (staticEncoding === "form" ? "application/x-www-form-urlencoded" : staticEncoding === "multipart" ? "multipart/form-data" : "application/json");
      if (staticEncoding && op.bodyCount > 0) {
        const observedEncoding = isFormMedia(media) ? "form" : media === "multipart/form-data" ? "multipart" : isJsonMedia(media) ? "json" : media;
        if (observedEncoding !== staticEncoding) {
          review.push({ kind: "encoding-mismatch", severity: "medium", title: `${op.verb} ${op.path}: source code sends ${staticEncoding}, traffic sent ${observedEncoding}`, detail: "The SDK builds a different body encoding than the requests that were recorded. One of the two clients is likely wrong for this API.", operations: [op.shape], evidence: op.statics.filter((route) => route.encoding).map((route) => ({ source: route.source, where: route.where })), resolution: `The draft uses the observed ${media}.` });
        }
      }
      let shape = op.body ?? emptyShape();
      const formLike = isFormMedia(media) || media === "multipart/form-data";
      if (!op.body) for (const route of op.statics) if (route.body.length || route.encoding) shape.sources.add(route.source);
      // Names a source sends that traffic never showed become optional fields of unknown type.
      // A form field is a string on the wire whatever it means, so it is typed as one.
      for (const name of staticBody) {
        if (shape.object?.props.has(name)) continue;
        if (!shape.object) {
          shape = { ...shape, kinds: new Map([...shape.kinds, ["object", Math.max(1, shape.kinds.get("object") ?? 0)]]), object: { count: Math.max(1, op.bodyCount), props: new Map(), presence: new Map() } };
        }
        const unknown = formLike ? observe(undefined, "", "") : emptyShape();
        if (formLike) {
          unknown.count = 0;
          unknown.sources.clear();
          unknown.strings!.values.clear();
          unknown.strings!.total = 0;
        }
        for (const source of op.statics.filter((route) => route.body.includes(name)).map((route) => route.source)) unknown.sources.add(source);
        shape.object!.props.set(name, unknown);
      }
      const schemaName = `${pascal(id)}Request`;
      const schema = schemaFor(shape, contextFor("request", schemaName), "$", true);
      borrowEnums(schema, shape, components[nounOf(op.path)], nounOf(op.path));
      if (op.bodyFiles.size && schema.properties && typeof schema.properties === "object") {
        for (const name of op.bodyFiles.keys()) {
          const properties = schema.properties as Record<string, Record<string, unknown>>;
          properties[name] = { type: "string", format: "binary", "x-lockstep-source": properties[name]?.["x-lockstep-source"] ?? provenanceOf(emptyShape()) };
        }
      }
      if (schema.type === "object" || schema.properties) {
        let unique = schemaName;
        for (let suffix = 2; usedComponents.has(unique); suffix += 1) unique = `${schemaName}${suffix}`;
        usedComponents.add(unique);
        components[unique] = { ...schema, "x-lockstep-source": (schema["x-lockstep-source"] as Provenance | undefined) ?? { sources: [...new Set([...op.bodySources, ...op.statics.filter((route) => route.body.length).map((route) => route.source)])], samples: op.bodyCount, confidence: confidenceFor(op.bodyCount), ...(op.bodyCount ? {} : { note: "field names from source code or docs only; types unknown" }) } };
        requestBody = { required: op.bodyCount > 0 && op.bodyCount === op.requests.filter((exchange) => exchange.status === undefined || exchange.status < 400).length, content: { [media]: { schema: { $ref: `#/components/schemas/${unique}` } } } };
      } else {
        requestBody = { required: op.bodyCount > 0, content: { [media]: { schema } } };
      }
      requestBody["x-lockstep-source"] = { sources: [...new Set([...op.bodySources, ...op.statics.filter((route) => route.body.length || route.encoding).map((route) => route.source)])], samples: op.bodyCount, confidence: confidenceFor(op.bodyCount) } satisfies Provenance;
    }

    // Responses.
    const responses: Record<string, unknown> = {};
    for (const [status, response] of [...op.responses.entries()].sort((a, b) => a[0] - b[0])) {
      const entry: Record<string, unknown> = { description: `Observed ${status}` };
      if (response.shape) {
        const schema = schemaFor(response.shape, contextFor("response", `${id}.${status}`), "$");
        entry.content = { "application/json": { schema } };
      } else if (response.untyped && response.media.size) {
        untyped.push({ op, status, media: [...response.media] });
      }
      entry["x-lockstep-source"] = { sources: [...response.sources], samples: response.count, confidence: confidenceFor(response.count), evidence: response.where } satisfies Provenance;
      responses[String(status)] = entry;
    }
    if (!okResponses.length) {
      responses["200"] = { description: "Not observed. The response shape is unknown.", "x-lockstep-source": { sources: staticSources, samples: 0, confidence: "low", note: "no successful response was recorded for this operation" } satisfies Provenance };
    }

    // Security.
    let security: unknown[] | undefined;
    if (primary) {
      if (op.publicOk > 0 && op.auth.size === 0) security = [];
      else if (op.auth.size && !op.auth.has(authKey(primary.auth))) security = [...op.auth.values()].map((entry) => ({ [schemeName(entry.auth)]: [] }));
    }

    const tag = op.path.split("/").filter((segment) => segment && !segment.startsWith("{") && !VERSION_SEGMENT.test(segment))[0];
    const operation: Record<string, unknown> = {
      operationId: id,
      ...(op.summaries[0] ? { summary: op.summaries[0] } : {}),
      ...(op.descriptions[0] ? { description: op.descriptions[0] } : {}),
      ...(tag ? { tags: [tag] } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(requestBody ? { requestBody } : {}),
      responses,
      ...(security ? { security } : {}),
      "x-lockstep-source": provenance,
    };
    paths[op.path] ??= {};
    paths[op.path]![op.verb.toLowerCase()] = operation;
  }

  // 10. Review items about guesses.
  for (const entry of conflicts.values()) {
    review.push({ kind: "type-conflict", severity: "medium", title: `${entry.pointer} was seen as ${entry.kinds.join(" and ")}`, detail: "The same field carried values of different JSON types across samples. The draft declares anyOf the observed types.", operations: [], evidence: [], resolution: "anyOf in the draft. Narrow it if one type is a bug." });
  }
  for (const entry of enums.values()) {
    review.push({ kind: "enum-closed", severity: "low", title: `${entry.pointer} closed to ${Object.keys(entry.values).length} observed values`, detail: `Values seen: ${Object.entries(entry.values).map(([value, count]) => `${value} (${count})`).join(", ")}. A value the recording never saw will read as drift.`, operations: [], evidence: [], resolution: "enum in the draft, marked with observedValues in x-lockstep-source." });
  }
  // Postman saved examples are observations too: the wording counts what was actually seen.
  const recorded = exchanges.some((exchange) => exchange.status !== undefined);
  if (notObserved.length && recorded) {
    review.push({
      kind: "not-observed",
      severity: "low",
      title: `${notObserved.length} of ${sortedOps.length} operation(s) have no recorded 2xx response`,
      detail: notObserved.map((op) => `${op.verb} ${op.path}`).join(", "),
      operations: notObserved.map((op) => op.shape),
      evidence: [],
      resolution: "Kept with low confidence and an unknown response shape. Record a test that calls them, or save an example response, to type their responses.",
    });
  } else if (notObserved.length) {
    review.push({ kind: "not-observed", severity: "low", title: `No response was recorded or saved, so ${notObserved.length === sortedOps.length ? "all " : ""}${notObserved.length} response shape(s) are unknown`, detail: "Routes, parameter names and body field names come from source code, docs and saved requests. Types need recorded responses.", operations: notObserved.map((op) => op.shape), evidence: [], resolution: "Run lockstep record around the SDK's or the customer's own tests, then recover again with --har." });
  }
  for (const entry of untyped) {
    review.push({ kind: "untyped-response", severity: "low", title: `${entry.op.verb} ${entry.op.path} ${entry.status}: response body is ${entry.media.join(", ")}`, detail: "The body was not JSON or was not stored in the recording, so it has no schema.", operations: [entry.op.shape], evidence: [], resolution: "Response declared without content." });
  }

  // A property named after a redacted value means a credential was used as a JSON key, or a
  // body was misread. Shipping it would give every SDK a field called [REDACTED]; say so loudly.
  const redactedNames: string[] = [];
  const findRedacted = (node: unknown, at: string): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => findRedacted(item, `${at}[${index}]`));
      return;
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (key === "x-lockstep-source") continue;
      if (key.includes(REDACTED)) redactedNames.push(`${at}.${key}`);
      findRedacted(child, `${at}.${key}`);
    }
  };
  findRedacted(components, "components.schemas");
  findRedacted(paths, "paths");
  if (redactedNames.length) {
    review.push({
      kind: "redacted",
      severity: "high",
      title: `${redactedNames.length} name(s) in the draft are [REDACTED]`,
      detail: `${cap(redactedNames, 5).join(", ")}${redactedNames.length > 5 ? ", ..." : ""}. A redacted value became a property or path name: a credential was used as a JSON key, or a body was read with the wrong parser.`,
      operations: [],
      evidence: [],
      resolution: "Kept so the shape stays visible. Rename the field by hand or record again before generating SDKs from this draft.",
    });
  }

  // 11. Server.
  let server = forced ? `${forced.origin}${forced.pathname.replace(/\/$/, "")}` : mainOrigin;
  if (!server) {
    const hosts = input.docs.flatMap((entry) => entry.docs.hosts);
    if (hosts[0]) server = `https://${hosts[0]}`;
  }
  if (!server) {
    server = "https://api.example.invalid";
    review.push({ kind: "base-url", severity: "medium", title: "The base URL was not observed", detail: "No traffic, docs host or --base-url named the API host.", operations: [], evidence: [], resolution: `servers[0] is ${server}. Pass --base-url or edit the draft.` });
  }

  const title = input.title ?? "Recovered API";
  const severityRank = { high: 0, medium: 1, low: 2 };
  const ordered_review = review
    .map((item, index) => ({ item, index }))
    .sort((a, b) => severityRank[a.item.severity] - severityRank[b.item.severity] || a.index - b.index)
    .map(({ item }, index) => ({ id: `R${index + 1}`, ...item }));
  for (const item of ordered_review) {
    if (item.kind !== "enum-closed") continue;
    // Point the reviewer at the field: the observed values live on the property's provenance too.
    const [owner, ...rest] = item.title.split(" ")[0]!.split(".");
    const schema = components[owner!] as Record<string, unknown> | undefined;
    const property = rest.length === 1 && schema && typeof schema.properties === "object" ? (schema.properties as Record<string, Record<string, unknown>>)[rest[0]!] : undefined;
    const provenance = property?.["x-lockstep-source"] as Provenance | undefined;
    const values = enums.get(item.title.split(" ")[0]!)?.values;
    if (provenance && values) provenance.observedValues = values;
  }

  const summary = {
    operations: sortedOps.length,
    observed: observedCount,
    staticOnly,
    excluded: excluded.length,
    schemas: Object.keys(components).length,
    confidence: opConfidence,
    review: { high: ordered_review.filter((item) => item.severity === "high").length, medium: ordered_review.filter((item) => item.severity === "medium").length, low: ordered_review.filter((item) => item.severity === "low").length },
  };
  const document: Record<string, unknown> = {
    openapi: "3.1.0",
    info: {
      title,
      version: "0.0.0-draft",
      description: `Draft recovered by lockstep recover from ${input.sources.map((source) => `${source.label} (${source.kind})`).join(", ") || "no sources"}. Every element carries x-lockstep-source: which evidence supports it, how many samples, and how sure the guess is. Review ${ordered_review.length} item(s) in review.md before treating this as the API contract.`,
      "x-lockstep-recovered": {
        schema: "lockstep.recover/v1",
        sources: input.sources.map((source) => ({ id: source.id, kind: source.kind, label: source.label, location: source.location, items: source.items })),
        summary,
      },
    },
    servers: [{ url: server }],
    ...(primary ? { security: [{ [schemeName(primary.auth)]: [] }] } : {}),
    paths,
    components: {
      schemas: components,
      ...(Object.keys(securitySchemes).length ? { securitySchemes } : {}),
    },
  };
  if (excluded.length) notes.push(`${excluded.length} route(s) were left out because traffic contradicts them; see the path-mismatch review items.`);
  return { schema: "lockstep.recover/v1", title, sources: input.sources, document, review: ordered_review, summary, notes };
}

/**
 * A request body usually writes fields of the entity its path names. When a body
 * string field saw only values that the entity's closed enum allows, it takes that
 * enum: one "paid" in a create call is not enough to close a type, the entity's
 * seventeen observed statuses are.
 */
function borrowEnums(body: Record<string, unknown>, shape: Shape, entity: unknown, entityName: string): void {
  const properties = body.properties as Record<string, Record<string, unknown>> | undefined;
  const target = (entity as { properties?: Record<string, Record<string, unknown>> } | undefined)?.properties;
  if (!properties || !target || !shape.object) return;
  for (const [name, property] of Object.entries(properties)) {
    const allowed = target[name]?.enum;
    const observed = shape.object.props.get(name)?.strings;
    if (!Array.isArray(allowed) || property.enum || !observed || observed.redacted || observed.overflow || observed.values.size === 0) continue;
    if (![...observed.values.keys()].every((value) => allowed.includes(value))) continue;
    const type = Array.isArray(property.type) ? property.type.find((entry) => entry !== "null") : property.type;
    if (type !== "string") continue;
    property.enum = [...allowed];
    const provenance = property["x-lockstep-source"] as Provenance | undefined;
    if (provenance) provenance.note = `${provenance.note ? `${provenance.note}; ` : ""}enum taken from ${entityName}.${name}, which allows every value sent here`;
  }
}

/** A form or query value as the JSON value it most likely carries. */
function wireJson(raw: string, name: string): unknown {
  const shape = observeWireValue(undefined, raw, "", name);
  if (shape.kinds.has("integer") || shape.kinds.has("number")) return Number(raw);
  if (shape.kinds.has("boolean")) return raw === "true";
  return raw;
}

/** Re-exported for tests that build paths by hand. */
export { splitPath };
