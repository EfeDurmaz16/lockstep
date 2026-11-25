// cli agent-friendliness rows. AGT-1: under a coding agent with stdin closed nothing prompts or hangs,
// and missing input fails fast with exit 2, an action_required reason and next commands. AGT-2: every
// command line in AGENTS.md, skills and llms.txt parses against the CLI (run with --dry-run). AGT-3:
// --fields cuts output to under a fifth, JSON is compact, --jq works, and lists ask for a modest page.
// AGT-4: identical reads print identical bytes, and errors carry retryable.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { defineCriterion, type ApplyContext } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { shellWords } from "./help.js";
import { ref } from "./refs.js";
import { argvFor, checkLine, cliBindingFor, cliRoots, cliTarget, commandLines, commandTree, freshHome, hasCli, jsonArgs, jsonError, pageSteps, rejectsOption, repoScopeGap, runCli, runWithOptional } from "./support.js";

const AGENT_ENV = { CLAUDECODE: "1" };

// v2: commands run without --json for the hang check (the row is about prompts and hangs), and the
// missing-input run asks for JSON in the command's own form (jsonArgs: --json, or --json <fields>).
export const agt1 = defineCriterion({
  id: "cli/AGT-1",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/iostreams/iostreams.go", 276, "CanPrompt needs stdin and stdout terminals"), ref.vercel("packages/cli/src/util/can-prompt.ts", 3, "canPrompt")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    const get = ctx.role("get");
    return get && Object.keys(get.args.path).length ? true : { na: "the API has no get-by-id operation to leave an argument out of" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const hung: string[] = [];
    for (const name of ["list", "get", "create", "update", "delete"] as const) {
      const role = ctx.role(name);
      const binding = role ? cliBindingFor(ctx.subject, role.opKey) : undefined;
      if (!role || !binding) continue;
      const run = await runCli(ctx, argvFor(binding, role.args), { script: { steps: [{ match: role.match, respond: [role.ok()] }] }, env: AGENT_ENV, timeoutMs: 10_000 });
      if (run.timedOut) hung.push(binding.argv.join(" "));
    }
    const get = ctx.role("get")!;
    const binding = cliBindingFor(ctx.subject, get.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${get.opKey}`);
    const getScript = { steps: [{ match: get.match, respond: [get.ok()] }] };
    const json = await jsonArgs(ctx, argvFor(binding, get.args), getScript);
    const missing = await runCli(ctx, [...binding.argv, ...json.args], { script: getScript, env: AGENT_ENV, timeoutMs: 10_000 });
    const error = jsonError(missing.stderr);
    evidence.push({ kind: "exit", summary: `missing <${binding.positionals[0]}> under an agent: exit ${missing.exit}, ${missing.wire.length} requests, reason ${JSON.stringify(error?.reason)}, next ${JSON.stringify(error?.next)}` });
    if (hung.length) return ctx.fail(`commands hang with stdin closed under an agent: ${hung.join(", ")}`, evidence);
    if (missing.wire.length || missing.exit !== 2) return ctx.fail(`missing input under an agent ${missing.wire.length ? "sends a request" : `exits ${missing.exit}`} instead of failing fast with exit 2`, evidence);
    const problems: string[] = [];
    if (error?.reason !== "action_required") problems.push(`the reason is ${JSON.stringify(error?.reason)}, not action_required`);
    const target = cliTarget(ctx)!;
    const next = Array.isArray(error?.next) ? (error!.next as unknown[]).map(String) : [];
    if (!next.some((line) => line.startsWith(`${target.bin} `) && !/--help\b/.test(line))) problems.push(`next names no command that supplies the input (${JSON.stringify(next)})`);
    if (problems.length) return ctx.partial(`nothing prompts or hangs and missing input exits 2, but ${problems.join("; ")}`, evidence);
    return ctx.pass("nothing prompts or hangs under an agent; missing input exits 2 with action_required and the commands to run next", evidence);
  },
  redFixtures: [
    {
      id: "missing-id-sent",
      describe: "a missing path argument is sent as undefined instead of failing",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", '            problems.push("missing <" + option.flag + ">");\n', "", "do not report a missing argument"));
      },
    },
  ],
});

/** AGENTS.md, llms.txt and skill files (skills/, .agents/skills/, .claude/skills/) in the CLI's folders, nearest first. */
function agentDocs(roots: readonly string[], subjectRoot: string): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const seen = new Set<string>();
  const add = (path: string) => {
    if (seen.has(path) || !existsSync(path)) return;
    seen.add(path);
    out.push({ file: relative(subjectRoot, path) || path, text: readFileSync(path, "utf8") });
  };
  for (const root of roots) {
    for (const name of ["AGENTS.md", "llms.txt"]) add(join(root, name));
    for (const dir of ["skills", ".agents/skills", ".claude/skills"]) {
      const skills = join(root, dir);
      if (existsSync(skills)) for (const name of readdirSync(skills)) add(join(skills, name, "SKILL.md"));
    }
  }
  return out;
}

// v2: agent files are read from every folder between the CLI entry and the subject root (and under
// .agents/skills and .claude/skills too). A line parses when it runs planned under --dry-run, or, for a
// CLI with no --dry-run, when the CLI does not refuse it as a usage error against the recording server
// (v1 appended --dry-run to every line, so on a CLI without one every line failed, and read exit 2 as
// the only refusal). The index is help --all --json as a parsed command tree (HLP-3's reading). On a
// published artifact that carries no agent file and no test or CI file, the files' half is repo
// scope: the row is unknown, with the measured index half in the note.
// v3: a backticked line that stands for several commands is not a command line to run: one with an
// ellipsis word (`gh search ...`) or a list of alternatives (`gh search issues|prs|code`). v2 ran both
// and counted the CLI's "unknown command" as a stale doc. A command named without its arguments
// (`gh issue view`) is still run, as the rule's test says (every backticked command parses).
export const agt2 = defineCriterion({
  id: "cli/AGT-2",
  area: "cli",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("pkg/agentskills/agentskills.go", 1, "skills from a well-known index"), ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "skills/vercel-cli/SKILL.md ships with the CLI")],
  applies(ctx) {
    return hasCli(ctx.subject) ? true : { na: "the subject has no CLI" };
  },
  async run(ctx) {
    const target = cliTarget(ctx)!;
    const docs = agentDocs(cliRoots(ctx), ctx.subject.root);
    const tree = await commandTree(ctx);
    const index = tree ? "help --all --json indexes the CLI" : "help --all --json prints no command tree";
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `agent files: ${docs.map((doc) => doc.file).join(", ") || "none"}; ${index}` }];
    if (docs.length === 0) {
      const gap = repoScopeGap(ctx, "AGENTS.md and skill files, if any,");
      if (gap) return ctx.unknown(`${index} (measured); ${gap}`, evidence);
      return ctx.fail("no AGENTS.md, skills or llms.txt ships with the CLI", evidence);
    }
    const lines = [...new Set(docs.flatMap((doc) => commandLines(doc.text, target.bin)))];
    const failing: string[] = [];
    const state: { dryRun?: boolean } = {};
    for (const line of lines) {
      const check = await checkLine(ctx, shellWords(line).slice(1), state, { home: freshHome(ctx) });
      if (!check.parses) failing.push(`${line} (exit ${check.run.exit}${check.how === "dry-run" && check.run.wire.length ? `, ${check.run.wire.length} requests under --dry-run` : ""})`);
    }
    evidence.push({ kind: "text", summary: `${lines.length - failing.length} of ${lines.length} command lines parse${state.dryRun === false ? " (run against the recording server: the CLI has no --dry-run)" : " under --dry-run"}${failing.length ? `; failing: ${failing.slice(0, 3).join(", ")}` : ""}` });
    if (lines.length === 0) return ctx.fail("the agent files hold no command line to copy", evidence);
    if (failing.length > lines.length / 2) return ctx.fail(`${failing.length} of ${lines.length} documented command lines do not parse`, evidence);
    const problems: string[] = [];
    if (failing.length) problems.push(`${failing.length} documented command lines do not parse: ${failing[0]}`);
    if (!tree) problems.push("no help --all --json index");
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`all ${lines.length} command lines in the agent files parse, and help --all --json indexes the CLI`, evidence);
  },
  redFixtures: [
    {
      id: "stale-agent-docs",
      describe: "the agent files teach command names the CLI does not have",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["AGENTS.md", "llms.txt", "skills/*/SKILL.md"], /^harbor (\w+) /gm, "harbor $1x ", "misspell every resource in the shell blocks"));
      },
    },
  ],
});

// v2: field selection is --fields <f>, or --json <f> for a CLI whose --json takes the field list (gh,
// the rubric's own exemplar for this row); the full output is the command's whole JSON form; a missing
// --jq is read from the CLI's refusal; list pages keep the API's id type.
export const agt3 = defineCriterion({
  id: "cli/AGT-3",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmdutil/json_flags.go", 44, "--json <fields> picks fields"), ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "--fields; tips never in --json")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    const list = ctx.role("list");
    const item = list?.item?.();
    return item && typeof item === "object" && Object.keys(item as object).length >= 3 ? true : { na: "the list's items have too few fields to cut" };
  },
  async run(ctx) {
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    const serverUrl = (await ctx.server()).url;
    const script = { steps: list.pagesScript ? (pageSteps(list, 1, 10, serverUrl) ?? []) : [{ match: list.match, respond: [list.ok()] }] };
    const argv = argvFor(binding, list.args);
    const json = await jsonArgs(ctx, argv, script);
    const keys = json.fields ?? Object.keys(list.item!() as object);
    const fieldCount = keys.length;
    const field = keys.includes("id") && json.fields ? "id" : keys[0]!;
    // The rubric's bar is 20% on a 10-field schema; one field of N weighs about 1/N, so scale the bar.
    const bar = Math.max(0.2, 1.5 / fieldCount);
    const pick = json.fields ? ["--json", field] : ["--json", "--fields", field];
    const full = await runCli(ctx, [...argv, ...json.args], { script });
    const cut = await runCli(ctx, [...argv, ...pick], { script });
    const ratio = full.stdout.length ? cut.stdout.length / full.stdout.length : 1;
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${json.args.join(" ").slice(0, 60)} ${full.stdout.length} bytes, ${pick.join(" ")} ${cut.stdout.length} bytes (${Math.round(ratio * 100)}%)` }];
    if (cut.exit !== 0 || ratio >= 0.5) return ctx.fail(`${pick.join(" ")} does not cut the output (${Math.round(ratio * 100)}% of the full list, exit ${cut.exit})`, evidence);
    const problems: string[] = [];
    if (ratio >= bar) problems.push(`field selection leaves ${Math.round(ratio * 100)}% of the bytes (bar ${Math.round(bar * 100)}% for ${fieldCount} fields)`);
    if (full.stdout.trim().split("\n").length > 1) problems.push("--json output is pretty-printed, not compact");
    const jq = await runCli(ctx, [...argv, ...json.args, "--jq", ".[0]"], { script });
    if (rejectsOption(jq, "--jq")) problems.push("no --jq");
    const limitWire = list.pagination?.limitParam;
    const plain = await runCli(ctx, [...argv, ...json.args], { script });
    const sentLimit = limitWire && plain.wire[0] ? new URLSearchParams(plain.wire[0].request.query).get(limitWire) : null;
    evidence.push({ kind: "wire", summary: `default list request page size (${limitWire ?? "none declared"}): ${sentLimit ?? "not sent"}` });
    if (limitWire && (sentLimit === null || Number(sentLimit) > 100)) problems.push("lists send no modest default page size");
    if (problems.length) return ctx.partial(`field selection cuts the output to ${Math.round(ratio * 100)}%, but ${problems.join("; ")}`, evidence);
    return ctx.pass(`field selection cuts the output to ${Math.round(ratio * 100)}%, JSON is compact, --jq works, and lists ask for a modest page`, evidence);
  },
  redFixtures: [
    {
      id: "fields-ignored",
      describe: "--fields is accepted and ignored",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "function projectResult(command, value, fields) {", "function projectResult(command, value, fields) {\n    if (fields)\n        return value;", "never project"));
      },
    },
  ],
});

// v2: the reads use the command's own JSON form (jsonArgs); --max-retries 0 on the failed read is
// dropped when the CLI has no such flag; list pages keep the API's id type.
export const agt4 = defineCriterion({
  id: "cli/AGT-4",
  area: "cli",
  version: 2,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.supabase("docs/adr/0001-cli-dx-architecture-pillars.md", 177, "JSON stability rules")],
  applies(ctx: ApplyContext) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("list") ?? ctx.role("get") ? true : { na: "the API has no list or get operation" };
  },
  async run(ctx) {
    const role = (ctx.role("list") ?? ctx.role("get"))!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const serverUrl = (await ctx.server()).url;
    const script = { steps: role.pagesScript ? (pageSteps(role, 1, 3, serverUrl) ?? []) : [{ match: role.match, respond: [role.ok()] }] };
    const argv = [...argvFor(binding, role.args), ...(await jsonArgs(ctx, argvFor(binding, role.args), script)).args];
    const first = await runCli(ctx, argv, { script });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const second = await runCli(ctx, argv, { script });
    const same = first.stdout === second.stdout && first.stdout.length > 0;
    const failed = await runWithOptional(ctx, argv, ["--max-retries", "0"], { script: { steps: [{ match: role.match, respond: [role.error(503)] }] } });
    const error = jsonError(failed.stderr);
    const evidence: EvidenceRef[] = [
      { kind: "text", summary: `two identical reads a second apart: identical bytes ${same} (${first.stdout.length} bytes)` },
      { kind: "text", summary: `503 error JSON retryable: ${JSON.stringify(error?.retryable)}` },
    ];
    if (!same) return ctx.fail("two identical reads print different bytes", evidence);
    if (typeof error?.retryable !== "boolean") return ctx.partial("reads are byte-stable, but errors carry no retryable", evidence);
    return ctx.pass("identical reads print identical bytes, and errors carry retryable", evidence);
  },
  redFixtures: [
    {
      id: "timestamped-output",
      describe: "JSON output carries the time it was printed",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", '        out((shaped === undefined ? "null" : JSON.stringify(shaped)) + "\\n");\n        return;\n    }\n    if (state.mode === "jsonl")', '        out(JSON.stringify({ printed_at: new Date().toISOString(), result: shaped ?? null }) + "\\n");\n        return;\n    }\n    if (state.mode === "jsonl")', "timestamp the output"));
      },
    },
  ],
});

export const criteria = [agt1, agt2, agt3, agt4];
