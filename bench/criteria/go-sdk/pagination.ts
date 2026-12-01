// go-sdk pagination rows (wire). Run through the bench Go driver (gocall.ts) against scripted pages in
// the API's own envelope. v2 of each: the driver replaces the wirekit Go host, so the rows run on any
// client shape; an iterator is the binding's pager, or the list's own result when it is an iter.Seq2, a
// value whose All(ctx) returns one (stripe-go V1List) or a Next/Current iterator. P1 (buyer-first): an item iterator walks every page on demand. P2: the single-page
// call still returns the page with its continuation, and a saved cursor resumes. P3: the pager is lazy
// and stops on a repeated cursor instead of looping.
import { WirekitError, type Step } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { goCall, goRun } from "./gocall.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest, queryParams } from "../../core/wire.js";
import { ref } from "./refs.js";
import { goBindingFor, goModule, goReady, type GoReady } from "./support.js";
import { parseOperationKey } from "../../../src/match/key.js";

const PAGES = 3;
const PER_PAGE = 2;

// A kit's list role comes from its model, so a list with no pagination there is not paginated. An
// exemplar's roles are hand-written data: a list role without pagination (go-github's, whose Link-header
// pages bench scripts do not emit) says nothing about the API, so the rows run and say unknown.
function pageable(ctx: ApplyContext): true | { na: string } {
  if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
  const list = ctx.role("list");
  if (!list) return { na: "the API has no list operation" };
  if (!list.pagesScript) return ctx.subject.kind === "exemplar" ? true : { na: "the API has no pageable list operation" };
  return true;
}

/**
 * The role's scripted pages. A page-numbered list whose page is a bare JSON array (GitHub) has no body
 * field that can say another page follows: such an API says it in the Link header (RFC 8288,
 * rel="next"). So each scripted page of that shape that has a successor carries the header, with the
 * operation's own path. An SDK that reads the header stops on the last page; one that counts pages
 * stops on the empty page the script ends with.
 */
/**
 * The page script marks each item by writing "item-<page>-<index>" into its id. An API whose ids are
 * numbers (GitHub) cannot decode that, so there the id becomes a number (page * 1000 + index + 1) and
 * the marker moves to the item's first string member.
 */
function numericIds(steps: Step[], sample: unknown): Step[] {
  if (!sample || typeof sample !== "object" || typeof (sample as Record<string, unknown>).id !== "number") return steps;
  const carrier = Object.entries(sample as Record<string, unknown>).find(([, value]) => typeof value === "string")?.[0];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const item = node as Record<string, unknown>;
    const marker = typeof item.id === "string" ? /^item-(\d+)-(\d+)$/.exec(item.id) : null;
    if (marker) {
      item.id = Number(marker[1]) * 1000 + Number(marker[2]) + 1;
      if (carrier) item[carrier] = marker[0];
    } else Object.values(item).forEach(visit);
  };
  const out = structuredClone(steps);
  for (const step of out) for (const respond of step.respond) if (respond.body && "json" in respond.body) visit(respond.body.json);
  return out;
}

async function pagesOf(ctx: RunContext, pages: number, perPage: number): Promise<Step[]> {
  const list = ctx.role("list")!;
  const steps = numericIds(list.pagesScript!(pages, perPage), list.item?.());
  const pagination = list.pagination;
  if (pagination?.style !== "page" || (pagination.itemsPath ?? "$.data") !== "$") return steps;
  const server = await ctx.server();
  const template = parseOperationKey(list.opKey.split("#")[0]!)?.path ?? "";
  const path = template.replace(/\{([^}]+)\}/g, (_match, name: string) => encodeURIComponent(String(list.args.path?.[name] ?? name)));
  return steps.map((step) => {
    const index = /^page-(\d+)$/.exec(step.id ?? "")?.[1];
    if (index === undefined || Number(index) >= pages - 1) return step;
    const next = `<${server.url}${path}?${pagination.param}=${Number(index) + 2}${pagination.limitParam ? `&${pagination.limitParam}=${perPage}` : ""}>; rel="next"`;
    return { ...step, respond: step.respond.map((respond) => ({ ...respond, headers: { ...(respond.headers ?? {}), link: next } })) };
  });
}

const NO_PAGES = "the exemplar's list role carries no pagination data (roles.json), so bench cannot script its pages";

function listArgs(ctx: RunContext) {
  const list = ctx.role("list")!;
  return { ...list.args, query: { ...list.args.query, ...(list.pagination?.limitParam ? { [list.pagination.limitParam]: PER_PAGE } : {}) } };
}

async function iterate(ctx: RunContext, ready: GoReady, steps: Step[], limit: number) {
  const list = ctx.role("list")!;
  try {
    return await goCall(ctx, ready, list.opKey, listArgs(ctx), "iterate", { script: { steps }, limit });
  } catch (error) {
    if (error instanceof WirekitError && error.code === "unsupported-mode") return { unsupported: error.message };
    throw error;
  }
}

// v3 of P1, P2 and P3: the scripted pages of a page-numbered list whose page is a bare JSON array carry
// the Link header (rel="next") such an API continues with, and items whose id is a number keep a
// number (pagesOf, numericIds). v2 had no way to script go-github's pages and said unknown on it.
export const p1 = defineCriterion({
  id: "go-sdk/P1",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("iter.go", 156, "func (l *V1List[T]) All(ctx) Seq2[T, error]"),
    ref.anthropic("model.go", 107, "ListAutoPaging returns *pagination.PageAutoPager"),
    ref.google("secretmanager/apiv1/auxiliary.go", 83, "SecretIterator.All() iter.Seq2"),
  ],
  applies: pageable,
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const list = ctx.role("list")!;
    if (!list.pagesScript) return ctx.unknown(NO_PAGES);
    if (!goBindingFor(ctx.subject, list.opKey)) return ctx.unknown(`the manifest has no Go binding for ${list.opKey}`);
    const total = PAGES * PER_PAGE;
    const evidence: EvidenceRef[] = [];
    const all = await iterate(ctx, ready, await pagesOf(ctx, PAGES, PER_PAGE), 100);
    if ("unsupported" in all) return ctx.fail(`the list has no item iterator: ${all.unsupported}`);
    const items = all.outcome.kind === "value" ? (all.outcome.items ?? []) : [];
    const carried = all.wire.slice(1).every((exchange) => (list.pagination?.location === "body" ? exchange.request.bodyBytes > 0 : queryParams(exchange).has(list.pagination?.param ?? "")));
    evidence.push({ kind: "wire", summary: `iterate: ${items.length} of ${total} items over ${all.wire.length} requests (${all.wire.map(describeRequest).join(" | ")})` });
    if (all.outcome.kind === "error") return ctx.fail(`the iterator ended in ${all.outcome.error.className}: ${all.outcome.error.message.slice(0, 140)} after ${items.length} items`, evidence);
    if (items.length !== total || all.wire.length !== PAGES || !carried) return ctx.fail(`the iterator gave ${items.length} of ${total} items over ${all.wire.length} requests${carried ? "" : ", without carrying the continuation"}`, evidence);
    const first = await iterate(ctx, ready, await pagesOf(ctx, PAGES, PER_PAGE), 1);
    if ("unsupported" in first) return ctx.unknown(first.unsupported);
    evidence.push({ kind: "wire", summary: `iterate with a limit of 1 item: ${first.wire.length} requests` });
    if (first.wire.length !== 1) return ctx.partial(`the iterator walks every page but fetches ${first.wire.length} pages to yield one item`, evidence);
    return ctx.pass(`the item iterator walks ${PAGES} pages on demand and carries the continuation`, evidence);
  }),
  redFixtures: [
    {
      id: "pager-refetches-the-page",
      describe: "the pager asks for the same page again instead of the next one",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/pagination.go", "\treturn fetchPage[T](ctx, p.client, p.op, p.in, p.opts, *p.next)\n", "\treturn fetchPage[T](ctx, p.client, p.op, p.in, p.opts, p.current)\n", "request the current page again"));
      },
    },
  ],
});

export const p2 = defineCriterion({
  id: "go-sdk/P2",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.aws("service/s3/api_op_ListObjectsV2.go", 452, "HasMorePages and NextPage"),
    ref.anthropic("packages/pagination/pagination.go", 48, "GetNextPage"),
  ],
  applies: pageable,
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const list = ctx.role("list")!;
    if (!list.pagesScript) return ctx.unknown(NO_PAGES);
    if (!goBindingFor(ctx.subject, list.opKey)) return ctx.unknown(`the manifest has no Go binding for ${list.opKey}`);
    const pagination = list.pagination!;
    const steps = await pagesOf(ctx, 2, PER_PAGE);
    const evidence: EvidenceRef[] = [];
    // A page object whose fields are not exported is read through its getters (Data(), Meta()).
    const one = await goCall(ctx, ready, list.opKey, listArgs(ctx), "call", { script: { steps }, client: { maxRetries: 0 } });
    const text = one.outcome.kind === "value" ? JSON.stringify(one.outcome.value) ?? "" : "";
    evidence.push({ kind: "result", summary: `single-page call: ${one.wire.length} requests, value ${text.slice(0, 160)}` });
    if (one.outcome.kind === "error") return ctx.fail(`the single-page call failed: ${one.outcome.error.message.slice(0, 140)}`, evidence);
    if (!text.includes("item-0-0")) return ctx.fail("the single-page call does not return the page's items", evidence);
    // What continues the walk: the cursor value, the last id (Stripe style), or the next page number.
    const continuation = pagination.style === "cursor" ? (pagination.cursorPath ? "c1" : `item-0-${PER_PAGE - 1}`) : pagination.style === "page" ? "2" : String(PER_PAGE);
    const exposed = pagination.style === "cursor" && pagination.cursorPath ? text.includes(`"c1"`) : /has_?more|hasMore|has_next|total|next/i.test(text) || pagination.style !== "cursor";
    if (!exposed) return ctx.fail(`the page the SDK returns drops the continuation (${pagination.cursorPath ?? "has_more"})`, evidence);
    const resumed = await goCall(ctx, ready, list.opKey, { ...listArgs(ctx), query: { ...listArgs(ctx).query, [pagination.param]: pagination.style === "cursor" ? continuation : Number(continuation) } }, "call", { script: { steps }, client: { maxRetries: 0 } });
    const resumedText = resumed.outcome.kind === "value" ? JSON.stringify(resumed.outcome.value) ?? "" : "";
    evidence.push({ kind: "wire", summary: `resume with ${pagination.param}=${continuation}: ${resumed.wire.map(describeRequest).join(" | ") || "no request"}` });
    if (resumed.outcome.kind === "error" && resumed.wire.length === 0) return ctx.partial(`the page is returned with its continuation, but ${pagination.param} cannot be passed back to resume: ${resumed.outcome.error.message.slice(0, 120)}`, evidence);
    if (!resumedText.includes("item-1-0")) return ctx.partial(`the page is returned with its continuation, but resuming from ${pagination.param}=${continuation} did not return the next page`, evidence);
    return ctx.pass(`the single-page call returns the page with its continuation, and ${pagination.param} resumes from it`, evidence);
  }),
  redFixtures: [
    {
      id: "page-drops-cursor",
      describe: "the page struct no longer decodes the next cursor",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/models_orders.go", /`json:"next_cursor,omitzero"`/g, '`json:"-"`', "the page type drops next_cursor"),
          // The runtime keeps an undeclared member in ExtraFields and writes it back; the page drops that copy too.
          replaceInFile("go/models_orders.go", /(func \(v (\w*Page)\) MarshalJSON\(\) \(\[\]byte, error\) \{\n\ttype plain \2\n\t)return runtime\.MarshalObject\(plain\(v\), v\.ExtraFields\)/g, "$1return json.Marshal(plain(v))", "the page keeps no copy of next_cursor"),
        );
      },
    },
  ],
});

export const p3 = defineCriterion({
  id: "go-sdk/P3",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.azure("sdk/azcore/runtime/pager.go", undefined, "a Pager performs no I/O at creation (introduction.md:278)"),
    ref.anthropic("packages/pagination/pagination.go", 48, "the auto pager stops when there is no next page"),
  ],
  applies: pageable,
  run: goRun(async (ctx) => {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const list = ctx.role("list")!;
    if (!list.pagesScript) return ctx.unknown(NO_PAGES);
    const binding = goBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${list.opKey}`);
    const pagination = list.pagination!;
    const evidence: EvidenceRef[] = [];
    // 1. Two pages, then the end. A pager that never asks for page two makes the stop checks vacuous.
    const two = await iterate(ctx, ready, await pagesOf(ctx, 2, PER_PAGE), 100);
    if ("unsupported" in two) return ctx.unknown(two.unsupported);
    // 2. Construction does no I/O: build the pager (the binding's pager, or the list call whose result
    // is the iterator) and do not range over it.
    const built = await goCall(ctx, ready, list.opKey, listArgs(ctx), "construct", { script: { steps: await pagesOf(ctx, PAGES, PER_PAGE) } });
    const builder = `${binding.service}.${binding.pager ?? binding.method}`;
    evidence.push({ kind: "wire", summary: `${builder} called and not ranged over: ${built.wire.length} requests` });
    if (built.wire.length > 0) return ctx.fail(`building the pager (${builder}) sent ${built.wire.length} requests before the first item was read`, evidence);
    const extra = pagination.style === "cursor" ? 0 : 1;
    evidence.push({ kind: "wire", summary: `two pages then the end: ${two.wire.length} requests` });
    if (two.outcome.kind === "error") return ctx.fail(`the walk over two pages ended in ${two.outcome.error.className}: ${two.outcome.error.message.slice(0, 120)}`, evidence);
    if (two.wire.length < 2) return ctx.unknown("the pager never asks for a second page, so whether it stops cannot be seen (P1 scores the walk)", evidence);
    const overrun = two.wire.length > 2 + extra;
    // 3. A server that hands back the same continuation forever: a cursor pager must stop. Page and
    // offset pagers have no continuation to repeat; their stop rule is the empty page in step 1.
    let loopRequests: number | undefined;
    if (pagination.style === "cursor") {
      const page = (await pagesOf(ctx, 2, PER_PAGE)).find((step) => step.id === "page-0")!;
      const loop: Step = { id: "loop", match: list.match, respond: page.respond };
      const looped = await iterate(ctx, ready, [loop], 100);
      if ("unsupported" in looped) return ctx.fail(`the list has no item iterator: ${looped.unsupported}`);
      loopRequests = looped.wire.length;
      evidence.push({ kind: "wire", summary: `same page and continuation on every request: ${looped.wire.length} requests, outcome ${looped.outcome.kind === "error" ? `${looped.outcome.error.className}: ${looped.outcome.error.message.slice(0, 80)}` : `${(looped.outcome.items ?? []).length} items`}` });
      if (looped.wire.length > 4) return ctx.fail(`a server that repeats its continuation makes the pager loop (${looped.wire.length} requests before the item limit stopped it)`, evidence);
    }
    if (overrun) return ctx.partial(`the pager stops on a repeated continuation but asks for ${two.wire.length - 2 - extra} pages past the last one`, evidence);
    return ctx.pass(`building the pager sends nothing, ${loopRequests === undefined ? "" : `a repeated continuation stops it after ${loopRequests} requests, `}the last page ends the walk`, evidence);
  }),
  redFixtures: [
    {
      id: "no-loop-guard",
      describe: "the pager follows a continuation it has already followed",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/pagination.go", "\tif page.next != nil && sameEdit(*page.next, edit) {\n\t\t// The server answered with the request just sent: stop instead of looping.\n\t\tpage.next = nil\n\t}\n", "", "drop the repeated-page guard"));
      },
    },
  ],
});

export const criteria = [p1, p2, p3];
