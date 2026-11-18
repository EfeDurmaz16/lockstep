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
import { argvFor, cliBindingFor, hasAnsi, hasCli, jsonDocuments, rowsOf, runCli, stripAnsi, ttyRunner } from "./support.js";

function itemKeys(role: RoleBinding): string[] {
  const item = role.item?.();
  return item && typeof item === "object" && !Array.isArray(item) ? Object.keys(item as Record<string, unknown>) : [];
}

function headerWords(keys: string[]): RegExp[] {
  return keys.map((key) => new RegExp(`\\b${key.replace(/[_-]+/g, "[ _-]?")}\\b`, "i"));
}

function listScript(list: RoleBinding, pages = 1, perPage = 2) {
  return { steps: list.pagesScript ? list.pagesScript(pages, perPage) : [{ match: list.match, respond: [list.ok()] }] };
}

function looksJson(text: string): boolean {
  const trimmed = text.trim();
  return /^[[{]/.test(trimmed) && jsonDocuments(trimmed).length > 0;
}

export const out2 = defineCriterion({
  id: "cli/OUT-2",
  area: "cli",
  version: 1,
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
    const tty = await runCli(ctx, argv, { script: listScript(list), tty: true, env: { TERM: "xterm-256color" } });
    const screen = stripAnsi(tty.stdout);
    evidence.push({ kind: "text", summary: `terminal: exit ${tty.exit}, first lines ${JSON.stringify(screen.trim().split("\n").slice(0, 3).join(" | ").slice(0, 200))}` });
    if (tty.exit !== 0 || !tty.wire.length) return ctx.unknown(`the list did not run on a terminal (exit ${tty.exit}, ${tty.wire.length} requests)`, evidence);
    if (looksJson(screen)) return ctx.fail("on a terminal the list prints JSON, not a table", evidence);
    const lines = screen.split("\n").filter((line) => line.trim());
    const headerLine = lines.find((line) => headers.filter((pattern) => pattern.test(line)).length >= 2);
    if (!headerLine) return ctx.fail(`on a terminal the list prints no table header naming its fields (${keys.slice(0, 4).join(", ")})`, evidence);
    const gaps: string[] = [];
    const rowIds = ["item-0-0", "item-0-1"];
    if (keys.includes("id") && !rowIds.every((id) => lines.some((line) => line.includes(id)))) gaps.push("the table does not show one row per record");
    const get = ctx.role("get");
    const getBinding = get ? cliBindingFor(ctx.subject, get.opKey) : undefined;
    if (get && getBinding) {
      const one = await runCli(ctx, argvFor(getBinding, get.args), { script: { steps: [{ match: get.match, respond: [get.ok()] }] }, tty: true, env: { TERM: "xterm-256color" } });
      const view = stripAnsi(one.stdout);
      evidence.push({ kind: "text", summary: `terminal get: ${JSON.stringify(view.trim().split("\n").slice(0, 3).join(" | ").slice(0, 160))}` });
      if (looksJson(view)) gaps.push("one object prints as JSON on a terminal, not a key-value view");
    }
    const color = await runCli(ctx, argv, { script: listScript(list), tty: true, env: { TERM: "xterm-256color", NO_COLOR: "1" } });
    evidence.push({ kind: "text", summary: `NO_COLOR=1 on a terminal: ANSI ${hasAnsi(color.stdout)}` });
    if (hasAnsi(color.stdout)) gaps.push("NO_COLOR=1 still prints escape codes");
    const piped = await runCli(ctx, argv, { script: listScript(list) });
    const pipedFirst = piped.stdout.split("\n")[0] ?? "";
    evidence.push({ kind: "text", summary: `piped: ${JSON.stringify(piped.stdout.slice(0, 120))}` });
    if (hasAnsi(piped.stdout)) gaps.push("piped output carries escape codes");
    if (!(pipedFirst.includes("\t") && headers.some((pattern) => pattern.test(pipedFirst)))) gaps.push(looksJson(piped.stdout) ? "piped output is JSON, not tab-separated text with a header" : "piped output is not tab-separated text with a header");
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

export const out3 = defineCriterion({
  id: "cli/OUT-3",
  area: "cli",
  version: 1,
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
    const evidence: EvidenceRef[] = [];
    const gaps: string[] = [];
    const listed = await runCli(ctx, [...argvFor(binding, list.args), "--json"], { script: listScript(list) });
    const docs = jsonDocuments(listed.stdout);
    evidence.push({ kind: "text", summary: `list --json: exit ${listed.exit}, ${docs.length} JSON documents, ${JSON.stringify(listed.stdout.slice(0, 160))}` });
    if (listed.exit !== 0 || docs.length !== 1) return ctx.fail(`list --json does not print one JSON document (exit ${listed.exit}, ${docs.length} documents)`, evidence);
    const doc = docs[0];
    const rows = rowsOf(doc);
    if (!rows) return ctx.fail("list --json holds no row array", evidence);
    const envelope = doc && typeof doc === "object" && !Array.isArray(doc) && Array.isArray((doc as Record<string, unknown>).data) && "next" in (doc as Record<string, unknown>);
    if (!envelope) gaps.push(`the list is the API's own shape (${Array.isArray(doc) ? "a bare array" : `keys ${Object.keys(doc as object).join(", ")}`}), not a CLI envelope {data, next}`);
    const field = itemKeys(list)[0];
    if (field) {
      const picked = await runCli(ctx, [...argvFor(binding, list.args), "--json", "--fields", field], { script: listScript(list) });
      const pickedRows = rowsOf(jsonDocuments(picked.stdout)[0]);
      evidence.push({ kind: "text", summary: `--fields ${field}: exit ${picked.exit}, ${JSON.stringify(picked.stdout.slice(0, 120))}` });
      if (picked.exit !== 0 || !pickedRows || !pickedRows.every((row) => row && typeof row === "object" && Object.keys(row).join() === field)) gaps.push(`--fields ${field} does not cut the rows to that field`);
    }
    if (list.pagesScript) {
      const empty = await runCli(ctx, [...argvFor(binding, list.args), "--json"], { script: { steps: list.pagesScript(1, 0) } });
      const emptyRows = rowsOf(jsonDocuments(empty.stdout)[0]);
      evidence.push({ kind: "text", summary: `empty list --json: exit ${empty.exit}, ${JSON.stringify(empty.stdout.slice(0, 80))}` });
      if (empty.exit !== 0 || !emptyRows || emptyRows.length !== 0) gaps.push("an empty list does not exit 0 with an empty row array");
    }
    for (const name of ["get", "create"] as const) {
      const role = ctx.role(name);
      const roleBinding = role ? cliBindingFor(ctx.subject, role.opKey) : undefined;
      if (!role || !roleBinding) continue;
      const one = await runCli(ctx, [...argvFor(roleBinding, role.args), "--json"], { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      const count = jsonDocuments(one.stdout).length;
      evidence.push({ kind: "text", summary: `${roleBinding.argv.join(" ")} --json: exit ${one.exit}, ${count} documents` });
      if (one.exit !== 0 || count !== 1) gaps.push(`${roleBinding.argv.join(" ")} --json does not print one document (exit ${one.exit})`);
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

export const out1 = defineCriterion({
  id: "cli/OUT-1",
  area: "cli",
  version: 1,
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
    const cases: Array<[string, string[], Parameters<typeof runCli>[2]]> = [
      ["404", [...argv, "--json"], { script: { steps: [{ match: role.match, respond: [role.error(404)] }] } }],
      ["401", argv, { script: { steps: [{ match: role.match, respond: [role.error(401)] }] } }],
      ["unknown flag", [...argv, "--bench-bogus"], {}],
      ["refused connection", [...argv, "--max-retries", "0"], { baseUrl: "http://127.0.0.1:9" }],
      ["no credential", argv, { credential: null, script: { steps: [{ match: role.match, respond: [role.error(401)] }] } }],
    ];
    const dirty: string[] = [];
    const evidence: EvidenceRef[] = [];
    for (const [name, args, options] of cases) {
      const run = await runCli(ctx, args, options);
      evidence.push({ kind: "exit", summary: `${name}: exit ${run.exit}, stdout ${run.stdout.length} bytes, stderr ${run.stderr.length} bytes` });
      if (run.exit !== 0 && run.stdout.trim()) dirty.push(name);
    }
    const ok = await runCli(ctx, [...argv, "--json"], { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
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

export const out4 = defineCriterion({
  id: "cli/OUT-4",
  area: "cli",
  version: 1,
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
    const pageSize = limitWire && binding.flags[limitWire] ? [binding.flags[limitWire]!, "2"] : [];
    const argv = [...argvFor(binding, { ...list.args, query: {} }), ...pageSize];
    // Later pages come 1.5 s late: a streaming --jsonl shows the first rows before they arrive.
    const steps = list.pagesScript!(3, 2).map((step) => (step.id === "page-0" ? step : { ...step, delayMs: 1_500 }));
    const evidence: EvidenceRef[] = [];
    const streamed = await runCli(ctx, [...argv, "--all", "--jsonl"], { script: { steps } });
    const lines = streamed.stdout.split("\n").filter(Boolean);
    const parsed = lines.every((line) => jsonDocuments(line).length === 1);
    evidence.push({ kind: "timing", summary: `--all --jsonl with later pages 1.5 s late: exit ${streamed.exit}, ${lines.length} lines, first line after ${Math.round(streamed.firstStdoutMs ?? -1)} ms of ${Math.round(streamed.ms)} ms` });
    if (streamed.exit === 2) return ctx.fail("the CLI has no --jsonl output", evidence);
    if (!parsed || lines.length < 6) return ctx.fail(`--all --jsonl printed ${lines.length} lines${parsed ? "" : " that are not one JSON object each"}`, evidence);
    const problems: string[] = [];
    if ((streamed.firstStdoutMs ?? Infinity) > 1_200) problems.push(`the first row waited ${Math.round(streamed.firstStdoutMs ?? 0)} ms for later pages`);
    const head = await runCli(ctx, [...argv, "--all", "--jsonl"], { script: { steps }, closeAfterFirstLine: true });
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
