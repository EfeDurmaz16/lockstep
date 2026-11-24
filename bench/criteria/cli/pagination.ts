// cli pagination rows (wire). Three scripted pages of two rows in the API's own envelope. PAG-1
// (buyer-first): --limit N is a total across pages with no over-fetch, --all walks every page, and when
// more exists the JSON carries `next` and the human output prints the next-page command. PAG-2: when a
// later page fails the CLI exits non-zero, reports the rows it fetched and never claims a complete
// result; a continuation token is bound to the filters it was made with.
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { argvFor, boundSpecOps, cliBindingFor, cliTarget, hasCli, jsonArgs, jsonDocuments, jsonError, pageSteps, rejectsOption, rowsOf, runCli, stripAnsi, ttyRunner } from "./support.js";

const PAGES = 3;
const PER_PAGE = 2;
/** The page-size query parameter of a list the API pages by page number. */
const PAGE_SIZE_PARAM = /^(per_page|perPage|page_size|pageSize|per-page|page-size)$/;
const PAGE_NUMBERED_TRIED = 12;

function pageable(ctx: ApplyContext): true | { na: string } {
  if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
  return ctx.role("list")?.pagesScript ? true : { na: "the API has no pageable list operation" };
}

function base(ctx: RunContext): string[] {
  const list = ctx.role("list")!;
  const binding = cliBindingFor(ctx.subject, list.opKey)!;
  const limitWire = list.pagination?.limitParam;
  // The API's page size goes through its own flag (when the CLI maps one) so each page holds PER_PAGE
  // rows; not when that flag is --limit itself (gh), which the row sets as the total.
  const pageSize = limitWire && binding.flags[limitWire] && binding.flags[limitWire] !== "--limit" ? [binding.flags[limitWire]!, String(PER_PAGE)] : [];
  return [...argvFor(binding, { ...list.args, query: Object.fromEntries(Object.entries(list.args.query).filter(([key]) => key !== limitWire)) }), ...pageSize];
}

function nextOf(doc: unknown): unknown {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return undefined;
  const record = doc as Record<string, unknown>;
  if (record.next !== undefined && record.next !== null) return record.next;
  const pagination = record.pagination as Record<string, unknown> | undefined;
  return pagination?.next ?? undefined;
}

// v2: pages come in the API's own paging (Link headers for GitHub-style lists, ids in their own type);
// --json is the command's own JSON form; the page-size flag is not doubled when it is --limit itself;
// a missing --all is read from the CLI's refusal.
// v3: the lists the API pages by page number are tried too. v2 judged the one list role; on a large
// API the CLI can page that list and still refuse --limit on most of the others (the regrade's FAIL on
// the GitHub kit: 203 lists that take page and per_page answer "--limit works only on paged lists",
// grade-cli.md:118). Up to twelve other GET commands whose spec operation takes both a page and a
// page-size query parameter (spread evenly over the manifest) are run with --limit 5; a refusal that sends nothing and names --limit
// fails the row, as a failing --limit on the list role already did.
export const pag1 = defineCriterion({
  id: "cli/PAG-1",
  area: "cli",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/issue/list/list.go", 113, "--limit default 30"), ref.vercel("packages/cli/src/util/get-pagination-opts.ts", 1, "--limit total, --next opaque cursor")],
  applies: pageable,
  async run(ctx) {
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    const serverUrl = (await ctx.server()).url;
    const script = () => ({ steps: pageSteps(list, PAGES, PER_PAGE, serverUrl) ?? [] });
    const evidence: EvidenceRef[] = [];
    const json = (await jsonArgs(ctx, base(ctx), script())).args;
    const limited = await runCli(ctx, [...base(ctx), "--limit", "5", ...json], { script: script() });
    const limitedDoc = jsonDocuments(limited.stdout)[0];
    const limitedRows = rowsOf(limitedDoc)?.length ?? 0;
    evidence.push({ kind: "wire", summary: `--limit 5: exit ${limited.exit}, ${limitedRows} rows over ${limited.wire.length} requests` });
    if (limited.exit !== 0) return ctx.fail(`--limit 5 exits ${limited.exit}: ${limited.stderr.slice(0, 160)}`, evidence);
    if (limitedRows !== 5) return ctx.fail(`--limit 5 returned ${limitedRows} rows over ${limited.wire.length} requests; the CLI does not page to a total`, evidence);
    // Other lists the API pages by page number must take --limit as well.
    const numbered = boundSpecOps(ctx).filter((row) => row.key !== list.opKey && row.op.method === "GET" && row.op.params.some((param) => param.in === "query" && param.name === "page") && row.op.params.some((param) => param.in === "query" && PAGE_SIZE_PARAM.test(param.name)));
    const refused: string[] = [];
    let refusal = "";
    // At most PAGE_NUMBERED_TRIED of them, evenly spread over the manifest's order.
    const tried = numbered.length <= PAGE_NUMBERED_TRIED ? numbered : Array.from({ length: PAGE_NUMBERED_TRIED }, (_, index) => numbered[Math.floor((index * numbered.length) / PAGE_NUMBERED_TRIED)]!);
    for (const row of tried) {
      const run = await runCli(ctx, [...row.binding.argv, ...row.binding.positionals.map((name) => `${name}_1`), "--limit", "5"], { script: { steps: [], fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: [] } } } });
      if (run.exit !== 0 && run.wire.length === 0 && run.stderr.includes("--limit")) {
        refused.push(row.binding.argv.join(" "));
        refusal ||= run.stderr.trim().split("\n")[0]!.slice(0, 140);
      }
    }
    if (numbered.length) evidence.push({ kind: "exit", summary: `${numbered.length} other lists take page and a page size in the spec; --limit 5 tried on ${tried.length}: refused on ${refused.slice(0, 4).join(", ") || "none"}${refused.length > 4 ? ` and ${refused.length - 4} more` : ""}` });
    if (refused.length) return ctx.fail(`--limit pages ${binding.argv.join(" ")}, but it is refused on ${refused.length} of ${tried.length} other lists the API pages by page number (${refused[0]}: ${refusal})`, evidence);
    const all = await runCli(ctx, [...base(ctx), "--all", ...json], { script: script() });
    const allRows = rowsOf(jsonDocuments(all.stdout)[0])?.length ?? 0;
    evidence.push({ kind: "wire", summary: `--all: exit ${all.exit}, ${allRows} rows over ${all.wire.length} requests` });
    if (rejectsOption(all, "--all")) return ctx.fail(`--limit 5 gives 5 rows over ${limited.wire.length} requests, but there is no --all`, evidence);
    if (all.exit !== 0 || allRows !== PAGES * PER_PAGE) return ctx.fail(`--all returned ${allRows} of ${PAGES * PER_PAGE} rows (exit ${all.exit})`, evidence);
    const gaps: string[] = [];
    if (limited.wire.length > Math.ceil(5 / PER_PAGE)) gaps.push(`--limit 5 over-fetched (${limited.wire.length} requests)`);
    const short = await runCli(ctx, [...base(ctx), "--limit", "3", ...json], { script: script() });
    const shortDoc = jsonDocuments(short.stdout)[0];
    evidence.push({ kind: "text", summary: `--limit 3 with more rows left: ${JSON.stringify(short.stdout.slice(0, 160))}` });
    if (nextOf(shortDoc) === undefined) gaps.push("when more rows exist the JSON carries no next token");
    if (ttyRunner()) {
      const target = cliTarget(ctx)!;
      const human = await runCli(ctx, [...base(ctx), "--limit", "3"], { script: script(), tty: true, env: { TERM: "dumb", NO_COLOR: "1" } });
      const text = stripAnsi(human.stdout);
      const hint = text.split("\n").find((line) => line.includes(`${target.bin} `) && /--(next|cursor|after|page|starting-after|offset)\b/.test(line));
      evidence.push({ kind: "text", summary: `human --limit 3: ${hint ? `next-page command "${hint.trim().slice(0, 120)}"` : "no next-page command"}` });
      if (!hint) gaps.push("the human output prints no next-page command");
    }
    if (gaps.length) return ctx.partial(`--limit 5 gives 5 rows and --all gives ${allRows}, but ${gaps.join("; ")}`, evidence);
    return ctx.pass(`--limit is a total across pages (${limited.wire.length} requests), --all walks every page, and the next page is named`, evidence);
  },
  redFixtures: [
    {
      id: "no-internal-paging",
      describe: "--limit and --all are passed to one request instead of walking pages",
      async build(fx) {
        const b = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(b, replaceInFile("bin/harbor.mjs", 'const walk = command.pager && (limit !== undefined || flagOn(parsed, "all"));', "const walk = false;", "never walk pages"));
      },
    },
  ],
});

// v2: pages in the API's own paging (as PAG-1 v2); the walk is --all, or --limit <every row> for a
// CLI with no --all (gh), so a failed page two is measured on any CLI that pages; --json is the
// command's own JSON form; a refused --next is read from the CLI's message.
export const pag2 = defineCriterion({
  id: "cli/PAG-2",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", 895, "incomplete results are never presented as complete")],
  applies: pageable,
  async run(ctx) {
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    const serverUrl = (await ctx.server()).url;
    const steps = pageSteps(list, PAGES, PER_PAGE, serverUrl) ?? [];
    // Page two (the step that matches its continuation) fails on every attempt.
    const failing = steps.map((step) => (step.id === "page-1" ? { ...step, respond: [list.error(500, { requestId: "req_bench_pag2" })] } : step));
    const evidence: EvidenceRef[] = [];
    const json = (await jsonArgs(ctx, base(ctx), { steps })).args;
    let walk = "--all";
    let run = await runCli(ctx, [...base(ctx), "--all", ...json], { script: { steps: failing } });
    if (rejectsOption(run, "--all")) {
      walk = `--limit ${PAGES * PER_PAGE}`;
      evidence.push({ kind: "text", summary: `no --all: the walk is ${walk}` });
      run = await runCli(ctx, [...base(ctx), "--limit", String(PAGES * PER_PAGE), ...json], { script: { steps: failing } });
    }
    const error = jsonError(run.stderr);
    const fetched = error?.rows_fetched ?? error?.rowsFetched ?? (error?.data as Record<string, unknown> | undefined)?.rowsFetched;
    const stdoutDoc = jsonDocuments(run.stdout)[0] as Record<string, unknown> | undefined;
    evidence.push({ kind: "wire", summary: `${walk} with page two failing: exit ${run.exit}, ${run.wire.length} requests, stdout ${JSON.stringify(run.stdout.slice(0, 100))}, error ${JSON.stringify(error)?.slice(0, 160)}` });
    if (run.exit === 0) return ctx.fail("a failed page two still exits 0", evidence);
    if (stdoutDoc && rowsOf(stdoutDoc) && stdoutDoc.complete !== false) return ctx.fail("the rows of page one are printed as a complete result", evidence);
    const gaps: string[] = [];
    if (fetched !== PER_PAGE) gaps.push(`the error does not report the ${PER_PAGE} rows fetched (got ${JSON.stringify(fetched)})`);
    // A continuation token must be bound to the filters it was made with.
    const short = await runCli(ctx, [...base(ctx), "--limit", "1", ...json], { script: { steps } });
    const token = nextOf(jsonDocuments(short.stdout)[0]);
    const filter = Object.entries(binding.flags).find(([wire]) => wire !== list.pagination?.param && wire !== list.pagination?.limitParam);
    if (token === undefined) gaps.push("there is no opaque continuation token to bind to the filters");
    else if (filter) {
      const conflicting = await runCli(ctx, [...base(ctx), "--next", String(token), filter[1], "bench-other-value", ...json], { script: { steps } });
      evidence.push({ kind: "wire", summary: `--next with a changed ${filter[1]}: exit ${conflicting.exit}, ${conflicting.wire.length} requests` });
      if (conflicting.exit !== 2 || conflicting.wire.length) gaps.push(`--next with a changed ${filter[1]} is not refused as a usage error`);
    }
    if (gaps.length) return ctx.partial(`a failed page exits ${run.exit} without claiming a complete result, but ${gaps.join("; ")}`, evidence);
    return ctx.pass(`a failed page exits ${run.exit} with the rows fetched, and the continuation is bound to its filters`, evidence);
  },
  redFixtures: [
    {
      id: "partial-as-complete",
      describe: "a failure on a later page is swallowed and the rows so far print as complete",
      async build(fx) {
        const b = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(b, replaceInFile("bin/harbor.mjs", "for await (const row of pager(client, input)) {", "for await (const row of (async function* (it) { try { yield* it; } catch { } })(pager(client, input))) {", "swallow a failed page"));
      },
    },
  ],
});

export const criteria = [pag1, pag2];
