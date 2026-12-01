// Which operation a group of docs examples shows (design PR 9 section 4.4). Every kind of evidence that holds
// is recorded, strongest first; the operation is the one the strongest evidence names. A response sample is
// bound through its own group first. "The one request on the page" is not a rule any more: it tied a
// "When retrieving Automations" response to POST /automations on Resend (exemplar-docs-gold 4.1).
import { createHash } from "node:crypto";
import { operationKey, parseOperationKey, type OperationKey } from "../match/key.js";
import { matchRoute, type RouteMatch, type RouteTable } from "../match/route.js";
import { matchTemplate } from "../match/template.js";
import type { SpecOperation } from "../read/spec-view.js";
import type { Confidence } from "../findings/types.js";
import { templateOf } from "./holes.js";
import type { BindingEvidence, DocBlock, EndpointRef, ExampleGroup, TabGroup } from "./types.js";

export interface BindContext {
  table?: RouteTable<SpecOperation>;
  basePaths: readonly string[];
  /** The one endpoint a page declares (frontmatter, or the operation its spec samples sit under). */
  pageEndpoints: ReadonlyMap<string, EndpointRef>;
  /** Endpoints a page names outside code (headings, prose), for the prose-verb rule. Optional. */
  pageOperations?: ReadonlyMap<string, readonly EndpointRef[]>;
  /** The sentence before a block, when the adapter kept it. Optional: without it prose-verb never holds. */
  prose?: (block: DocBlock) => string | undefined;
  /** idSlotsOf over the site's request examples: a plain word in one of these slots binds nothing. */
  idSlots?: ReadonlySet<string>;
}

const RANK: Record<Confidence, number> = { certain: 3, high: 2, medium: 1, low: 0 };

type Held = BindingEvidence & { operation?: OperationKey };

function hex16(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

/** A path segment that is a plain lowercase word: the name of a route, never an id. */
const PLAIN_WORD = /^[a-z][a-z_-]{2,}$/;

function fold(text: string): string {
  return text.replace(/[-_\s]/g, "").toLowerCase();
}

function idSlot(template: string, name: string): string {
  return `${template} {${name}}`;
}

/**
 * The path parameters the site's own examples fill with an id: (template, parameter) pairs where some request
 * example put a value that is not a plain word (a UUID, a number, a placeholder). Read with the kernel matcher.
 */
export function idSlotsOf<T>(calls: Iterable<{ method: string; path: string }>, table: RouteTable<T> | undefined): Set<string> {
  const out = new Set<string>();
  if (!table) return out;
  for (const call of calls) {
    const hit = matchRoute(table, call.method.toUpperCase(), call.path);
    if (hit.kind !== "match") continue;
    for (const [name, value] of Object.entries(hit.params)) if (!PLAIN_WORD.test(value)) out.add(idSlot(hit.template, name));
  }
  return out;
}

/**
 * The parameter a plain word fills where the site's other examples put ids: GET /segments/metrics against
 * GET /segments/{id} when another page calls /segments/78261eea-.... The docs then name a route the spec lacks;
 * the word is not an id of the parameterized one. Undefined when the match holds.
 */
export function wordInIdSlot<T>(hit: RouteMatch<T>, idSlots: ReadonlySet<string> | undefined): { name: string; value: string } | undefined {
  if (hit.kind !== "match" || !idSlots?.size) return undefined;
  for (const [name, value] of Object.entries(hit.params)) {
    // The parameter's own name written in its place (Brevo's /smtp/emails/uuid for {uuid}) is a placeholder.
    if (fold(value) === fold(name)) continue;
    if (PLAIN_WORD.test(value) && idSlots.has(idSlot(hit.template, name))) return { name, value };
  }
  return undefined;
}

/**
 * The reference operation a method and a path name: matchRoute on a concrete path, matchTemplate when the path holds
 * holes. Undefined unless exactly one operation answers, and when a plain word sits where the site's examples put
 * ids (wordInIdSlot). Without a table the key is the method and path as written.
 */
export function operationFor(method: string, path: string, block: Pick<DocBlock, "holes"> | undefined, context: Pick<BindContext, "table" | "basePaths" | "idSlots">): OperationKey | undefined {
  const verb = method.toUpperCase();
  const template = block ? templateOf(path, block.holes) : path;
  if (!context.table) {
    try {
      return operationKey(verb, template.split("?")[0] || "/");
    } catch {
      return undefined;
    }
  }
  if (/\{[^}]*\}|\/:[A-Za-z_]|<[A-Za-z_]/.test(template)) {
    const matches = matchTemplate(context.table, verb, template, { basePaths: context.basePaths });
    const best = matches[0];
    if (!best || (best.kind !== "exact" && best.kind !== "hole-literal")) return undefined;
    const holes = best.kind === "hole-literal" ? best.holes : 0;
    const keys = new Set<OperationKey>();
    for (const match of matches) {
      if (match.kind === "exact" && best.kind === "exact") keys.add(match.value.key);
      if (match.kind === "hole-literal" && best.kind === "hole-literal" && match.holes === holes) keys.add(match.value.key);
    }
    return keys.size === 1 ? [...keys][0] : undefined;
  }
  const hit = matchRoute(context.table, verb, template);
  return hit.kind === "match" && !wordInIdSlot(hit, context.idSlots) ? hit.value.key : undefined;
}

function isRequest(block: DocBlock): boolean {
  return block.kind !== "response-sample";
}

/** Blocks that address the API: a wire call to an API or unknown host, an SDK or CLI call in an api block. */
function evidenceOf(block: DocBlock, context: BindContext): Held[] {
  if (block.kind !== "api") return [];
  const out: Held[] = [];
  for (const call of block.lowered) {
    if (call.kind === "sdk" && call.resolved?.operation) {
      const parsed = parseOperationKey(call.resolved.operation);
      const operation = parsed ? operationFor(parsed.method, parsed.path, undefined, context) ?? (context.table ? undefined : call.resolved.operation) : undefined;
      if (operation) out.push({ by: "sdk-resolved", confidence: "high", detail: `${block.id} ${call.resolved.callPath}`, operation });
    }
    if (call.kind === "cli" && call.resolved?.operation && context.table) {
      out.push({ by: "cli-resolved", confidence: "high", detail: `${block.id} ${call.resolved.entry}`, operation: call.resolved.operation });
    }
    if (call.kind === "wire") {
      const operation = operationFor(call.method, call.path, block, context);
      if (operation && context.table) out.push({ by: "url", confidence: "high", detail: `${block.id} ${call.method} ${call.path}`, operation });
    }
  }
  return out;
}

const HEADING_ROUTE = /\b(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\/[^\s`'"]*)/;

type VerbClass = "read" | "create" | "update" | "delete";

/** The verb classes a sentence names: "When retrieving Automations" is read; "Whether creating or updating" is two. */
export function proseVerbClasses(text: string): Set<VerbClass> {
  const out = new Set<VerbClass>();
  if (/\b(retriev\w*|get(?:ting)?|fetch\w*|list\w*|read\w*)\b/i.test(text)) out.add("read");
  if (/\b(creat\w*|add\w*)\b/i.test(text)) out.add("create");
  if (/\b(updat\w*|edit\w*|modif\w*|chang\w*)\b/i.test(text)) out.add("update");
  if (/\b(delet\w*|remov\w*)\b/i.test(text)) out.add("delete");
  return out;
}

function classOf(operation: OperationKey): VerbClass | undefined {
  const method = parseOperationKey(operation)?.method;
  if (method === "GET" || method === "HEAD") return "read";
  if (method === "POST") return "create";
  if (method === "PUT" || method === "PATCH") return "update";
  if (method === "DELETE") return "delete";
  return undefined;
}

/** The operation the strongest evidence names, or undefined when the strongest evidence disagrees. */
function choose(held: readonly Held[]): OperationKey | undefined {
  const named = held.filter((item) => item.operation !== undefined);
  if (!named.length) return undefined;
  const top = Math.max(...named.map((item) => RANK[item.confidence]));
  const ops = new Set(named.filter((item) => RANK[item.confidence] === top).map((item) => item.operation));
  return ops.size === 1 ? [...ops][0] : undefined;
}

function finish(group: TabGroup, held: Held[]): ExampleGroup {
  const operation = choose(held);
  const binding: BindingEvidence[] = held.map(({ operation: named, ...item }) => ({
    ...item,
    ...(item.detail === undefined && named ? { detail: named } : item.detail !== undefined && named && !item.detail.includes(named) ? { detail: `${item.detail} -> ${named}` } : {}),
  }));
  const agrees = held.filter((item) => item.operation === undefined || item.operation === operation);
  const canGate = operation !== undefined && agrees.some((item) => RANK[item.confidence] >= RANK.medium);
  return {
    id: `eg_${hex16(["example-group", group.id])}`,
    source: group.source,
    ...(operation ? { operation } : {}),
    binding,
    requests: group.blocks.filter(isRequest),
    responses: group.blocks.filter((block) => !isRequest(block)),
    canGate,
  };
}

/** For each TabGroup one ExampleGroup; evidence in the order of design 4.4, all that hold are recorded. */
export function bindGroups(groups: readonly TabGroup[], context: BindContext): ExampleGroup[] {
  // Pass 1: evidence read from the group itself and its page.
  const first: Held[][] = groups.map((group) => {
    const held: Held[] = [];
    const endpoint = context.pageEndpoints.get(group.page);
    const shows = group.blocks.some((block) => block.kind === "api" || block.kind === "response-sample");
    const declared = endpoint ? operationFor(endpoint.method, endpoint.path, undefined, context) : undefined;
    const stated = group.operation ? parseOperationKey(group.operation) : undefined;
    const sampled = stated ? operationFor(stated.method, stated.path, undefined, context) : declared;
    if (group.source === "spec-samples" && sampled) held.push({ by: "x-codeSamples", confidence: "certain", operation: sampled });
    if ((endpoint?.source === "frontmatter" || endpoint?.source === "page-data") && declared && shows) held.push({ by: "frontmatter", confidence: "certain", operation: declared });
    const own = group.blocks.flatMap((block) => evidenceOf(block, context));
    held.push(...own.filter((item) => item.by === "sdk-resolved" || item.by === "cli-resolved"), ...own.filter((item) => item.by === "url"));
    const strong = held.find((item) => item.operation !== undefined);
    if (strong && group.blocks.length > 1) held.push({ by: "tab-group", confidence: "high", detail: `bound through ${strong.by}`, operation: choose(held) ?? strong.operation! });
    const heading = group.headingPath.at(-1);
    const route = heading ? HEADING_ROUTE.exec(heading) : null;
    if (route) {
      const operation = operationFor(route[1]!, route[2]!, undefined, context);
      if (operation) held.push({ by: "heading", confidence: "medium", detail: heading, operation });
    }
    return held;
  });

  // Pass 2: prose-verb and adjacency, which read what pass 1 bound elsewhere on the page.
  const bound = first.map((held) => {
    const operation = choose(held);
    return operation && held.some((item) => item.operation === operation && RANK[item.confidence] >= RANK.medium) ? operation : undefined;
  });
  return groups.map((group, index) => {
    const held = first[index]!;
    const lead = group.blocks[0];
    const prose = lead && context.prose ? context.prose(lead)?.trim() : undefined;
    const classes = prose ? proseVerbClasses(prose) : new Set<VerbClass>();
    if (classes.size === 1) {
      const [wanted] = classes;
      const onPage = new Set<OperationKey>();
      groups.forEach((other, at) => {
        if (other.page === group.page && bound[at]) onPage.add(bound[at]!);
      });
      const endpoint = context.pageEndpoints.get(group.page);
      for (const ref of [...(endpoint ? [endpoint] : []), ...(context.pageOperations?.get(group.page) ?? [])]) {
        const operation = operationFor(ref.method, ref.path, undefined, context);
        if (operation) onPage.add(operation);
      }
      const candidates = [...onPage].filter((operation) => classOf(operation) === wanted);
      if (candidates.length === 1) held.push({ by: "prose-verb", confidence: "low", detail: prose, operation: candidates[0]! });
    }
    const responsesOnly = group.blocks.length > 0 && group.blocks.every((block) => !isRequest(block));
    const previous = index > 0 ? groups[index - 1] : undefined;
    const before = previous && previous.page === group.page ? bound[index - 1] : undefined;
    const lastBefore = previous?.blocks.at(-1);
    // Directly after: no sentence between the request and the sample, and no verb in it that contradicts the request.
    if (responsesOnly && before && lastBefore && isRequest(lastBefore) && !prose && !choose(held)) {
      held.push({ by: "adjacency", confidence: "low", detail: `after ${lastBefore.id}`, operation: before });
    } else if (responsesOnly && before && lastBefore && isRequest(lastBefore) && prose && classes.has(classOf(before)!) && classes.size === 1 && !choose(held)) {
      held.push({ by: "adjacency", confidence: "low", detail: `after ${lastBefore.id}; ${prose}`, operation: before });
    }
    return finish(group, held);
  });
}
