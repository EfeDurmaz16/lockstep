// cli output rows. OUT-2 (buyer-first): on a terminal a list is a table and one object a key-value
// view; piped output is tab-separated with a header and no ANSI; NO_COLOR turns color off; times read
// as relative. Runs on a real pseudo-terminal. OUT-3 (buyer-first): --json gives one JSON document on
// every command, lists in one CLI-owned envelope {data, next}, --fields selects, and an empty list
// exits 0 with data: [].
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { argvFor, cliBindingFor, hasAnsi, hasCli, jsonArgs, jsonDocuments, pageIds, pageSteps, rejectsOption, rowsOf, runCli, runWithOptional, stripAnsi, ttyRunner } from "./support.js";

function itemKeys(role: RoleBinding): string[] {
  const item = role.item?.();
  return item && typeof item === "object" && !Array.isArray(item) ? Object.keys(item as Record<string, unknown>) : [];
}

function headerWords(keys: string[]): RegExp[] {
  return keys.map((key) => new RegExp(`\\b${key.replace(/[_-]+/g, "[ _-]?")}\\b`, "i"));
}

function listScript(list: RoleBinding, serverUrl: string, pages = 1, perPage = 2) {
  return { steps: list.pagesScript ? (pageSteps(list, pages, perPage, serverUrl) ?? []) : [{ match: list.match, respond: [list.ok()] }] };
}

function looksJson(text: string): boolean {
  const trimmed = text.trim();
  return /^[[{]/.test(trimmed) && jsonDocuments(trimmed).length > 0;
}

// v2: list pages keep the API's own id type (a numeric id stays a number, so a CLI that decodes its
// rows can print them), and the one-row-per-record check reads the ids the script sent. NO_COLOR is
// judged on color (SGR) sequences: a terminal query or a cursor code is not color. A header line names
// at least two fields and holds no row's id (v1 took any line with a field name, so a data row whose
// value contained "key" passed as the piped header).
export const out2 = defineCriterion({
  id: "cli/OUT-2",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("internal/tableprinter/table_printer.go", 24, "fuzzy time on a TTY, RFC 3339 when piped"), ref.heroku("src/lib/confirm-command.ts", undefined, "style guide: grep-able tables, one row per record")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    const list = ctx.role("list");
    if (!list) return { na: "the API has no list operation" };
    return itemKeys(list).length >= 2 ? true : { na: "the list's items have fewer than two fields to make columns from" };
  },
  async run(ctx: RunContext) {
    if (!ttyRunner()) return ctx.unknown("no pseudo-terminal runner (python3 with pty) on this machine");
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    const keys = itemKeys(list);
    const headers = headerWords(keys);
    const argv = argvFor(binding, list.args);
    const evidence: EvidenceRef[] = [];
    const serverUrl = (await ctx.server()).url;
    const tty = await runCli(ctx, argv, { script: listScript(list, serverUrl), tty: true, env: { TERM: "xterm-256color" } });
    const screen = stripAnsi(tty.stdout);
    evidence.push({ kind: "text", summary: `terminal: exit ${tty.exit}, first lines ${JSON.stringify(screen.trim().split("\n").slice(0, 3).join(" | ").slice(0, 200))}` });
    if (tty.exit !== 0 || !tty.wire.length) return ctx.unknown(`the list did not run on a terminal (exit ${tty.exit}, ${tty.wire.length} requests)`, evidence);
    if (looksJson(screen)) return ctx.fail("on a terminal the list prints JSON, not a table", evidence);
    const lines = screen.split("\n").filter((line) => line.trim());
    const rowIds = pageIds(listScript(list, serverUrl).steps, list);
    // A header names the fields and holds no row's id (a row whose values contain a field name is not a header).
    const isHeader = (line: string) => headers.filter((pattern) => pattern.test(line)).length >= 2 && !rowIds.some((id) => line.split(/\t|\s{2,}/).map((cell) => cell.trim()).includes(id));
    const headerLine = lines.find(isHeader);
    if (!headerLine) return ctx.fail(`on a terminal the list prints no table header naming its fields (${keys.slice(0, 4).join(", ")})`, evidence);
    const gaps: string[] = [];
    if (keys.includes("id") && !rowIds.every((id) => lines.some((line) => line.includes(id)))) gaps.push("the table does not show one row per record");
    const get = ctx.role("get");
    const getBinding = get ? cliBindingFor(ctx.subject, get.opKey) : undefined;
    if (get && getBinding) {
      const one = await runCli(ctx, argvFor(getBinding, get.args), { script: { steps: [{ match: get.match, respond: [get.ok()] }] }, tty: true, env: { TERM: "xterm-256color" } });
      const view = stripAnsi(one.stdout);
      evidence.push({ kind: "text", summary: `terminal get: ${JSON.stringify(view.trim().split("\n").slice(0, 3).join(" | ").slice(0, 160))}` });
      if (looksJson(view)) gaps.push("one object prints as JSON on a terminal, not a key-value view");
    }
    const color = await runCli(ctx, argv, { script: listScript(list, serverUrl), tty: true, env: { TERM: "xterm-256color", NO_COLOR: "1" } });
    // eslint-disable-next-line no-control-regex
    const colored = /\u001b\[[0-9;]*m/.test(color.stdout.replace(/\u001b\[0?m/g, ""));
    evidence.push({ kind: "text", summary: `NO_COLOR=1 on a terminal: color codes ${colored}, other escape codes ${hasAnsi(color.stdout)}` });
    if (colored) gaps.push("NO_COLOR=1 still prints color codes");
    const piped = await runCli(ctx, argv, { script: listScript(list, serverUrl) });
    const pipedFirst = piped.stdout.split("\n")[0] ?? "";
    evidence.push({ kind: "text", summary: `piped: ${JSON.stringify(piped.stdout.slice(0, 120))}` });
    if (hasAnsi(piped.stdout)) gaps.push("piped output carries escape codes");
    if (!(pipedFirst.includes("\t") && isHeader(pipedFirst))) gaps.push(looksJson(piped.stdout) ? "piped output is JSON, not tab-separated text with a header" : "piped output is not tab-separated text with a header");
    const item = list.item?.() as Record<string, unknown> | undefined;
    const hasTime = item && Object.values(item).some((value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value));
    if (hasTime && !/\b(ago|from now|just now|in \d+ \w+)\b/i.test(screen)) gaps.push("times are not shown relative on a terminal");
    if (gaps.length) return ctx.partial(`a table on a terminal, but ${gaps.join("; ")}`, evidence);
    return ctx.pass("a table on a terminal, a key-value view for one object, TSV with a header when piped, NO_COLOR honored, relative times", evidence);
  },
  redFixtures: [
    {
      id: "json-on-a-terminal",
      describe: "the CLI prints JSON on a terminal too",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'const mode = explicitMode ?? (process.stdout.isTTY ? "human" : "json");', 'const mode = explicitMode ?? "json";', "JSON on every stdout"));
      },
    },
  ],
});

// v2: --json is asked for in the command's own JSON form: a bare --json, or --json <fields> for a CLI
// whose --json takes the field list (gh, the rubric's own exemplar for --json). Field selection is
// --fields <f> or, for such a CLI, --json <f>. List pages keep the API's id type.
export const out3 = defineCriterion({
  id: "cli/OUT-3",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmdutil/json_flags.go", 44, "--json fields, --jq, --template"), ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "list shape with pagination.next; --fields on every JSON command")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("list") ? true : { na: "the API has no list operation" };
  },
  async run(ctx) {
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    const serverUrl = (await ctx.server()).url;
    const evidence: EvidenceRef[] = [];
    const gaps: string[] = [];
    const argv = argvFor(binding, list.args);
    const json = await jsonArgs(ctx, argv, listScript(list, serverUrl));
    const listed = await runCli(ctx, [...argv, ...json.args], { script: listScript(list, serverUrl) });
    const docs = jsonDocuments(listed.stdout);
    evidence.push({ kind: "text", summary: `list ${json.args.join(" ").slice(0, 60)}: exit ${listed.exit}, ${docs.length} JSON documents, ${JSON.stringify(listed.stdout.slice(0, 160))}` });
    if (listed.exit !== 0 || docs.length !== 1) return ctx.fail(`list --json does not print one JSON document (exit ${listed.exit}, ${docs.length} documents)`, evidence);
    const doc = docs[0];
    const rows = rowsOf(doc);
    if (!rows) return ctx.fail("list --json holds no row array", evidence);
    const envelope = doc && typeof doc === "object" && !Array.isArray(doc) && Array.isArray((doc as Record<string, unknown>).data) && "next" in (doc as Record<string, unknown>);
    if (!envelope) gaps.push(`the list is the API's own shape (${Array.isArray(doc) ? "a bare array" : `keys ${Object.keys(doc as object).join(", ")}`}), not a CLI envelope {data, next}`);
    const field = json.fields ? (json.fields.find((name) => name === "id") ?? json.fields[0]) : itemKeys(list)[0];
    if (field) {
      const pick = json.fields ? ["--json", field] : ["--json", "--fields", field];
      const picked = await runCli(ctx, [...argv, ...pick], { script: listScript(list, serverUrl) });
      const pickedRows = rowsOf(jsonDocuments(picked.stdout)[0]);
      evidence.push({ kind: "text", summary: `${pick.join(" ")}: exit ${picked.exit}, ${JSON.stringify(picked.stdout.slice(0, 120))}` });
      if (picked.exit !== 0 || !pickedRows || !pickedRows.every((row) => row && typeof row === "object" && Object.keys(row).join() === field)) gaps.push(`${pick.join(" ")} does not cut the rows to that field`);
    }
    if (list.pagesScript) {
      const empty = await runCli(ctx, [...argv, ...json.args], { script: listScript(list, serverUrl, 1, 0) });
      const emptyRows = rowsOf(jsonDocuments(empty.stdout)[0]);
      evidence.push({ kind: "text", summary: `empty list --json: exit ${empty.exit}, ${JSON.stringify(empty.stdout.slice(0, 80))}` });
      if (empty.exit !== 0 || !emptyRows || emptyRows.length !== 0) gaps.push("an empty list does not exit 0 with an empty row array");
    }
    for (const name of ["get", "create"] as const) {
      const role = ctx.role(name);
      const roleBinding = role ? cliBindingFor(ctx.subject, role.opKey) : undefined;
      if (!role || !roleBinding) continue;
      const script = { steps: [{ match: role.match, respond: [role.ok()] }] };
      const roleArgv = argvFor(roleBinding, role.args);
      const roleJson = await jsonArgs(ctx, roleArgv, script);
      const one = await runCli(ctx, [...roleArgv, ...roleJson.args], { script });
      const count = jsonDocuments(one.stdout).length;
      evidence.push({ kind: "text", summary: `${roleBinding.argv.join(" ")} ${roleJson.args.join(" ").slice(0, 40)}: exit ${one.exit}, ${count} documents` });
      if (one.exit !== 0 || count !== 1) gaps.push(`${roleBinding.argv.join(" ")} --json does not print one document (exit ${one.exit}${rejectsOption(one, "--json") ? ": no --json" : ""})`);
    }
    if (gaps.length) return ctx.partial(`--json prints one document, but ${gaps.join("; ")}`, evidence);
    return ctx.pass("--json prints one document on every command, lists in {data, next}, --fields selects, an empty list exits 0", evidence);
  },
  redFixtures: [
    {
      id: "json-with-banner",
      describe: "--json output starts with a banner line, so it is not one JSON document",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", '        out((shaped === undefined ? "null" : JSON.stringify(shaped)) + "\\n");\n        return;\n    }\n    if (state.mode === "jsonl")', '        out("Harbor CLI results\\n" + (shaped === undefined ? "null" : JSON.stringify(shaped)) + "\\n");\n        return;\n    }\n    if (state.mode === "jsonl")', "print a banner before the JSON"));
      },
    },
  ],
});

// v2: the success run asks for JSON in the command's own form (jsonArgs), and --max-retries 0 on the
// refused-connection case is dropped when the CLI has no such flag, so that case measures a refused
// connection and not an unknown flag.
export const out1 = defineCriterion({
  id: "cli/OUT-1",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.clig("content/_index.md", 282, "send messages to stderr; stdout is for output")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const argv = argvFor(binding, role.args);
    const okScript = { script: { steps: [{ match: role.match, respond: [role.ok()] }] } };
    const json = await jsonArgs(ctx, argv, okScript.script);
    const cases: Array<[string, string[], Parameters<typeof runCli>[2], string[]]> = [
      ["404", [...argv, ...json.args], { script: { steps: [{ match: role.match, respond: [role.error(404)] }] } }, []],
      ["401", argv, { script: { steps: [{ match: role.match, respond: [role.error(401)] }] } }, []],
      ["unknown flag", [...argv, "--bench-bogus"], {}, []],
      ["refused connection", argv, { baseUrl: "http://127.0.0.1:9" }, ["--max-retries", "0"]],
      ["no credential", argv, { credential: null, script: { steps: [{ match: role.match, respond: [role.error(401)] }] } }, []],
    ];
    const dirty: string[] = [];
    const evidence: EvidenceRef[] = [];
    for (const [name, args, options, optional] of cases) {
      const run = await runWithOptional(ctx, args, optional, options);
      evidence.push({ kind: "exit", summary: `${name}: exit ${run.exit}, stdout ${run.stdout.length} bytes, stderr ${run.stderr.length} bytes` });
      if (run.exit !== 0 && run.stdout.trim()) dirty.push(name);
    }
    const ok = await runCli(ctx, [...argv, ...json.args], okScript);
    evidence.push({ kind: "text", summary: `success with ${json.args.join(" ").slice(0, 60)}: exit ${ok.exit}, ${jsonDocuments(ok.stdout).length} JSON documents on stdout` });
    if (jsonDocuments(ok.stdout).length !== 1) dirty.push("a success prints more than its JSON result on stdout");
    if (dirty.length >= 2) return ctx.fail(`stdout carries non-result output: ${dirty.join(", ")}`, evidence);
    if (dirty.length) return ctx.partial(`stdout carries non-result output on ${dirty.join(", ")}`, evidence);
    return ctx.pass(`stdout is empty on ${cases.length} failure paths and holds only the result on success`, evidence);
  },
  redFixtures: [
    {
      id: "errors-on-stdout",
      describe: "failures are printed to stdout",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("bin/harbor.mjs", "        err(JSON.stringify({ error: failure.message, reason: failure.reason, exit_code: failure.exit, ...failure.detail }) + \"\\n\");", "        out(JSON.stringify({ error: failure.message, reason: failure.reason, exit_code: failure.exit, ...failure.detail }) + \"\\n\");", "machine errors to stdout"),
          replaceInFile("bin/harbor.mjs", '    err(lines.slice(0, 8).join("\\n") + "\\n");', '    out(lines.slice(0, 8).join("\\n") + "\\n");', "human errors to stdout"),
        );
      },
    },
  ],
});

// v2: pages come from pageSteps (the API's own paging, Link headers included, ids in their own type),
// and a CLI with no --all or --jsonl is read from its refusal, not from exit 2. The page walk is --all,
// or --limit <every row> for a CLI with no --all (as PAG-2 v2), so the row judges --jsonl and not the
// --all flag PAG-1 judges; the page-size flag is not doubled when it is --limit itself (gh).
export const out4 = defineCriterion({
  id: "cli/OUT-4",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", 829, "JSONL flushed as events arrive; a closed stdout ends quietly with 0"), ref.stripe("pkg/cmd/logs/tail.go", 66, "logs tail --format JSON")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("list")?.pagesScript ? true : { na: "the API has no pageable list" };
  },
  async run(ctx) {
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    const limitWire = list.pagination?.limitParam;
    const sizeFlag = limitWire ? binding.flags[limitWire] : undefined;
    const pageSize = sizeFlag && sizeFlag !== "--limit" ? [sizeFlag, "2"] : [];
    const argv = [...argvFor(binding, { ...list.args, query: {} }), ...pageSize];
    // Later pages come 1.5 s late: a streaming --jsonl shows the first rows before they arrive.
    const serverUrl = (await ctx.server()).url;
    const steps = (pageSteps(list, 3, 2, serverUrl) ?? []).map((step) => (step.id === "page-0" ? step : { ...step, delayMs: 1_500 }));
    const evidence: EvidenceRef[] = [];
    let walk = ["--all"];
    let streamed = await runCli(ctx, [...argv, ...walk, "--jsonl"], { script: { steps } });
    if (rejectsOption(streamed, "--all") && !rejectsOption(streamed, "--jsonl")) {
      // No --all: walk the three pages as a --limit total instead, the CLI's other way to page.
      walk = ["--limit", "6"];
      evidence.push({ kind: "text", summary: "no --all: the walk is --limit 6" });
      streamed = await runCli(ctx, [...argv, ...walk, "--jsonl"], { script: { steps } });
    }
    const lines = streamed.stdout.split("\n").filter(Boolean);
    const parsed = lines.every((line) => jsonDocuments(line).length === 1);
    evidence.push({ kind: "timing", summary: `${walk.join(" ")} --jsonl with later pages 1.5 s late: exit ${streamed.exit}, ${lines.length} lines, ${streamed.wire.length} requests, first line after ${Math.round(streamed.firstStdoutMs ?? -1)} ms of ${Math.round(streamed.ms)} ms` });
    if (rejectsOption(streamed, "--jsonl")) return ctx.fail("the CLI has no --jsonl output", evidence);
    if (rejectsOption(streamed)) return ctx.fail(`the CLI walks no pages: ${walk.join(" ")} is refused`, evidence);
    if (!parsed || lines.length < 6) return ctx.fail(`${walk.join(" ")} --jsonl printed ${lines.length} lines${parsed ? "" : " that are not one JSON object each"}`, evidence);
    const problems: string[] = [];
    if ((streamed.firstStdoutMs ?? Infinity) > 1_200) problems.push(`the first row waited ${Math.round(streamed.firstStdoutMs ?? 0)} ms for later pages`);
    const head = await runCli(ctx, [...argv, ...walk, "--jsonl"], { script: { steps }, closeAfterFirstLine: true });
    evidence.push({ kind: "exit", summary: `reader gone after one line: exit ${head.exit}, stderr ${JSON.stringify(head.stderr.slice(0, 80))}` });
    if (head.exit !== 0 || /EPIPE|Error/.test(head.stderr)) problems.push(`a closed pipe exits ${head.exit}${head.stderr.trim() ? " with an error" : ""}`);
    if (problems.length) return ctx.partial(`--jsonl prints one object per line, but ${problems.join("; ")}`, evidence);
    return ctx.pass("--jsonl prints one object per line as pages arrive, and a closed pipe ends quietly with 0", evidence);
  },
  redFixtures: [
    {
      id: "jsonl-buffered",
      describe: "--jsonl rows of a page walk are collected and never printed",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", '                    if (state.mode === "jsonl")\n                        out(JSON.stringify(projectResult(command, row, fields)) + "\\n");\n', "", "drop streamed rows"));
      },
    },
  ],
});

export const criteria = [out1, out2, out3, out4];
