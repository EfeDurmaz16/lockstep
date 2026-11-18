// py-sdk pagination rows (wire): P1 (buyer-first) list() returns a page object that walks every item
// across pages, lazily, sync and async; P2 page-level control (has_next_page, next_page, page
// iteration, resume from a cursor, max_items) and a loop guard that stops or raises an SDK error; P3 a
// paged item has the same type as get() returns, at runtime and to pyright. Scripted pages on the
// recording server, the SDK's own iteration through the probe adapter.
import { join } from "node:path";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, writeFile } from "../../core/mutation.js";
import { readIr, roleWhere } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { describeRequest } from "../../core/wire.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { continuationValue, pagedArgs, pyBinding, pyKwargsSource, pyPackage, pyWorker, readText, repeatScript, revealedTypes, runProbe, runPyright, type PyBinding, type PyProbe } from "./support.js";

const PAGES = 3;
const PER_PAGE = 2;

function listOf(ctx: Pick<RunContext, "role">) {
  const list = ctx.role("list");
  return list?.pagesScript ? list : undefined;
}

/** The list binding without its separate pager, so the host iterates what list() itself returns. */
function plainList(binding: PyBinding): PyBinding {
  const { pager: _pager, ...rest } = binding;
  void _pager;
  return rest;
}

export const p1 = defineCriterion({
  id: "py-sdk/P1",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/resources/batches.py", 184, "list() -> SyncCursorPage[Batch]"),
    ref.openai("src/openai/pagination.py", 71, "the page iterates every item across pages"),
    ref.stripe("stripe/_list_object.py", 119, "auto_paging_iter"),
    ref.azureGuide("docs/python/design.md", 384, "python-response-paged-protocol"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return listOf(ctx) ? true : { na: "the API has no pageable list operation" };
  },
  async run(ctx) {
    const list = listOf(ctx)!;
    const binding = pyBinding(ctx, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${list.opKey}`);
    const args = pagedArgs(list, PER_PAGE);
    const script = { steps: list.pagesScript!(PAGES, PER_PAGE) };
    const total = PAGES * PER_PAGE;
    const probes: Record<string, PyProbe> = {
      "probe:walk": { kind: "call", binding: plainList(binding), iterate: 100 },
      "probe:first": { kind: "call", binding: plainList(binding), iterate: 1 },
      ...(binding.pager ? { "probe:sibling": { kind: "call", binding, path: binding.pager.path, ...(binding.pager.queryArg ? { queryArg: binding.pager.queryArg } : {}), iterate: 100 } } : {}),
    };
    const worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const evidence: EvidenceRef[] = [];

    const walk = await runProbe(worker, "probe:walk", args, { script });
    if (!walk.report) return ctx.unknown(`the probe did not run: ${walk.failure}`);
    const items = walk.report.items ?? [];
    evidence.push({ kind: "wire", summary: `for item in list(): ${walk.report.iterable === false ? `not iterable (${walk.report.notIterable})` : walk.report.ok ? `${items.length} of ${total} items` : `${walk.report.name}: ${String(walk.report.str).slice(0, 100)}`} over ${walk.wire.length} requests (${walk.wire.map(describeRequest).join(" | ")})` });
    const walks = walk.report.ok && walk.report.iterable !== false && items.length === total && walk.wire.length === PAGES;
    if (!walks) {
      let sibling = "";
      if (probes["probe:sibling"]) {
        const other = await runProbe(worker, "probe:sibling", args, { script });
        const got = other.report?.items?.length ?? 0;
        evidence.push({ kind: "wire", summary: `the separate ${binding.pager!.path.join(".")}(): ${got} of ${total} items over ${other.wire.length} requests` });
        if (got === total) sibling = `; a separate ${binding.pager!.path.join(".")}() walks every page, but list() is the line users type`;
      }
      const why = walk.report.iterable === false ? `list() returns ${walk.report.type}, ${walk.report.notIterable}` : `iterating list() gives ${items.length} of ${total} items over ${walk.wire.length} requests`;
      return ctx.fail(`${why}${sibling}`, evidence);
    }

    const gaps: string[] = [];
    const first = await runProbe(worker, "probe:first", args, { script });
    evidence.push({ kind: "wire", summary: `stop after 1 item: ${first.wire.length} requests` });
    if (first.wire.length !== 1) gaps.push(`yielding one item fetches ${first.wire.length} pages`);
    if (ctx.has("python-async")) {
      const asyncWalk = await runProbe(worker, "probe:walk", args, { script, variant: "async" });
      const got = asyncWalk.report?.items?.length ?? 0;
      evidence.push({ kind: "wire", summary: `async for item in list(): ${asyncWalk.report?.iterable === false ? `not iterable (${asyncWalk.report.notIterable})` : `${got} of ${total} items`} over ${asyncWalk.wire.length} requests` });
      if (got !== total) gaps.push("async for over the async client's list() does not walk every page");
    }
    if (gaps.length) return ctx.partial(`for item in list() walks ${PAGES} pages; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`for item in list() and async for walk ${PAGES} pages, one request per page as consumed`, evidence);
  },
  redFixtures: [
    {
      id: "list-is-a-dict",
      describe: "list() returns a plain dict of one page",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const init = readText(join(base.root, "src/harbor/__init__.py")) ?? "";
        const patch = [
          "",
          "# bench red fixture: list() returns one plain page dict",
          "def _bench_list_is_a_dict():",
          "    import importlib as _il, inspect as _insp, pkgutil as _pu",
          "    _res = _il.import_module(__name__ + '.resources')",
          "    for _info in _pu.iter_modules(_res.__path__):",
          "        _mod = _il.import_module(_res.__name__ + '.' + _info.name)",
          "        for _name, _cls in list(vars(_mod).items()):",
          "            _f = vars(_cls).get('list') if isinstance(_cls, type) else None",
          "            if _f is None or _name.startswith('_'):",
          "                continue",
          "            if _insp.iscoroutinefunction(_f):",
          "                async def _alist(self, *a, **k):",
          "                    return {'data': [], 'next_cursor': None}",
          "                setattr(_cls, 'list', _alist)",
          "            else:",
          "                setattr(_cls, 'list', lambda self, *a, **k: {'data': [], 'next_cursor': None})",
          "_bench_list_is_a_dict()",
          "",
        ].join("\n");
        return fx.mutate(base, writeFile("src/harbor/__init__.py", init + patch, "list() returns a plain dict"));
      },
    },
  ],
});

const MEMBERS = {
  hasNext: ["has_next_page", "has_more"],
  next: ["next_page", "get_next_page"],
  pages: ["iter_pages", "by_page", "pages", "auto_paging_iter"],
};
const BUILTIN = new Set(["RuntimeError", "Exception", "ValueError", "StopIteration", "RecursionError", "KeyError", "TypeError"]);

export const p2 = defineCriterion({
  id: "py-sdk/P2",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.gcloud("packages/google-cloud-secret-manager/google/cloud/secretmanager_v1/services/secret_manager_service/pagers.py", 100, "pages"),
    ref.azurePython("sdk/core/azure-core/azure/core/paging.py", 109, "by_page(continuation_token=...)"),
    ref.botocore("botocore/paginate.py", 327, "raises on a repeated token"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return listOf(ctx) ? true : { na: "the API has no pageable list operation" };
  },
  async run(ctx) {
    const list = listOf(ctx)!;
    const binding = pyBinding(ctx, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no python binding for ${list.opKey}`);
    const args = pagedArgs(list, PER_PAGE);
    const script = { steps: list.pagesScript!(PAGES, PER_PAGE) };
    const pagerPath = binding.pager?.path;
    const probes: Record<string, PyProbe> = {
      "probe:page": { kind: "call", binding: plainList(binding), pageApi: true },
      "probe:list-walk": { kind: "call", binding: plainList(binding), iterate: 100 },
      "probe:list-sig": { kind: "signature", path: binding.path },
      ...(pagerPath
        ? {
            "probe:pager-walk": { kind: "call", binding, path: pagerPath, ...(binding.pager!.queryArg ? { queryArg: binding.pager!.queryArg } : {}), iterate: 100 },
            "probe:pager-sig": { kind: "signature", path: pagerPath },
          }
        : {}),
    };
    const worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const evidence: EvidenceRef[] = [];

    // Page API on the first page.
    const page = await runProbe(worker, "probe:page", args, { script });
    if (!page.report?.ok) return ctx.unknown(`the first page did not load: ${page.failure ?? `${page.report?.name}: ${page.report?.str}`}`);
    const flags = page.report.pageApi ?? {};
    const hasAny = (names: string[]) => names.find((name) => flags[name]);
    const api = { hasNext: hasAny(MEMBERS.hasNext), next: hasAny(MEMBERS.next), pages: hasAny(MEMBERS.pages) };
    evidence.push({ kind: "result", summary: `list() returns ${page.report.type}: has_next ${api.hasNext ?? "absent"}, next ${api.next ?? "absent"}, page walk ${api.pages ?? "absent"}` });

    // Resume: ask for page 2 by its continuation value, through list() or else the pager.
    const token = continuationValue(list, 1, PER_PAGE);
    const param = list.pagination?.param;
    let resume = false;
    if (token && param) {
      const resumeArgs = { ...args, query: { ...args.query, [param]: token } };
      const viaList = await runProbe(worker, "probe:page", resumeArgs, { script });
      resume = Boolean(viaList.report?.ok) && JSON.stringify(viaList.report?.value ?? null).includes("item-1-0") && !JSON.stringify(viaList.report?.value ?? null).includes("item-0-0");
      let how = `list(${param}=...)`;
      if (!resume && probes["probe:pager-walk"]) {
        const viaPager = await runProbe(worker, "probe:pager-walk", resumeArgs, { script });
        const first = JSON.stringify(viaPager.report?.items?.[0] ?? null);
        resume = Boolean(viaPager.report?.ok) && first.includes("item-1-0");
        how = `${pagerPath!.join(".")}(${binding.pager?.queryArg ?? ""}={${param}: ...})`;
      }
      evidence.push({ kind: "wire", summary: `resume from ${param}=${token} through ${how}: ${resume ? "page 2 first" : "not resumed"}` });
    }

    // max_items on the walker.
    const sigs = [await runProbe(worker, "probe:list-sig", args), ...(probes["probe:pager-sig"] ? [await runProbe(worker, "probe:pager-sig", args)] : [])];
    const maxItems = sigs.some((sig) => ((sig.report?.params as Array<{ name: string }> | undefined) ?? []).some((parameter) => /^(max_items|limit_items|max_results|total)$/.test(parameter.name)));
    evidence.push({ kind: "result", summary: `a max_items cap ${maxItems ? "exists" : "does not exist"} on the list or pager` });

    // Loop guard: every page is the same and says another follows.
    const repeated = repeatScript(list, PER_PAGE);
    let guard: "error" | "stop" | "none" | "unknown" = "unknown";
    let guardNote = "no repeat script for this pagination style";
    if (repeated) {
      const walkKey = (await runProbe(worker, "probe:list-walk", args, { script })).report?.iterable === false && probes["probe:pager-walk"] ? "probe:pager-walk" : "probe:list-walk";
      const loop = await runProbe(worker, walkKey, args, { script: repeated });
      const requests = loop.wire.length;
      const sdkError = loop.report && !loop.report.ok && !BUILTIN.has(loop.report.name ?? "") && (loop.report.mroModules ?? []).some((module) => module.split(".")[0] === pyPackage(ctx.subject)?.module.split(".")[0]);
      if (loop.report && !loop.report.ok) guard = sdkError ? "error" : requests <= 3 ? "stop" : "none";
      else guard = requests <= 3 ? "stop" : "none";
      guardNote = `the same page forever: ${requests} requests, ${loop.report?.ok ? `${loop.report.items?.length ?? 0} items` : `${loop.report?.name}: ${String(loop.report?.str).slice(0, 100)}`}`;
      if (loop.report && !loop.report.ok && !sdkError && requests <= 3) guardNote += " (a plain built-in error, not an SDK error)";
    }
    evidence.push({ kind: "wire", summary: guardNote });

    const plainGuard = guard === "stop" && guardNote.includes("built-in");
    if (guard === "none" && !resume) return ctx.fail("a repeated page loops without a guard and a walk cannot resume from a stored cursor", evidence);
    const gaps: string[] = [];
    if (!api.hasNext || !api.next || !api.pages) gaps.push(`no page object API (${["has_next_page", "next_page", "page iteration"].filter((_, index) => ![api.hasNext, api.next, api.pages][index]).join(", ")} missing)`);
    if (!resume) gaps.push("a walk cannot resume from a stored cursor");
    if (!maxItems) gaps.push("no max_items cap");
    if (guard === "none") gaps.push("a repeated page loops without a guard");
    if (plainGuard) gaps.push("the loop guard raises a built-in error, not an SDK error");
    if (guard === "unknown") gaps.push("the loop guard could not be checked");
    if (gaps.length) return ctx.partial(`${[resume ? "resume works" : "", guard === "error" || guard === "stop" ? "a repeated page stops the walk" : ""].filter(Boolean).join(" and ") || "some page control"}; ${gaps.join("; ")}`, evidence);
    return ctx.pass("page object with has_next_page, next_page and page iteration; resume from a cursor; max_items; a repeated page stops the walk", evidence);
  },
  redFixtures: [
    {
      id: "no-guard-no-resume",
      describe: "list() and the pager drop a starting cursor, and the pager loses its repeat guards",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("src/harbor/resources/orders.py", 'if not isinstance(cursor, _NotGiven): _query["cursor"] = cursor', "pass", "list() never sends the cursor"),
          replaceInFile("src/harbor/resources/orders.py", 'raise PaginationError("pagination made no progress: repeated page")', "pass", "no repeated-page guard"),
          replaceInFile("src/harbor/resources/orders.py", "if cursor_key in seen_cursors:\n                break", "if False:\n                break", "no repeated-cursor guard"),
          replaceInFile("src/harbor/resources/orders.py", "q: dict[str, Any] = dict(query or {})", 'q: dict[str, Any] = {k: v for k, v in dict(query or {}).items() if k != "cursor"}', "the pager ignores a starting cursor"),
        );
      },
    },
  ],
});

const pathOf = (opKey: string): string => opKey.split(" ")[1]?.split("#")[0] ?? "";
const holes = (path: string): number => (path.match(/\{[^}]+\}/g) ?? []).length;
/** A get that reads one item of the collection at listPath. */
const itemGet = (listPath: string) => (opKey: string, op: { method: string; kind?: string; pathParams: unknown[] }): boolean =>
  op.method === "get" && op.kind !== "list" && pathOf(opKey).startsWith(`${listPath}/`) && op.pathParams.length === holes(listPath) + 1;

/**
 * A pageable list and a get of one item of that same collection (policy rule 6): the list role when
 * it has such a get, else the first pageable list that does.
 */
function listWithGet(ctx: Pick<RunContext, "role" | "subject">) {
  const ir = readIr(ctx.subject.root);
  const ops = ir?.resources.flatMap((resource) => resource.operations) ?? [];
  const hasGet = (listPath: string): boolean => ops.some((op) => itemGet(listPath)(`${op.method.toUpperCase()} ${op.path}`, op));
  const list = roleWhere(ctx, "list", (opKey, op) => op.kind === "list" && op.method === "get" && Boolean(op.pagination) && hasGet(pathOf(opKey)));
  return list?.pagesScript ? list : undefined;
}

/** The get role when it reads one item of the list's collection, else such a get (policy rule 6). */
function getOf(ctx: Pick<RunContext, "role" | "subject">, listKey: string) {
  return roleWhere(ctx, "get", itemGet(pathOf(listKey)));
}

export const p3 = defineCriterion({
  id: "py-sdk/P3",
  area: "py-sdk",
  // v2: picks a pageable list with a get of its own items (roleWhere) instead of not-applicable when the list and get roles are on different resources.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/resources/batches.py", 184, "SyncCursorPage[Batch] yields Batch, the type retrieve() returns")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    const list = listWithGet(ctx);
    const get = list ? getOf(ctx, list.opKey) : undefined;
    if (!list || !get) return { na: "the API has no pageable list and get of one resource" };
    const listPath = list.opKey.split(" ")[1]?.split("#")[0] ?? "";
    const getPath = get.opKey.split(" ")[1] ?? "";
    return getPath.startsWith(`${listPath}/`) ? true : { na: "no get operation sits under the pageable list's collection" };
  },
  async run(ctx) {
    const list = listWithGet(ctx)!;
    const get = getOf(ctx, list.opKey)!;
    const listBinding = pyBinding(ctx, list.opKey);
    const getBinding = pyBinding(ctx, get.opKey);
    const pkg = pyPackage(ctx.subject);
    if (!listBinding || !getBinding || !pkg) return ctx.unknown("no python bindings for the list and get roles");
    const args = pagedArgs(list, PER_PAGE);
    const script = { steps: list.pagesScript!(PAGES, PER_PAGE) };
    const probes: Record<string, PyProbe> = {
      "probe:get": { kind: "call", binding: getBinding },
      "probe:list-walk": { kind: "call", binding: plainList(listBinding), iterate: 1 },
      ...(listBinding.pager ? { "probe:pager-walk": { kind: "call", binding: listBinding, path: listBinding.pager.path, ...(listBinding.pager.queryArg ? { queryArg: listBinding.pager.queryArg } : {}), iterate: 1 } } : {}),
    };
    const worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const evidence: EvidenceRef[] = [];
    const got = await runProbe(worker, "probe:get", get.args, { script: { steps: [{ match: get.match, respond: [get.ok()] }] } });
    if (!got.report?.ok) return ctx.unknown(`get did not return: ${got.failure ?? got.report?.str}`);
    let walker: string[] | undefined = listBinding.path;
    let walked = await runProbe(worker, "probe:list-walk", args, { script });
    if (walked.report?.iterable === false && probes["probe:pager-walk"]) {
      walker = listBinding.pager!.path;
      walked = await runProbe(worker, "probe:pager-walk", args, { script });
    }
    const itemType = walked.report?.itemTypes?.[0];
    if (!itemType) return ctx.unknown(`no paged item to compare: ${walked.failure ?? walked.report?.notIterable ?? walked.report?.str}`);
    evidence.push({ kind: "result", summary: `runtime: a paged item from ${walker.join(".")}() is ${itemType}; get() returns ${got.report.type}` });
    if (itemType !== got.report.type) return ctx.fail(`a paged item is ${itemType} but get() returns ${got.report.type}`, evidence);

    const kwargs = pyKwargsSource(getBinding, get.args);
    if (!pkg.clientClass || kwargs === undefined) return ctx.unknown("the type-check consumer could not be written", evidence);
    const walkCall = `client.${walker.join(".")}()`;
    const credential = Object.keys((ctx as OwnedRunContext).loadSpec("python").credentials ?? {})[0] ?? "api_key";
    const consumer = [
      `from ${pkg.module} import ${pkg.clientClass}`,
      "",
      `client = ${pkg.clientClass}(${credential}="k")`,
      `for item in ${walkCall}:`,
      "    reveal_type(item)",
      "    break",
      `got = client.${getBinding.path.join(".")}(${kwargs})`,
      "reveal_type(got)",
      "",
    ].join("\n");
    const checked = await runPyright(ctx, pkg, ["--outputjson", "p3_consumer.py"], { "p3_consumer.py": consumer });
    if (!checked.ran) return ctx.unknown(`pyright did not run: ${checked.why}`, evidence);
    const revealed = revealedTypes(checked);
    evidence.push({ kind: "typecheck", summary: `pyright: item is ${revealed.item ?? "?"}, get() is ${revealed.got ?? "?"}` });
    if (!revealed.item || !revealed.got) return ctx.unknown("pyright revealed no types", evidence);
    if (revealed.item !== revealed.got) return ctx.fail(`same class at runtime (${itemType}), but pyright types a paged item as ${revealed.item} and get() as ${revealed.got}`, evidence);
    return ctx.pass(`a paged item and get() are both ${itemType} at runtime and ${revealed.got} to pyright`, evidence);
  },
  redFixtures: [
    {
      id: "pager-yields-strings",
      describe: "the pager yields each item's JSON text instead of the item",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/resources/orders.py", "            yield from rows\n", "            yield from [__import__('json').dumps(row) for row in rows]\n", "the pager yields JSON text"));
      },
    },
  ],
});
