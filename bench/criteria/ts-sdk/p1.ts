// ts-sdk/P1 (buyer-first, wire): the list call is the iterator. `for await (const x of client.r.list())`
// walks every page; `await client.r.list()` is still the first page; later pages are fetched only when
// consumed. Run through the TS host's iterate mode (the SDK's own for-await) over a 3-page script.
import type { OpBinding } from "../../../src/wirekit/index.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { readIr } from "../../core/roles.js";
import { describeRequest, queryParams } from "../../core/wire.js";
import { ref } from "./refs.js";

const PAGES = 3;
const PER_PAGE = 2;
/** Names an SDK gives a separate auto-pager beside list(); finding one is partial credit only. */
const SIBLING_PAGERS = ["paginate", "listAutoPaging", "iter", "iterate", "all", "autoPaging"];

export const p1 = defineCriterion({
  id: "ts-sdk/P1",
  area: "ts-sdk",
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/core/pagination.ts", 55, "PagePromise is awaitable and AsyncIterable"),
    ref.openai("README.md", 487, "Auto-pagination: for await over list()"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    const list = ctx.role("list");
    if (!list?.pagesScript) return { na: "the API has no pageable list operation" };
    return true;
  },
  async run(ctx) {
    const list = ctx.role("list")!;
    const binding = ctx.subject.manifest?.operations.find((row) => row.key === list.opKey)?.ts;
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for the list role (${list.opKey})`);
    const args = { ...list.args, query: { ...list.args.query, ...(list.pagination?.limitParam ? { [list.pagination.limitParam]: PER_PAGE } : {}) } };
    const script = { steps: list.pagesScript!(PAGES, PER_PAGE) };
    const total = PAGES * PER_PAGE;
    const evidence: EvidenceRef[] = [];
    const extra: Record<string, OpBinding> = {};
    for (const name of SIBLING_PAGERS) extra[`sibling:${name}`] = { kind: "ts", path: [...binding.path.slice(0, -1), name], args: binding.args };
    const bindings = { ...defaultBindings(ctx), ...extra };
    const worker = await ctx.worker("ts", { bindings });
    const loaded = await worker.load((ctx as OwnedRunContext).loadSpec("ts", { bindings }));

    const all = await worker.call(list.opKey, args, "iterate", { script, limit: 100 });
    const items = all.outcome.kind === "value" ? (all.outcome.items ?? []) : [];
    const carried = all.wire.slice(1).every((exchange) => (list.pagination?.location === "body" ? exchange.request.bodyBytes > 0 : queryParams(exchange).has(list.pagination?.param ?? "")));
    evidence.push({ kind: "wire", summary: `iterate list(): ${items.length} of ${total} items over ${all.wire.length} requests (${all.wire.map(describeRequest).join(" | ")})` });
    const walks = all.outcome.kind === "value" && items.length === total && all.wire.length === PAGES && carried;

    if (!walks) {
      const why = all.outcome.kind === "error" ? `${all.outcome.error.className}: ${all.outcome.error.message.slice(0, 120)}` : `${items.length} of ${total} items over ${all.wire.length} requests`;
      for (const name of SIBLING_PAGERS) {
        const key = `sibling:${name}`;
        if (loaded.missing.includes(key)) continue;
        const sibling = await worker.call(key, args, "iterate", { script, limit: 100 });
        const got = sibling.outcome.kind === "value" ? (sibling.outcome.items ?? []).length : 0;
        evidence.push({ kind: "wire", summary: `iterate ${name}(): ${got} of ${total} items over ${sibling.wire.length} requests` });
        if (got === total) return ctx.partial(`list() is not the iterator (${why}); a separate ${name}() walks every page`, evidence);
      }
      return ctx.fail(`for await over list() does not walk the pages (${why}) and no separate auto-pager does`, evidence);
    }

    const first = await worker.call(list.opKey, args, "iterate", { script, limit: 1 });
    evidence.push({ kind: "wire", summary: `iterate list() with a limit of 1 item: ${first.wire.length} requests` });
    const awaited = await worker.call(list.opKey, args, "call", { script });
    const page = awaited.outcome.kind === "value" ? awaited.outcome.value : undefined;
    const firstPage = awaited.wire.length === 1 && page !== null && page !== undefined && JSON.stringify(page).includes("item-0-0") && !JSON.stringify(page).includes("item-1-0");
    evidence.push({ kind: "result", summary: `await list(): ${awaited.wire.length} requests, ${firstPage ? "the first page" : `not the first page (${JSON.stringify(page)?.slice(0, 120)})`}` });
    if (first.wire.length !== 1) return ctx.partial(`list() walks every page but fetches ${first.wire.length} pages to yield one item`, evidence);
    if (!firstPage) return ctx.partial("for await over list() walks every page, but await list() is not the first page", evidence);
    // v2: the iterator must reach every list the API pages, not only the one the role picked. A GET
    // list whose model declares pagination but whose binding is not pageable (lists under a path
    // param, typically) gets no auto-pager. Calibration against the TypeScript regrade caught v1
    // passing Resend and OpenAI, where it counted 18 of 32 and 22 of 39 pageable lists.
    const ir = readIr(ctx.subject.root);
    if (ir) {
      const pageable = new Set(ctx.subject.manifest!.operations.filter((row) => row.pageable).map((row) => row.key.split("#")[0]));
      const paged = ir.resources.flatMap((resource) => resource.operations).filter((op) => op.method === "get" && op.kind === "list" && op.pagination);
      const missed = paged.filter((op) => !pageable.has(`GET ${op.path}`));
      evidence.push({ kind: "text", summary: `${paged.length - missed.length} of ${paged.length} lists the model pages iterate${missed.length ? `; not: ${missed.slice(0, 4).map((op) => op.path).join(", ")}` : ""}` });
      if (missed.length) return ctx.partial(`for await over list() walks ${PAGES} pages lazily, but ${missed.length} of ${paged.length} lists the API pages get no iterator`, evidence);
    }
    return ctx.pass(`for await over list() walks ${PAGES} pages lazily and await list() is the first page${ir ? " on every list the API pages" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "list-is-a-plain-page",
      describe: "list() returns a plain first-page promise and the separate auto-pager stops after page one",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/pagination.mjs", "super(start, true);\n        Object.defineProperty(this, Symbol.asyncIterator, { value: () => this.iterItems() });", "super(start, true);", "list() returns a plain thenable"),
          replaceInFile("dist/sdk/core/pagination.mjs", "            if (!page.hasNextPage())\n                return;\n            page = await page.getNextPage();", "            return;", "the separate auto-pager stops after page one"),
        );
      },
    },
    {
      id: "pager-drops-the-cursor",
      describe: "the pager never sends the next cursor, so the walk ends on page one",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/pagination.mjs", "            return set(step.param, cursor);", "            return set(step.param, undefined);", "never send the next cursor"));
      },
    },
  ],
});

function defaultBindings(ctx: { subject: { manifest?: { operations: Array<{ key: string; ts?: OpBinding }> } } }): Record<string, OpBinding> {
  const out: Record<string, OpBinding> = {};
  for (const row of ctx.subject.manifest?.operations ?? []) if (row.ts) out[row.key] = row.ts;
  return out;
}
