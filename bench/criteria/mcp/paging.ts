// mcp section 4.6, pagination and large results: P1 (cursor plus bounded page size, a stable next
// cursor, guidance in the description), P2 (a size budget that truncates with valid JSON, a marker,
// the total and how to narrow), P3 (a fields selector or response_format).
import type { Step } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext, type RunContext, type VerdictDraft } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { arraysIn, findValue, operationSurface, readPath, resultJson, resultText, routeFor, unboundNote, withMcp, type McpTool } from "./support.js";

export const pageable = (ctx: ApplyContext): true | { na: string } => {
  if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
  return ctx.role("list")?.pagination ? true : { na: "the API has no pageable list operation" };
};

/**
 * v2 of P1 and P2: an exemplar's roles.json may bind its list without pagination although the API
 * pages. Not-applicable would claim the API has no pageable list; the row is unknown instead.
 */
const pageableOrExemplar = (ctx: ApplyContext): true | { na: string } => (ctx.has("mcp") && ctx.subject.kind === "exemplar" ? true : pageable(ctx));

/** The unknown verdict for an exemplar with no pageable list bound, naming the listed tools that take a cursor. */
async function unboundPaging(ctx: RunContext): Promise<VerdictDraft> {
  const tools = await withMcp(ctx, {}, (session) => session.tools()).catch(() => [] as McpTool[]);
  const paged = tools.filter((tool) => Object.keys(tool.inputSchema?.properties ?? {}).some((name) => /^(cursor|after|page_?token|next_?token|starting_after|page)$/i.test(name))).map((tool) => tool.name);
  return ctx.unknown(unboundNote(ctx, "pageable list", paged.length ? `the server lists ${paged.length} tools that take a cursor (${paged.slice(0, 4).join(", ")}), and bench has no page shape for them` : undefined), [{ kind: "result", summary: `${tools.length} tools listed, ${paged.length} take a cursor argument` }]);
}

type Pagination = NonNullable<RoleBinding["pagination"]> & { linkHeader?: boolean };

function withPath(base: unknown, path: string, value: unknown): unknown {
  const keys = path.replace(/^\$\.?/, "").split(".").filter(Boolean);
  if (!keys.length) return value;
  const root = base && typeof base === "object" && !Array.isArray(base) ? (structuredClone(base) as Record<string, unknown>) : {};
  let node = root;
  keys.forEach((key, index) => {
    if (index === keys.length - 1) node[key] = value;
    else {
      if (!node[key] || typeof node[key] !== "object") node[key] = {};
      node = node[key] as Record<string, unknown>;
    }
  });
  return root;
}

/**
 * `pages` full pages for the list role. A role whose pagination says linkHeader pages the way its
 * API does: every page but the last carries an RFC 8288 Link header with rel="next" that names the
 * next cursor both in the URL and as a `cursor` attribute with results="true" (Sentry's form of it).
 * Other roles use their own pagesScript.
 */
function pageScript(list: RoleBinding, pages: number, perPage: number, serverUrl: string): Step[] {
  const pagination = list.pagination as Pagination;
  if (!pagination.linkHeader) return list.pagesScript!(pages, perPage);
  const ok = list.ok();
  const template = ok.body && "json" in ok.body ? ok.body.json : undefined;
  const itemsPath = pagination.itemsPath ?? "$.data";
  const path = list.opKey.split("#")[0]!.replace(/^[A-Z]+\s+/, "").replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(String(list.args.path?.[name] ?? `${name}_1`)));
  const steps: Step[] = [];
  for (let index = pages - 1; index >= 0; index -= 1) {
    const items = Array.from({ length: perPage }, (_, position) => {
      // "$row" in a string of the sample item is the row's marker too: a tool that returns a slug and no id still shows which rows it read.
      const item = JSON.parse(JSON.stringify(list.item?.() ?? {}).replace(/\$row/g, `item-${index}-${position}`)) as unknown;
      if (item && typeof item === "object" && "id" in (item as Record<string, unknown>)) (item as Record<string, unknown>).id = `item-${index}-${position}`;
      return item;
    });
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (index < pages - 1) headers.link = `<${serverUrl}${path}?${pagination.param}=c${index + 1}>; rel="next"; results="true"; cursor="c${index + 1}"`;
    const match = index === 0 ? list.match : { ...list.match, query: { ...(list.match.query ?? {}), [pagination.param]: `^c${index}$` } };
    steps.push({ id: `page-${index}`, match, respond: [{ status: 200, headers, body: { json: withPath(itemsPath === "$" ? undefined : template, itemsPath, items) } }] });
  }
  return steps;
}

const LIMIT_NAME = /^(limit|per_?page|page_?size|max_?results|first|count|top)$/i;

/** Item ids collected from a result ("item-<page>-<index>"). */
function itemIds(value: unknown): string[] {
  const out: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === "object") for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      // v3: the row marker counts under any key (a tool may return the row's slug and drop its id).
      if (typeof child === "string" && /^item-\d+-\d+$/.test(child)) {
        if (key === "id" || !out.includes(child)) out.push(child);
      } else visit(child);
    }
  };
  visit(value);
  return out;
}

export const p1 = defineCriterion({
  id: "mcp/P1",
  area: "mcp",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("pkg/github/__toolsnaps__/list_issues.snap", 7, "use endCursor in after; perPage 1 to 100"), ref.spec("docs/specification/2026-07-28/server/utilities/pagination.mdx", 102, "opaque cursors")],
  applies: pageableOrExemplar,
  async run(ctx) {
    if (!ctx.role("list")?.pagination) return unboundPaging(ctx);
    const list = ctx.role("list")!;
    const pagination = list.pagination!;
    const evidence: EvidenceRef[] = [];
    const opTool: McpTool | undefined = (await operationSurface(ctx))?.byKey.get(list.opKey);
    const props = opTool?.inputSchema?.properties ?? {};
    const cursorParam = props[pagination.param];
    // v3: the page-size argument is the API's own name, else the tool's own name for it (a hand-written
    // server need not name its arguments after the API's query parameters).
    const limitName = pagination.limitParam && props[pagination.limitParam] ? pagination.limitParam : Object.keys(props).find((name) => LIMIT_NAME.test(name));
    const limitParam = limitName ? props[limitName] : undefined;
    const bounded = Boolean(limitParam && typeof limitParam.maximum === "number" && typeof limitParam.minimum === "number");
    const guided = /next|cursor|page/i.test(opTool?.description ?? "");
    evidence.push({ kind: "result", summary: `${opTool?.name ?? "?"}: ${pagination.param} ${cursorParam ? "taken" : "absent"}, ${limitName ?? pagination.limitParam ?? "no limit param"} ${limitParam ? (bounded ? `bounded ${limitParam.minimum}..${limitParam.maximum}` : "unbounded") : "absent"}, description ${guided ? "says how to page" : "says nothing about the next page"}` });
    return withMcp(ctx, {}, async (session) => {
      const route = await routeFor(ctx, session, list.opKey);
      if (!route) return ctx.unknown(`no tool runs ${list.opKey}`, evidence);
      // v3: a tool that asks the API for a fixed page size and fills its own page from several API pages
      // would read three 2-row pages in one call and never show a next cursor. The pages are as large as
      // the page size the tool asks for (read from its first request), 2 rows when it asks for none.
      const serverUrl = (await ctx.server()).url;
      let perPage = 2;
      if (pagination.limitParam) {
        const probe = await session.call(route.tool, route.args(list.args), { script: { steps: pageScript(list, 1, 1, serverUrl) } });
        const asked = Number(new URLSearchParams(probe.wire[0]?.request.query ?? "").get(pagination.limitParam));
        if (Number.isInteger(asked) && asked > 2 && asked <= 500) perPage = asked;
      }
      const total = 3 * perPage;
      const script = { steps: pageScript(list, 3, perPage, serverUrl) };
      const seen: string[] = [];
      let args = list.args;
      let cursorPath: string | undefined;
      const paths = new Set<string>();
      let inferred = false;
      for (let call = 0; call < 4; call += 1) {
        const outcome = await session.call(route.tool, route.args(args), { script });
        if (!outcome.result || outcome.result.isError) return ctx.fail(`page ${call + 1} failed: ${resultText(outcome.result).slice(0, 160) || outcome.error?.message}`, evidence);
        const value = resultJson(outcome.result);
        const ids = itemIds(value);
        seen.push(...ids);
        // The next value the server's own pagination would send: a cursor field, else the last id.
        const expected = pagination.style === "cursor" && (pagination.cursorPath || (pagination as Pagination).linkHeader) ? `c${call + 1}` : pagination.style === "cursor" ? ids[ids.length - 1] : pagination.style === "page" ? String(call + 2) : String((call + 1) * perPage);
        if (call === 2) break;
        const found = expected ? findValue(value, expected) : undefined;
        if (found) paths.add(found.replace(/\.?\d+$/, ""));
        cursorPath ??= found;
        let next = found ? (readPath(value, found) as string) : undefined;
        if (!next && pagination.style === "cursor" && !pagination.cursorPath && ids.length) {
          // No next-cursor field: an agent can only continue by passing the last row's id.
          next = ids[ids.length - 1];
          inferred = true;
        }
        if (!next) {
          evidence.push({ kind: "result", summary: `after page ${call + 1} the result carries no next ${pagination.param} (${JSON.stringify(value).slice(0, 160)})` });
          break;
        }
        args = { ...args, query: { ...args.query, [pagination.param]: next } };
      }
      const unique = new Set(seen);
      evidence.push({ kind: "wire", summary: `walked ${unique.size} of ${total} rows${perPage === 2 ? "" : ` (pages of ${perPage}, the size the tool asks the API for)`}; next value at ${[...paths].join(", ") || "nowhere"}` });
      if (unique.size < total) return ctx.fail(`following the result's next cursor visited ${unique.size} of ${total} rows over 3 pages`, evidence);
      const gaps = [...(inferred ? [`no next-cursor field: rows are reached only by passing the last row's id as ${pagination.param}`] : []), ...(cursorParam ? [] : [`no ${pagination.param} argument`]), ...(bounded ? [] : [limitParam || !pagination.limitParam ? "the page size has no bounds" : "the tool takes no page-size argument"]), ...(guided ? [] : ["the description does not say how to get the next page"]), ...(paths.size > 1 ? ["the next cursor moves between fields"] : [])];
      if (gaps.length) return ctx.partial(`cursors walk all ${total} rows; ${gaps.join("; ")}`, evidence);
      return ctx.pass("a cursor and a bounded page size, a stable next-cursor field, and paging guidance in the description", evidence);
    });
  },
  redFixtures: [
    {
      id: "no-next-cursor",
      describe: "list results drop the API's next cursor",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/mcp-server.mjs", "    const envelope = { result, ...(notice ? { notice } : {}) };\n", "    if (row.pagination?.cursorPath && isRecord(result)) result = withPath(result, row.pagination.cursorPath, undefined);\n    const envelope = { result, ...(notice ? { notice } : {}) };\n", "the cursor leaves the result"),
          replaceInFile("dist/mcp-server.mjs", "        const next = readPath(value, row.pagination.cursorPath);\n", "        const next = null;\n", "no page block cursor"),
        );
      },
    },
  ],
});

const TOKEN_CEILING = 25_000;

export const p2 = defineCriterion({
  id: "mcp/P2",
  area: "mcp",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.cloudflare("src/truncate.ts", 1, "MAX_TOKENS = 6000, --- TRUNCATED ---, truncate: false")],
  applies: pageableOrExemplar,
  async run(ctx) {
    if (!ctx.role("list")?.pagination) return unboundPaging(ctx);
    const list = ctx.role("list")!;
    const rows = 4000;
    // v3: a list paged by Link header gets its page in that shape (pageScript).
    const serverUrl = (await ctx.server()).url;
    const script = { steps: pageScript(list, 1, rows, serverUrl) };
    return withMcp(ctx, {}, async (session) => {
      const route = await routeFor(ctx, session, list.opKey);
      if (!route) return ctx.unknown(`no tool runs ${list.opKey}`);
      const outcome = await session.call(route.tool, route.args(list.args), { script, timeoutMs: 60_000 });
      // v3: a tool that asks the API for a bounded page (its request carries the API's page-size
      // parameter) and refuses a page longer than it asked for cannot be given 4000 rows in one page, and
      // a real API never sends it one. It is judged on what its bound does: pages of the size it asks
      // for, with more behind a next cursor. The page must come back under the ceiling as valid JSON,
      // whole or with every cut marked, and the result must say that more rows exist.
      const limitParam = list.pagination!.limitParam;
      const asked = limitParam ? Number(new URLSearchParams(outcome.wire[0]?.request.query ?? "").get(limitParam)) : NaN;
      if (outcome.result?.isError && Number.isInteger(asked) && asked > 0 && asked < rows) {
        const paged = await session.call(route.tool, route.args(list.args), { script: { steps: pageScript(list, 3, asked, serverUrl) }, timeoutMs: 60_000 });
        if (!paged.result) return ctx.unknown(`no result for a page of ${asked} rows: ${paged.error?.message ?? "no reply"}`);
        const pagedText = resultText(paged.result);
        const size = pagedText.length + (paged.result.structuredContent ? JSON.stringify(paged.result.structuredContent).length : 0);
        const pagedTokens = Math.ceil(size / 4);
        const pagedValue = resultJson(paged.result);
        const got = new Set(itemIds(pagedValue)).size;
        const fetched = paged.wire.length * asked;
        const more = findValue(pagedValue, "c1") !== undefined || findValue(pagedValue, `c${paged.wire.length}`) !== undefined || /"(has_?more|hasMore|has_?next|hasNext)":\s*true/.test(JSON.stringify(pagedValue ?? null));
        const cutMarked = /truncat|was cut|omitted|dropped|withheld/i.test(JSON.stringify(pagedValue ?? pagedText));
        let json = true;
        try {
          JSON.parse(pagedText);
        } catch {
          json = false;
        }
        const pagedEvidence: EvidenceRef[] = [{ kind: "result", summary: `${route.tool} asks the API for ${limitParam}=${asked}; with ${3 * asked} rows upstream over 3 pages it sent ${paged.wire.length} requests and returned ${got} rows as ${size} chars (about ${pagedTokens} tokens); JSON ${json ? "valid" : "invalid"}, more rows signalled ${more}, cut marker ${cutMarked}${paged.result.isError ? ", isError" : ""}` }];
        if (paged.result.isError) return ctx.fail(`a full page of ${asked} rows comes back as an error: ${pagedText.replace(/\s+/g, " ").slice(0, 120)}`, pagedEvidence);
        if (pagedTokens > TOKEN_CEILING) return ctx.fail(`a page of ${asked} rows is about ${pagedTokens} tokens, over the ${TOKEN_CEILING}-token ceiling: no size budget`, pagedEvidence);
        const pagedGaps = [...(json ? [] : ["the text is not valid JSON"]), ...(got < fetched && !cutMarked ? [`${fetched - got} rows the tool read are left out with no marker`] : []), ...(more ? [] : ["the result does not say that more rows exist"])];
        if (pagedGaps.length) return ctx.partial(`the result fits (${pagedTokens} tokens) but ${pagedGaps.join("; ")}`, pagedEvidence);
        return ctx.pass(`the tool bounds its page at ${asked} rows: ${got} rows came back as about ${pagedTokens} tokens of valid JSON, and the result says more rows exist`, pagedEvidence);
      }
      const upstream = outcome.wire[0]?.response?.bodyBytes ?? 0;
      if (!outcome.result) return ctx.unknown(`no result for a ${rows}-row page: ${outcome.error?.message ?? "no reply"}`);
      const text = resultText(outcome.result);
      const all = text.length + (outcome.result.structuredContent ? JSON.stringify(outcome.result.structuredContent).length : 0);
      const tokens = Math.ceil(all / 4);
      let valid = true;
      try {
        JSON.parse(text);
      } catch {
        valid = false;
      }
      const value = resultJson(outcome.result);
      const blob = JSON.stringify(value ?? text);
      const marked = /truncat|was cut|omitted|dropped|withheld/i.test(blob);
      const total = blob.includes(String(rows));
      const narrow = /\b(fields|limit|filter|narrow|cursor|page_size|per_page)\b/i.test(blob);
      const kept = arraysIn(value)[0]?.length ?? 0;
      const evidence: EvidenceRef[] = [{ kind: "result", summary: `a ${rows}-row page (${upstream} bytes upstream) came back as ${all} chars (about ${tokens} tokens), ${kept} rows kept; JSON ${valid ? "valid" : "invalid"}, marker ${marked}, total ${total}, narrowing hint ${narrow}` }];
      if (tokens > TOKEN_CEILING) return ctx.fail(`the result is about ${tokens} tokens, over the ${TOKEN_CEILING}-token ceiling: no size budget`, evidence);
      const gaps = [...(valid ? [] : ["the text is not valid JSON"]), ...(marked ? [] : ["the cut is not marked"]), ...(total ? [] : ["the total is not stated"]), ...(narrow ? [] : ["no hint on how to narrow"])];
      if (gaps.length) return ctx.partial(`the result fits (${tokens} tokens) but ${gaps.join("; ")}`, evidence);
      return ctx.pass(`${rows} rows came back as about ${tokens} tokens of valid JSON, marked, with the total and how to narrow`, evidence);
    });
  },
  redFixtures: [
    {
      id: "no-budget",
      describe: "the result budget is effectively off",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "export function fitsBudget(payload, config) {\n", "export function fitsBudget(payload, config) {\n    return true;\n", "every result fits"));
      },
    },
  ],
});

export const p3 = defineCriterion({
  id: "mcp/P3",
  area: "mcp",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("pkg/github/__toolsnaps__/list_issues.snap", 44, "fields subset")],
  applies(ctx) {
    if (!ctx.has("mcp")) return { na: "the subject ships no MCP server" };
    return ctx.role("get") ? true : { na: "the API has no get operation returning one object" };
  },
  async run(ctx) {
    const get = ctx.role("get")!;
    const ok = get.ok();
    const body = ok.body && "json" in ok.body ? (ok.body.json as Record<string, unknown>) : undefined;
    const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
    if (keys.length < 3) return ctx.unknown(`the get response has ${keys.length} fields; too few to see a selector shrink it`);
    return withMcp(ctx, {}, async (session) => {
      const route = await routeFor(ctx, session, get.opKey);
      if (!route) return ctx.unknown(`no tool runs ${get.opKey}`);
      const schema = route.definition.inputSchema?.properties ?? {};
      const opSchema = route.operationTool?.inputSchema?.properties ?? {};
      const selector = ["fields", "response_format"].find((name) => name in schema || name in opSchema);
      if (!selector) return ctx.fail(`${route.tool} takes no fields selector or response_format`);
      const script = { steps: [{ match: get.match, respond: [ok] }] };
      const full = await session.call(route.tool, route.args(get.args), { script });
      const wanted = keys.slice(0, 2);
      const argsFor = selector === "fields" ? route.args(get.args, { fields: wanted }) : route.args(get.args, { response_format: "concise" });
      const shrunk = await session.call(route.tool, argsFor, { script });
      const fullSize = resultText(full.result).length;
      const shrunkSize = resultText(shrunk.result).length;
      const value = resultJson(shrunk.result);
      const target = value && typeof value === "object" && "result" in (value as Record<string, unknown>) ? (value as Record<string, unknown>).result : value;
      const extra = target && typeof target === "object" && !Array.isArray(target) ? Object.keys(target as Record<string, unknown>).filter((key) => !wanted.includes(key)) : [];
      const evidence: EvidenceRef[] = [{ kind: "result", summary: `${selector}: ${fullSize} chars whole, ${shrunkSize} chars with ${selector === "fields" ? wanted.join(",") : "concise"}; extra keys ${extra.join(", ") || "none"}` }];
      if (shrunk.result?.isError) return ctx.fail(`${selector} is refused: ${resultText(shrunk.result).slice(0, 160)}`, evidence);
      if (shrunkSize >= fullSize) return ctx.fail(`${selector} does not shrink the result (${shrunkSize} vs ${fullSize} chars)`, evidence);
      if (selector === "fields" && extra.length) return ctx.partial(`fields shrinks the result but keeps ${extra.join(", ")}`, evidence);
      return ctx.pass(`${selector} keeps only what was asked: ${fullSize} to ${shrunkSize} chars`, evidence);
    });
  },
  redFixtures: [
    {
      id: "fields-ignored",
      describe: "the fields selector is accepted and ignored",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/mcp-server.mjs", "export function selectFields(value, fields, itemsPath) {\n", "export function selectFields(value, fields, itemsPath) {\n    return { value, unknown: [], available: [] };\n", "selection returns the whole value"));
      },
    },
  ],
});

export const pagingCriteria = [p1, p2, p3];
