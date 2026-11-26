// ts-sdk pagination rows (wire): P2 page-level control and resume (hasNextPage, getNextPage, a page walk,
// a continuation token a new walk can start from); P3 the subject's own pagination style walks every
// page with the page size and filters on every request, and a repeated page stops the walk; P4 a
// collect-all helper requires a limit, or does not exist. Pages are scripted on the recording server.
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest, queryParams } from "../../core/wire.js";
import { continuationValue, pagedArgs, repeatScript } from "../py-sdk/support.js";
import { tsBinding, tsProbe, tsWorker } from "./probe.js";
import { ref } from "./refs.js";
import { clientImport, tscCheck, tsPackage } from "./support.js";

const PAGES = 3;
const PER_PAGE = 2;
const SIBLING_PAGERS = ["paginate", "listAutoPaging", "iter", "iterate", "all", "autoPaging"];

function listOf(ctx: Pick<RunContext, "role">) {
  const list = ctx.role("list");
  return list?.pagesScript ? list : undefined;
}

export const p2 = defineCriterion({
  id: "ts-sdk/P2",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/core/pagination.ts", 29, "hasNextPage, getNextPage, iterPages"),
    ref.azure("docs/typescript/design.md", 444, "byPage({ continuationToken })"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return listOf(ctx) ? true : { na: "the API has no pageable list operation" };
  },
  async run(ctx) {
    const list = listOf(ctx)!;
    const binding = tsBinding(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${list.opKey}`);
    const args = pagedArgs(list, PER_PAGE);
    const script = { steps: list.pagesScript!(PAGES, PER_PAGE) };
    const worker = await tsWorker(ctx, { probes: { "probe:page": { binding, pageApi: true, walkPages: true } } });
    const evidence: EvidenceRef[] = [];
    const page = await tsProbe(worker, "probe:page", args, { script });
    if (!page.report?.ok) return ctx.unknown(`the first page did not load: ${page.failure ?? `${page.report?.name}: ${page.report?.message}`}`);
    const api = page.report.pageApi ?? {};
    const walk = page.report.pages;
    evidence.push({ kind: "result", summary: `hasNextPage ${api.hasNextPage ? `yes (${api.hasNextPageTrue ? "true on page 1" : "false on page 1"})` : "absent"}, getNextPage ${api.getNextPage ? `yes (${api.getNextPageWorks ? "gives page 2" : "does not give page 2"})` : "absent"}, page walk ${walk === undefined ? "absent" : `${walk} pages`}` });

    // Resume: a list call that starts from page 2's continuation value.
    const token = continuationValue(list, 1, PER_PAGE);
    const param = list.pagination?.param;
    let resume = false;
    if (token && param && list.pagination?.location !== "body") {
      const resumed = await worker.call(list.opKey, { ...args, query: { ...args.query, [param]: token } }, "call", { script });
      const text = JSON.stringify(resumed.outcome.kind === "value" ? resumed.outcome.value : null);
      resume = text.includes("item-1-0") && !text.includes("item-0-0");
      evidence.push({ kind: "wire", summary: `list({ ${param}: "${token}" }): ${resumed.wire.map(describeRequest).join(" | ")}, ${resume ? "page 2" : "not page 2"}` });
    }
    const control = Boolean(api.hasNextPage && api.hasNextPageTrue && api.getNextPage && api.getNextPageWorks);
    const walks = walk === PAGES;
    if (!control && !walks && !resume) return ctx.fail("no page control: no hasNextPage or getNextPage, no page walk, and a walk cannot start from a continuation value", evidence);
    const gaps: string[] = [];
    if (!control) gaps.push("no hasNextPage() and getNextPage() on a page");
    if (!walks) gaps.push(walk === undefined ? "no page walk (iterPages, pages or byPage)" : `the page walk gives ${walk} of ${PAGES} pages`);
    if (!resume) gaps.push("a walk cannot start from a stored continuation value");
    if (gaps.length) return ctx.partial(`${[walks ? "a page walk" : "", resume ? "resume from a token" : "", control ? "hasNextPage and getNextPage" : ""].filter(Boolean).join(", ")}; ${gaps.join("; ")}`, evidence);
    return ctx.pass("hasNextPage and getNextPage on a page, a page walk, and resume from a stored token", evidence);
  },
  redFixtures: [
    {
      id: "no-page-control",
      describe: "no cursor is ever sent, so no page has a next page and the walk stops at page one, and a caller cursor is dropped",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/pagination.mjs", "            return set(step.param, cursor);", "            return set(step.param, undefined);", "never send the cursor"),
          replaceInFile(
            "dist/sdk/core/client.mjs",
            "let first = { params: input.params ?? {}, body: input.body };",
            "let first = { params: Object.fromEntries(Object.entries(input.params ?? {}).filter(([key]) => key !== op.page.step.param?.name)), body: input.body };",
            "list() drops a caller cursor",
          ),
        );
      },
    },
  ],
});

export const p3 = defineCriterion({
  id: "ts-sdk/P3",
  area: "ts-sdk",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.octokitPaginate("src/iterator.ts", 36, 'Link: <...>; rel="next" parsing'),
    ref.aws("clients/client-dynamodb/src/pagination/ScanPaginator.ts", 13, "paginator config by token names"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return listOf(ctx) ? true : { na: "the API has no pageable list operation" };
  },
  async run(ctx) {
    const list = listOf(ctx)!;
    const binding = tsBinding(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${list.opKey}`);
    const args = pagedArgs(list, PER_PAGE);
    const script = { steps: list.pagesScript!(PAGES, PER_PAGE) };
    const extra = Object.fromEntries(SIBLING_PAGERS.map((name) => [`sibling:${name}`, { kind: "ts" as const, path: [...binding.path.slice(0, -1), name], args: binding.args }]));
    const bindings = { ...Object.fromEntries((ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.ts ? [[row.key, row.ts]] : []))), ...extra };
    const worker = await ctx.worker("ts", { bindings });
    const loaded = await worker.load((ctx as OwnedRunContext).loadSpec("ts", { bindings }));
    const evidence: EvidenceRef[] = [];

    // The SDK's own walker: list() when it iterates, else a sibling auto-pager.
    let walker = list.opKey;
    let walked = await worker.call(walker, args, "iterate", { script, limit: 100 });
    if (walked.outcome.kind !== "value") {
      for (const name of SIBLING_PAGERS) {
        const key = `sibling:${name}`;
        if (loaded.missing.includes(key)) continue;
        const attempt = await worker.call(key, args, "iterate", { script, limit: 100 });
        if (attempt.outcome.kind === "value") {
          walker = key;
          walked = attempt;
          break;
        }
      }
    }
    const items = walked.outcome.kind === "value" ? (walked.outcome.items ?? []).length : 0;
    evidence.push({ kind: "wire", summary: `${walker === list.opKey ? "for await over list()" : walker.replace("sibling:", "")}: ${items} of ${PAGES * PER_PAGE} items over ${walked.wire.map(describeRequest).join(" | ")} (style ${list.pagination?.style}${list.pagination?.cursorPath ? "" : list.pagination?.style === "cursor" ? ", after the last id" : ""})` });
    if (items !== PAGES * PER_PAGE) return ctx.fail(`the ${list.pagination?.style} pagination of this API does not walk: ${items} of ${PAGES * PER_PAGE} items`, evidence);

    const gaps: string[] = [];
    const limitParam = list.pagination?.limitParam;
    const carried = (name: string, value: string) => walked.wire.every((exchange) => queryParams(exchange).get(name) === value);
    if (limitParam && !carried(limitParam, String(PER_PAGE))) gaps.push(`the page size ${limitParam}=${PER_PAGE} is not sent on every page`);
    for (const [name, value] of Object.entries(list.args.query)) if (!carried(name, String(value))) gaps.push(`the filter ${name} is not sent on every page`);

    const repeated = repeatScript(list, PER_PAGE);
    let unguarded = false;
    if (repeated) {
      const loop = await worker.call(walker, args, "iterate", { script: repeated, limit: 100 });
      evidence.push({ kind: "wire", summary: `the same page forever: ${loop.wire.length} requests, ${loop.outcome.kind === "error" ? `${loop.outcome.error.className}: ${loop.outcome.error.message.slice(0, 80)}` : `${loop.outcome.items?.length ?? 0} items`}` });
      unguarded = loop.wire.length > 3;
      if (unguarded) gaps.push(`a repeated page is fetched ${loop.wire.length} times`);
    } else gaps.push("the loop guard could not be checked for this style");
    if (unguarded && limitParam && !carried(limitParam, String(PER_PAGE))) return ctx.fail(`the walk drops the page size and never stops on a repeated page`, evidence);
    if (gaps.length) return ctx.partial(`the ${list.pagination?.style} style walks every page; ${gaps.join("; ")} (other styles, such as Link headers, are judged on APIs that use them)`, evidence);
    return ctx.pass(`the ${list.pagination?.style} style walks every page with the page size and filters on each request, and a repeated page stops the walk`, evidence);
  },
  redFixtures: [
    {
      id: "page-size-dropped-no-guard",
      describe: "later pages drop the page size and the walk loses its repeat guards",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/pagination.mjs", "return { ...request, params: { ...request.params, [slot.name]: value } };", "return { ...request, params: { [slot.name]: value } };", "later pages drop the query"),
          replaceInFile("dist/sdk/core/pagination.mjs", '        if (!next.done && "edit" in next && requestKey(applyEdit(request, next.edit)) === requestKey(request))\n            next = { done: true };\n', "", "no repeated-page guard"),
        );
      },
    },
  ],
});

const COLLECTORS = ["listAll", "toArray", "all", "collect", "collectAll", "autoPagingToArray"];

export const p4 = defineCriterion({
  id: "ts-sdk/P4",
  area: "ts-sdk",
  // v2: the type check imports the client as its declarations export it (clientImport).
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("src/autoPagination.ts", 490, "autoPagingToArray requires limit and caps at 10,000"),
    ref.azure("docs/typescript/design.md", 505, "general-pagination-support-toArray is a MUST NOT"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return listOf(ctx) ? true : { na: "the API has no pageable list operation" };
  },
  async run(ctx) {
    const list = listOf(ctx)!;
    const binding = tsBinding(ctx.subject, list.opKey);
    const pkg = tsPackage(ctx.subject);
    if (!binding || !pkg) return ctx.unknown(`no TypeScript binding or package for ${list.opKey}`);
    const args = pagedArgs(list, PER_PAGE);
    const script = { steps: list.pagesScript!(PAGES, PER_PAGE) };
    const worker = await tsWorker(ctx, { probes: { "probe:collect": { binding, helpers: COLLECTORS } } });
    const { report, failure } = await tsProbe(worker, "probe:collect", args, { script });
    if (!report) return ctx.unknown(`the probe did not run: ${failure}`);
    const helpers = report.helpers ?? {};
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `collect helpers: ${Object.entries(helpers).map(([name, outcome]) => `${name}() ${outcome.ok ? `returned ${outcome.count ?? "?"} rows` : `threw ${outcome.name}`}`).join(", ") || "none"}` }];
    if (Object.keys(helpers).length === 0) return ctx.pass("no collect-all helper exists; callers iterate", evidence);
    const unbounded = Object.entries(helpers).filter(([, outcome]) => outcome.ok && outcome.count === PAGES * PER_PAGE).map(([name]) => name);
    if (unbounded.length) return ctx.fail(`${unbounded.join(", ")} collect every row with no limit (${PAGES * PER_PAGE} rows over ${PAGES} pages)`, evidence);

    // Runtime refuses without a limit; the types should refuse too.
    const owner = binding.path.slice(0, -1).map((part) => `[${JSON.stringify(part)}]`).join("");
    const calls = Object.keys(helpers)
      .filter((name) => !name.startsWith("list()."))
      .map((name) => `  // @ts-expect-error a limit is required\n  void client${owner}[${JSON.stringify(name)}]();`);
    if (calls.length) {
      const imported = await clientImport(ctx.scratch, ctx.subject);
      if (!imported) return ctx.unknown(`the client class ${pkg.clientExport} cannot be imported from the declarations`, evidence);
      const consumer = [imported.line, "declare const client: InstanceType<typeof Client>;", "export function check(): void {", ...calls, "}", ""].join("\n");
      const checked = await tscCheck(ctx.scratch, consumer);
      if (!checked.ran) return ctx.unknown(checked.output, evidence);
      const unused = checked.errors.filter((error) => /TS2578/.test(error.message));
      evidence.push({ kind: "typecheck", summary: `tsc: ${unused.length} helpers accept a call with no limit` });
      if (unused.length) return ctx.partial("the collect helpers refuse at runtime without a limit, but their types accept a call with none", evidence);
    }
    return ctx.pass("every collect helper requires a limit, at runtime and in its types", evidence);
  },
  redFixtures: [
    {
      id: "unbounded-to-array",
      describe: "toArray() on the list promise collects every row when no limit is given",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile(
            "dist/sdk/core/pagination.mjs",
            '        if (!Number.isInteger(options.limit) || options.limit < 0)\n            throw new ValidationError({ message: "toArray needs a non-negative integer limit" });',
            "        options = { limit: Infinity, ...options };",
            "an unbounded toArray()",
          ),
        );
      },
    },
  ],
});
