/**
 * The deprecation probe: GET requests, without credentials or cookies, to routes the company itself writes down
 * (a spec in its org, an SDK's answer key, its docs), to see whether the live API answers that a route is
 * deprecated. It runs only with --probe, inside a request budget (25 requests, one a second, 10 s each, 64 KiB
 * of body), and stops at the first 429 or block page (design-pr2.md 4.7, 5.8, decision 6).
 *
 * Every request goes through ctx.http with policy read-only (only GET and HEAD can leave), same-origin redirects,
 * and the base URL's host as the only allowed host. Only a "deprecated" observation becomes a fact; the others
 * stay in the JSON.
 */
import { join } from "node:path";
import { asVerb, cleanPath, pathParams, routeShape } from "../match/route.js";
import { extractDocs, type DocumentedEndpoint } from "../routes/docs.js";
import { extractRoutes } from "../routes/extract.js";
import type { FetchLike } from "../routes/registry.js";
import { NetRefused, type PolicyFetch, type RuntimeContext } from "../runtime/index.js";
import { isHttpsLink } from "./facts.js";
import { cloneUrl, repoLink } from "./repo-view.js";
import { recordOf, type OrgInventory, type OrgSurface, type ProbeBudget, type ProbeObservation, type ProbeResult, type ProbeRoute, type RunMeter } from "./types.js";

export type { ProbeBudget, ProbeObservation, ProbeResult, ProbeRoute } from "./types.js";

export const DEFAULT_PROBE_BUDGET: ProbeBudget = { maxRequests: 25, minIntervalMs: 1000, timeoutMs: 10_000, maxBodyBytes: 64 * 1024 };

export interface ProbeOptions {
  /** A contact address the founder supplies (design decision 6), added to the user agent. */
  contact?: string;
  /** Where the base URL came from, for the report. */
  baseUrlFrom?: string;
  /** Test seam for the wait between requests. Defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
}

/** Words in a 400, 404 or 410 body that say a route is deprecated (design-pr2.md 5.8). */
const DEPRECATED_RE = /deprecat|sunset|no longer (supported|available)|has been (removed|retired)|discontinued/i;
/** The part of a message that names what to use instead. */
const REPLACEMENT_RE = /\b(?:replaced by|refer to|migrate to|use|instead,?)\s+(.{1,160}?)(?:[.;!?](?:\s|$)|$)/i;
const BLOCK_PAGE_RE = /captcha|attention required|access denied|cf-chl|cloudflare|request blocked|are you a robot|bot detection|incapsula|perimeterx/i;
const LINK_RELS = /rel\s*=\s*"?([^";]*)"?/i;
const CONTACT_RE = /^[A-Za-z0-9._%+@:/=?&#-]{3,120}$/;
const EXCERPT_BYTES = 2048;

/** A contact value that can sit in a header: printable, no spaces, at most 120 characters. */
export function isProbeContact(value: string): boolean {
  return CONTACT_RE.test(value);
}

/** The probe's user agent: "lockstep/<version> (facts probe; GET only)", plus "; contact <value>" when one is given. */
export function probeUserAgent(version: string, contact?: string): string {
  return `lockstep/${version} (facts probe; GET only${contact ? `; contact ${contact}` : ""})`;
}

function definedBudget(budget: Partial<ProbeBudget>): ProbeBudget {
  const out: ProbeBudget = { ...DEFAULT_PROBE_BUDGET };
  for (const key of Object.keys(out) as Array<keyof ProbeBudget>) {
    const value = budget[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) out[key] = value;
  }
  return out;
}

/** base + path, without doubling a base path the route already starts with. One-hole routes get "1". */
function probeUrl(base: URL, path: string): string {
  const prefix = base.pathname.replace(/\/+$/, "");
  const filled = path.replace(/\{[^}]*\}/g, "1");
  const joined = prefix && (filled === prefix || filled.startsWith(`${prefix}/`)) ? filled : `${prefix}${filled}`;
  return `${base.origin}${joined}`;
}

/** Every string inside a JSON value, a few levels deep, joined: "message" and "error" fields of an error body. */
function jsonStrings(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return [value];
  if (depth > 3 || value === null || typeof value !== "object") return [];
  const items = Array.isArray(value) ? value : Object.values(recordOf(value));
  return items.flatMap((item) => jsonStrings(item, depth + 1));
}

/** The readable text of a body excerpt: the JSON string that says "deprecated" (a "message" field), or HTML without tags, or the text itself. */
function bodyMessage(excerpt: string): string {
  try {
    const strings = jsonStrings(JSON.parse(excerpt)).filter((text) => text.trim());
    const saying = strings.find((text) => DEPRECATED_RE.test(text));
    if (saying) return saying;
    if (strings.length) return strings.join(" ");
  } catch {
    // not JSON
  }
  return excerpt.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
}

function clipLine(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

/** What a deprecation message says to use instead: "Please refer to the Label feature endpoints" gives "Label feature endpoints". */
export function replacementIn(text: string): string | undefined {
  const match = REPLACEMENT_RE.exec(text);
  if (!match) return undefined;
  const value = match[1]!
    .trim()
    .replace(/^(?:the|a|an)\s+/i, "")
    .replace(/\s+instead$/i, "")
    .replace(/[\s,:]+$/, "");
  return value ? clipLine(value, 160) : undefined;
}

type Classified = Pick<ProbeObservation, "outcome" | "signal" | "text" | "replacement"> & { blocked?: boolean };

/** design-pr2.md 5.8, in order: headers first, then a 400, 404 or 410 body, then the status. */
export function classifyProbeAnswer(status: number, headers: Record<string, string>, excerpt: string): Classified {
  const deprecation = headers["deprecation"];
  const link = headers["link"] ?? "";
  const successor = /<([^>]+)>\s*;[^,]*rel\s*=\s*"?[^",]*successor-version/i.exec(link)?.[1];
  if (deprecation !== undefined && deprecation.trim().toLowerCase() !== "false") {
    return { outcome: "deprecated", signal: "deprecation-header", text: `Deprecation: ${clipLine(deprecation, 120)}`, ...(successor ? { replacement: successor } : {}) };
  }
  if (headers["sunset"] !== undefined) return { outcome: "deprecated", signal: "sunset-header", text: `Sunset: ${clipLine(headers["sunset"], 120)}`, ...(successor ? { replacement: successor } : {}) };
  const rels = link
    .split(",")
    .map((part) => LINK_RELS.exec(part)?.[1]?.toLowerCase() ?? "")
    .flatMap((rel) => rel.split(/\s+/));
  if (rels.some((rel) => rel === "deprecation" || rel === "sunset" || rel === "successor-version")) {
    return { outcome: "deprecated", signal: "link-rel", text: `Link: ${clipLine(link, 200)}`, ...(successor ? { replacement: successor } : {}) };
  }
  const head = excerpt.slice(0, 4096);
  if ((status === 400 || status === 404 || status === 410) && DEPRECATED_RE.test(head)) {
    const message = clipLine(bodyMessage(head), 4096);
    const at = message.search(DEPRECATED_RE);
    const start = Math.max(0, message.lastIndexOf(".", at) + 1);
    const text = clipLine(message.slice(start), 240);
    const replacement = replacementIn(text) ?? replacementIn(message);
    return { outcome: "deprecated", signal: "body-text", text, ...(replacement ? { replacement } : {}) };
  }
  const html = /text\/html/i.test(headers["content-type"] ?? "");
  if (status === 429 || ((status === 403 || status === 503) && html && BLOCK_PAGE_RE.test(head))) return { outcome: "other", text: status === 429 ? "429 Too Many Requests" : "a block page", blocked: true };
  if (status === 401 || status === 403) return { outcome: "auth-required" };
  if (status === 404) return { outcome: "not-found" };
  if (status >= 200 && status < 300) return { outcome: "public" };
  return { outcome: "other" };
}

function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Response headers worth keeping: everything except cookies the server tried to set. */
function keptHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of Object.keys(headers).sort()) if (name !== "set-cookie") out[name] = headers[name]!;
  return out;
}

/** GET only, no credential, no cookie, redirects "same-origin", policy mode "read-only" with allowHosts = [host of baseUrl]. */
export async function probeRoutes(routes: readonly ProbeRoute[], baseUrl: string, ctx: RuntimeContext, budget: Partial<ProbeBudget> = {}, options: ProbeOptions = {}): Promise<ProbeResult> {
  const limits = definedBudget(budget);
  const base = new URL(baseUrl);
  const sleep = options.sleep ?? realSleep;
  const requestHeaders = { accept: "application/json", "user-agent": probeUserAgent(ctx.version, options.contact) };
  const observations: ProbeObservation[] = [];
  let sent = 0;
  let stoppedBy: ProbeResult["stoppedBy"];
  let lastStart: number | undefined;
  for (const route of routes) {
    if (sent >= limits.maxRequests) {
      stoppedBy = "budget";
      break;
    }
    if (lastStart !== undefined) {
      const wait = lastStart + limits.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
    }
    lastStart = Date.now();
    const url = probeUrl(base, route.path);
    sent += 1;
    const common = { operationKey: route.operationKey, url, calledBy: route.calledBy, ...(route.listedAt ? { listedAt: route.listedAt } : {}) };
    try {
      const answer = await ctx.http(url, {
        method: "GET",
        headers: requestHeaders,
        policy: { mode: "read-only", redirects: "same-origin", allowHosts: [base.host], timeoutMs: limits.timeoutMs, maxBodyBytes: limits.maxBodyBytes },
      });
      const excerpt = Buffer.from(answer.body.subarray(0, 4096)).toString("utf8");
      const classified = classifyProbeAnswer(answer.status, answer.headers, excerpt);
      const { blocked, ...outcome } = classified;
      observations.push({
        ...common,
        status: answer.status,
        ...outcome,
        exchange: { requestHeaders: { ...requestHeaders }, responseHeaders: keptHeaders(answer.headers), bodyExcerpt: ctx.creds.redact(excerpt.slice(0, EXCERPT_BYTES)) },
      });
      if (blocked) {
        stoppedBy = "blocked";
        break;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      observations.push({ ...common, status: 0, outcome: "error", text: clipLine(message, 240), exchange: { requestHeaders: { ...requestHeaders }, responseHeaders: {}, bodyExcerpt: "" } });
      // A body over the cap is one route's problem; anything else (refused, timed out, no connection) stops the probe.
      if (error instanceof NetRefused && error.code === "too-large") continue;
      stoppedBy = "network";
      break;
    }
  }
  return { baseUrl: `${base.origin}${base.pathname.replace(/\/+$/, "")}`, baseUrlFrom: options.baseUrlFrom ?? "argument", sent, skipped: routes.length - sent, observations, ...(stoppedBy ? { stoppedBy } : {}) };
}

/** Collects GET routes in first-seen order; a route seen again gains its surface in calledBy. */
class RouteSet {
  private readonly rows = new Map<string, ProbeRoute>();
  add(verb: string, path: string, source: ProbeRoute["source"], surface?: string, listedAt?: string): void {
    if (asVerb(verb) !== "GET") return;
    const clean = cleanPath(path);
    if (!clean || pathParams(clean.path).length > 1) return;
    const shape = routeShape("GET", clean.path);
    const known = this.rows.get(shape);
    if (known) {
      if (surface && !known.calledBy.includes(surface)) known.calledBy.push(surface);
      // The first place that lists the route wins, except that a link a reader can open (https) beats one that is not.
      if (listedAt && (!known.listedAt || (!isHttpsLink(known.listedAt) && isHttpsLink(listedAt)))) known.listedAt = listedAt;
      return;
    }
    this.rows.set(shape, { operationKey: `GET ${clean.path}`, path: clean.path, calledBy: surface ? [surface] : [], source, ...(listedAt ? { listedAt } : {}) });
  }
  /** Routes with no path hole first, then routes with one hole; each group in first-seen order. */
  ordered(): ProbeRoute[] {
    const rows = [...this.rows.values()];
    return [...rows.filter((row) => !pathParams(row.path).length), ...rows.filter((row) => pathParams(row.path).length === 1)];
  }
}

/** Routes worth a probe, in order: GET routes with no path hole, then GET routes with one hole (filled with "1"). */
export function probeCandidates(inventory: OrgInventory, extra: { docs?: ProbeRoute[]; sdkRead?: ProbeRoute[] } = {}): ProbeRoute[] {
  const set = new RouteSet();
  const surfaces = inventory.apis.flatMap((family) => family.surfaces);
  for (const family of inventory.apis) {
    for (const spec of family.specs) {
      const link = spec.repo && spec.path ? repoLink(spec.repo, spec.path) : spec.url;
      for (const path of spec.getPaths ?? []) set.add("GET", path, "spec", undefined, link);
    }
  }
  for (const surface of surfaces) {
    for (const manifest of surface.manifests) {
      for (const operation of manifest.operations ?? []) set.add(operation.verb, operation.path, "manifest", surface.id, operation.line ? `${manifest.link}#L${operation.line}` : manifest.link);
    }
  }
  for (const route of [...(extra.docs ?? []), ...(extra.sdkRead ?? [])]) {
    set.add("GET", route.path, route.source, undefined, route.listedAt);
    for (const surface of route.calledBy) set.add("GET", route.path, route.source, surface, route.listedAt);
  }
  return set.ordered();
}

/** --api-base-url, else a spec's servers[0], else an https://api.<domain> origin named in the READMEs of at least 2 surfaces. */
export function inferBaseUrl(inventory: OrgInventory, flag?: string): { url: string; from: string } | undefined {
  if (flag) return { url: flag, from: "--api-base-url" };
  for (const family of inventory.apis) {
    for (const spec of family.specs) {
      if (spec.baseUrl && /^https:\/\/[^{}\s]+$/.test(spec.baseUrl)) {
        const where = spec.repo && spec.path ? repoLink(spec.repo, spec.path) : (spec.url ?? "a spec");
        return { url: spec.baseUrl, from: `the first server of ${where}` };
      }
    }
  }
  const counts = new Map<string, Set<string>>();
  for (const surface of inventory.apis.flatMap((family) => family.surfaces)) {
    for (const origin of surface.readmeApiOrigins ?? []) counts.set(origin, new Set([...(counts.get(origin) ?? []), surface.id]));
  }
  const best = [...counts.entries()].filter(([, ids]) => ids.size >= 2).sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1))[0];
  return best ? { url: best[0], from: `named in the READMEs of ${best[1].size} surfaces (${[...best[1]].sort().join(", ")})` } : undefined;
}

/** A FetchLike over the runtime's PolicyFetch, for library code that takes one (extractDocs). GET only, public redirects. */
export function fetchLikeOver(http: PolicyFetch, maxBodyBytes = 8 * 1024 * 1024): FetchLike {
  return async (url, init) => {
    const answer = await http(url, { method: "GET", ...(init?.headers ? { headers: init.headers } : {}), ...(init?.signal ? { signal: init.signal } : {}), policy: { mode: "read-only", redirects: "public", maxBodyBytes } });
    const bytes = answer.body;
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.json(),
      text: async () => answer.text(),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      headers: { get: (name: string) => answer.headers[name.toLowerCase()] ?? null },
    };
  };
}

/**
 * Where a docs page lists a route: the page URL, with the element id above the route when the page has one (a
 * heading text is not a fragment a browser can follow, so it is left out). A file of a local folder is a path and a
 * line: the fact it backs stays in the JSON, held back, because it is not a link a reader can open.
 */
function docsLink(endpoint: DocumentedEndpoint): string {
  if (!/^https?:\/\//i.test(endpoint.file)) return `${endpoint.file}#L${endpoint.line}`;
  return `${endpoint.file.split("#")[0]}${endpoint.anchor?.startsWith("#") ? endpoint.anchor : ""}`;
}

/** GET routes a docs URL or folder documents (extractDocs, called as a library). A URL is read through ctx.http. */
export async function docsProbeRoutes(source: string, ctx: RuntimeContext): Promise<{ routes: ProbeRoute[]; notes: string[] }> {
  const docs = /^https?:\/\//i.test(source) ? await extractDocs(source, fetchLikeOver(ctx.http)) : await extractDocs(source);
  const routes = docs.endpoints.filter((endpoint) => endpoint.verb === "GET").map((endpoint): ProbeRoute => ({ operationKey: `GET ${endpoint.path}`, path: endpoint.path, calledBy: [], source: "docs", listedAt: docsLink(endpoint) }));
  return { routes, notes: docs.notes };
}

/**
 * For families with no spec and no answer key that lists operations: the GET routes read from SDK source
 * (extractRoutes, called as a library) on a clone made by the workspace. Needs --depth artifacts. At most
 * `maxRepos` surfaces are cloned; each clone is counted on `meter` (the run's limits), as a partial clone is.
 */
export async function sdkReadProbeRoutes(inventory: OrgInventory, ctx: RuntimeContext, options: { maxRepos?: number; meter?: Pick<RunMeter, "gitFetches" | "clones"> } = {}): Promise<ProbeRoute[]> {
  const picked: OrgSurface[] = [];
  for (const family of inventory.apis) {
    if (family.specs.length || family.surfaces.some((surface) => surface.manifests.some((manifest) => manifest.operations?.length))) continue;
    picked.push(...family.surfaces.filter((surface) => surface.kind === "sdk" && !surface.archived));
  }
  const routes: ProbeRoute[] = [];
  for (const surface of picked.slice(0, options.maxRepos ?? 3)) {
    if (options.meter) {
      options.meter.gitFetches += 1;
      options.meter.clones += 1;
    }
    const checkout = await ctx.workspace.clone(cloneUrl(ctx, surface.repo), surface.repo.sha);
    const extraction = await extractRoutes(surface.dir ? join(checkout.dir, surface.dir) : checkout.dir, { label: surface.id });
    for (const operation of extraction.operations) {
      if (operation.verb !== "GET") continue;
      const site = operation.sites[0];
      const file = site ? (surface.dir ? `${surface.dir}/${site.file}` : site.file) : undefined;
      routes.push({ operationKey: `GET ${operation.path}`, path: operation.path, calledBy: [surface.id], source: "sdk-read", ...(file ? { listedAt: repoLink(surface.repo, file, site!.line) } : {}) });
    }
  }
  return routes;
}
