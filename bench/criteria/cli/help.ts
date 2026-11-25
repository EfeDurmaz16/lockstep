// cli help rows. HLP-2 (buyer-first): each leaf command has its own help with the spec summary, usage
// with positionals, every flag with a type (and enum values), 1 to 3 examples that parse against the
// CLI itself (run with --dry-run), and a docs link. HLP-4 (buyer-first): --version prints only the
// version, exits 0, sends nothing and starts in under 200 ms.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { synth } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { BASH_COMPLETION_ENTRY, bodyFields, cliBindingFor, cliTarget, commandTree, freshHome, hasCli, kebab, opFacts, rejectsOption, runCli, stripAnsi, type CliRun } from "./support.js";

/** Split a shell line on spaces, honoring single and double quotes. */
export function shellWords(line: string): string[] {
  const out: string[] = [];
  let word = "";
  let quote: string | undefined;
  let any = false;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      any = true;
    } else if (/\s/.test(char)) {
      if (word || any) out.push(word);
      word = "";
      any = false;
    } else word += char;
  }
  if (word || any) out.push(word);
  return out;
}

const TYPE_WORD = /\b(string|integer|int|number|float|boolean|bool|json|enum|array|list|uuid|date|url|email)\b|[a-z0-9_-]+\|[a-z0-9_-]+/i;

/** A usage error (bad flag, command or argument count), read from the message whatever the exit code. */
function usageError(run: CliRun): boolean {
  return rejectsOption(run) || /unknown command|accepts \d+ arg|requires (at least|at most|exactly) \d+ arg|invalid argument|required flag|missing required|usage error/i.test(run.stderr);
}

// v2: the summary and enum values come from the spec (bench's reading), and with no spec the summary
// part is not measured; usage counts any <placeholder> for a positional (gh: <variable-name> for the
// spec's {name}); body fields count with the flag the binding gives them. An example parses under
// --dry-run when the CLI has one; a CLI without --dry-run runs the example against the recording
// server (every request answered with the command's own success) and it parses unless the CLI calls
// it a usage error.
const STOP = new Set(["a", "an", "the", "of", "for", "to", "in", "on", "by", "with", "and", "or", "from", "at", "its", "your", "all"]);
const contentWords = (text: string): string[] => text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((word) => word && !STOP.has(word));

/**
 * Whether the leaf help shows the spec summary: its opening paragraph (before USAGE or the first blank
 * line) starts with the summary's verb and holds at least half of the summary's content words. A
 * generated CLI shows the summary word for word and passes; a hand-written one that words it its own
 * way ("Create a new label" for the spec's "Create a label") passes too.
 */
function showsSummary(help: string, summary: string): boolean {
  if (help.toLowerCase().includes(summary.toLowerCase().replace(/\.$/, ""))) return true;
  const opening = help.trim().split(/\n\s*\n|\n\s*USAGE\b/i)[0] ?? "";
  const want = contentWords(summary);
  const have = new Set(contentWords(opening));
  if (!want.length || !have.size) return false;
  const first = contentWords(opening)[0];
  return first === want[0] && want.filter((word) => have.has(word)).length * 2 >= want.length;
}

// v3: the spec summary counts as shown when the leaf help's opening line says it in substance
// (showsSummary), not only word for word: v2 asked for the spec's exact words, which only a CLI
// generated from that spec prints, and failed gh's "Create a new label" for the spec's "Create a label".
export const hlp2 = defineCriterion({
  id: "cli/HLP-2",
  area: "cli",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmd/issue/list/list.go", 74, "examples block in leaf help"), ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "examples must parse against current metadata; 1 to 3 examples")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("list") ?? ctx.role("create") ?? ctx.role("get") ? true : { na: "the API has no list, create or get operation" };
  },
  async run(ctx) {
    const target = cliTarget(ctx);
    if (!target) return ctx.unknown("the subject has no CLI load spec");
    const roles = (["list", "create", "get"] as const).map((name) => ctx.role(name)).filter((role): role is NonNullable<typeof role> => Boolean(role));
    const evidence: EvidenceRef[] = [];
    const gaps: string[] = [];
    const unmeasured: string[] = [];
    let leafs = 0;
    let examplesTried = 0;
    let examplesOk = 0;
    let linked = 0;
    let dryRun: boolean | undefined;
    for (const role of roles) {
      const binding = cliBindingFor(ctx.subject, role.opKey);
      if (!binding) continue;
      const help = await runCli(ctx, [...binding.argv, "--help"]);
      const text = stripAnsi(help.stdout);
      const name = binding.argv.join(" ");
      if (help.exit !== 0 || help.wire.length) {
        gaps.push(`${name} --help exits ${help.exit} with ${help.wire.length} requests`);
        continue;
      }
      const facts = opFacts(ctx, role);
      const fields = bodyFields(binding);
      const flags = [...Object.values(binding.flags)];
      const body = role.args.body;
      if (body && typeof body === "object" && !Array.isArray(body)) {
        for (const [field, value] of Object.entries(body as Record<string, unknown>)) {
          if (fields.positionals.includes(field)) continue;
          if (fields.flags[field]) flags.push(fields.flags[field]!);
          else if (binding.bodyFlag && (value === null || typeof value !== "object")) flags.push(`--${kebab(field)}`);
        }
      }
      const missingFlags = flags.filter((flag) => !text.includes(flag));
      const usageLines = text.split("\n").filter((line) => line.includes(`${target.bin} ${name}`));
      const placeholders = (usageLines.join("\n").match(/<[^>\s]+>|\[<[^>\s]+>\]|\b[A-Z][A-Z0-9_-]+\b/g) ?? []).length;
      const wantPositionals = binding.positionals.length + fields.positionals.length;
      // Leaf help, not the resource's list: the command's own flags, or its own usage line.
      const showsUsage = usageLines.length > 0 && (wantPositionals === 0 || placeholders >= wantPositionals);
      const own = flags.length ? missingFlags.length < flags.length : showsUsage;
      if (!own) {
        gaps.push(`${name} --help shows ${flags.length ? `none of its own flags (${flags.slice(0, 3).join(", ")})` : "no usage of its own"}: no leaf help`);
        continue;
      }
      leafs += 1;
      if (!facts) unmeasured.push(`${name}: the spec summary (no spec is pinned)`);
      else if (facts.summary && !showsSummary(text, facts.summary)) gaps.push(`${name}: the spec summary "${facts.summary}" is not shown`);
      if (wantPositionals && placeholders < wantPositionals) gaps.push(`${name}: usage shows ${placeholders} of ${wantPositionals} positional placeholders`);
      if (missingFlags.length) gaps.push(`${name}: flags missing from help: ${missingFlags.join(", ")}`);
      const untyped = flags.filter((flag) => {
        const line = text.split("\n").find((candidate) => candidate.includes(flag));
        return line !== undefined && !TYPE_WORD.test(line.replace(flag, ""));
      });
      if (untyped.length) gaps.push(`${name}: flags without a type: ${untyped.join(", ")}`);
      for (const param of facts?.query ?? []) {
        if (param.enum?.length && binding.flags[param.name] && !param.enum.every((value) => text.includes(value))) gaps.push(`${name}: enum values of ${param.name} are not listed`);
      }
      const examples = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith(`$ ${target.bin} `))
        .map((line) => line.replace(/^\$\s+/, ""));
      if (examples.length === 0 || examples.length > 3) gaps.push(`${name}: ${examples.length} examples (1 to 3 expected)`);
      for (const example of examples) {
        examplesTried += 1;
        const words = shellWords(example).slice(1);
        const home = freshHome(ctx);
        for (const word of words) if (word.startsWith("@") && word.length > 1) writeFileSync(join(home, word.slice(1)), JSON.stringify(body ?? synth(undefined, {})));
        const answer = { script: { steps: [{ match: role.match, respond: [role.ok()] }], fallback: role.ok() }, home };
        let run = dryRun === false ? undefined : await runCli(ctx, [...words, ...(words.includes("--dry-run") ? [] : ["--dry-run"])], answer);
        if (run && !words.includes("--dry-run") && rejectsOption(run, "--dry-run")) {
          dryRun = false;
          run = undefined;
        } else if (run) dryRun = true;
        if (run) {
          if (run.exit === 0 && run.wire.length === 0) examplesOk += 1;
          else gaps.push(`${name}: example "${example}" exits ${run.exit} under --dry-run`);
        } else {
          const live = await runCli(ctx, words, answer);
          if (!usageError(live)) examplesOk += 1;
          else gaps.push(`${name}: example "${example}" is a usage error (exit ${live.exit})`);
        }
      }
      if (/https?:\/\/\S+/.test(text.replace(/https?:\/\/127\.0\.0\.1\S*/g, ""))) linked += 1;
    }
    evidence.push({ kind: "text", summary: `${leafs} of ${roles.length} leaf commands have their own help; ${examplesOk} of ${examplesTried} examples parse${dryRun === false ? " (run against the recording server: the CLI has no --dry-run)" : " under --dry-run"}; ${linked} carry a docs link` });
    for (const gap of gaps.slice(0, 6)) evidence.push({ kind: "text", summary: gap });
    if (leafs === 0) return ctx.fail(`no leaf command has its own help: ${gaps[0] ?? "none of the role commands resolved"}`, evidence);
    if (linked < leafs) gaps.push(`${leafs - linked} leaf helps carry no docs link`);
    if (gaps.length) return ctx.partial(gaps.slice(0, 3).join("; "), evidence);
    if (unmeasured.length) return ctx.unknown(`leaf helps show usage, typed flags, examples that parse and a docs link; not measured: ${unmeasured.join("; ")}`, evidence);
    return ctx.pass(`${leafs} leaf helps show the summary, usage, typed flags, examples that parse, and a docs link`, evidence);
  },
  redFixtures: [
    {
      id: "leaf-help-is-resource-help",
      describe: "<resource> <verb> --help prints the resource's command list, not the command's own help",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'out(asJson ? JSON.stringify(schemaDump(found)) + "\\n" : commandHelp(found));', 'out(asJson ? JSON.stringify(schemaDump(found)) + "\\n" : resourceHelp(topicResource));', "leaf help falls back to the resource list"));
      },
    },
  ],
});

const SEMVER = /^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;

export const hlp4 = defineCriterion({
  id: "cli/HLP-4",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "--version prints only the version; help and version within 200 ms without network")],
  applies(ctx) {
    return hasCli(ctx.subject) ? true : { na: "the subject has no CLI" };
  },
  async run(ctx) {
    const runs = [];
    for (let index = 0; index < 3; index += 1) runs.push(await runCli(ctx, ["--version"]));
    const first = runs[0]!;
    const out = first.stdout.trim();
    const fastest = Math.min(...runs.map((run) => run.ms));
    const requests = runs.reduce((sum, run) => sum + run.wire.length, 0);
    const evidence: EvidenceRef[] = [
      { kind: "exit", summary: `--version: exit ${first.exit}, stdout ${JSON.stringify(out.slice(0, 80))}, stderr ${first.stderr.trim().length} bytes` },
      { kind: "timing", summary: `fastest of 3 runs ${Math.round(fastest)} ms; ${requests} requests` },
    ];
    if (first.exit !== 0) return ctx.fail(`--version exits ${first.exit}`, evidence);
    if (requests > 0) return ctx.fail(`--version sent ${requests} requests`, evidence);
    const version = out.split(/\s+/).find((word) => SEMVER.test(word));
    if (!version) return ctx.fail(`--version prints no semver: ${JSON.stringify(out.slice(0, 60))}`, evidence);
    const problems: string[] = [];
    if (!SEMVER.test(out)) problems.push(`stdout holds more than the version (${JSON.stringify(out.slice(0, 60))})`);
    if (fastest > 200) problems.push(`it takes ${Math.round(fastest)} ms (over 200 ms)`);
    if (problems.length) return ctx.partial(`--version prints ${version} and exits 0, but ${problems.join("; ")}`, evidence);
    return ctx.pass(`--version prints only ${version}, exits 0, sends nothing, ${Math.round(fastest)} ms`, evidence);
  },
  redFixtures: [
    {
      id: "version-prints-help",
      describe: "--version prints the root help and exits 2",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'if (flagOn(parsed, "version") && !command) {', 'if (flagOn(parsed, "version") && !command) {\n            out(rootHelp());\n            return 2;', "print help and exit 2 on --version"));
      },
    },
  ],
});

export const hlp1 = defineCriterion({
  id: "cli/HLP-1",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "help works offline, before auth or config, and does no work"), ref.clig("content/_index.md", 343, "display help when passed -h or --help")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("list") ?? ctx.role("get") ?? ctx.role("create") ? true : { na: "the API has no command to ask help for" };
  },
  async run(ctx) {
    const role = (ctx.role("list") ?? ctx.role("get") ?? ctx.role("create"))!;
    const binding = cliBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${role.opKey}`);
    const [resource, verb] = binding.argv;
    const forms = [["--help"], ["-h"], ["help"], ["help", resource!], [resource!], [resource!, "--help"], [...binding.argv, "--help"], [...binding.argv, "-h"], ["help", resource!, verb!]];
    const failing: string[] = [];
    for (const argv of forms) {
      const run = await runCli(ctx, argv, { credential: null, baseUrl: "http://127.0.0.1:9" });
      if (run.exit !== 0 || run.wire.length || !run.stdout.trim()) failing.push(`${argv.join(" ")} (exit ${run.exit})`);
    }
    const evidence: EvidenceRef[] = [{ kind: "exit", summary: `${forms.length - failing.length} of ${forms.length} help forms exit 0 with no key, no reachable API and no request${failing.length ? `; failing: ${failing.join(", ")}` : ""}` }];
    if (failing.length >= forms.length / 3) return ctx.fail(`${failing.length} of ${forms.length} help forms fail: ${failing.join(", ")}`, evidence);
    if (failing.length) return ctx.partial(`help forms that fail: ${failing.join(", ")}`, evidence);
    return ctx.pass(`all ${forms.length} help forms exit 0 offline with no key and do no work`, evidence);
  },
  redFixtures: [
    {
      id: "help-needs-a-command",
      describe: "help for a resource, and a bare resource, exit 2",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("bin/harbor.mjs", "            if (topicCommand === undefined) {", '            if (topicCommand === undefined && false) {', "no resource help"),
          replaceInFile("bin/harbor.mjs", '{ flag: "help", short: "h", type: "boolean"', '{ flag: "help", type: "boolean"', "drop -h"),
        );
      },
    },
  ],
});

export const hlp3 = defineCriterion({
  id: "cli/HLP-3",
  area: "cli",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", undefined, "--help --json and help --all --json come from the same metadata as human help")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return (ctx.subject.manifest?.operations ?? []).some((row) => row.cli) ? true : { na: "the manifest binds no CLI command" };
  },
  async run(ctx) {
    const tree = await commandTree(ctx);
    if (!tree) return ctx.fail("help --all --json prints no machine-readable command tree");
    const rows = (ctx.subject.manifest?.operations ?? []).filter((row) => row.cli);
    const names = new Set(tree.commands.map((command) => command.name));
    const covered = rows.filter((row) => names.has(row.cli!.argv.join(" ")));
    const typed = tree.commands.filter((command) => (command.flags ?? []).every((flag) => typeof flag.type === "string"));
    const withExamples = tree.commands.filter((command) => Array.isArray(command.examples) && command.examples.length > 0);
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `the tree covers ${covered.length} of ${rows.length} commands; ${typed.length} of ${tree.commands.length} have typed flags; ${withExamples.length} carry examples` }];
    if (covered.length < rows.length / 2) return ctx.fail(`the tree covers only ${covered.length} of ${rows.length} commands`, evidence);
    const problems: string[] = [];
    if (covered.length < rows.length) problems.push(`${rows.length - covered.length} commands are missing from the tree`);
    if (typed.length < tree.commands.length) problems.push(`${tree.commands.length - typed.length} commands have untyped flags`);
    if (withExamples.length < tree.commands.length) problems.push(`${tree.commands.length - withExamples.length} commands carry no examples`);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`help --all --json covers all ${rows.length} commands with typed flags and examples`, evidence);
  },
  redFixtures: [
    {
      id: "json-help-is-text",
      describe: "help --all --json prints the human help",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", 'const asJson = explicitMode === "json" || explicitMode === "jsonl";', "const asJson = false;", "never print JSON help"));
      },
    },
  ],
});

// v2: enum values come from the spec (bench's reading); a completion script that needs a shell
// library this machine lacks (cobra's bash script calls bash-completion's _get_comp_words_by_ref) is
// unknown, not "completes nothing".
// v3: the script runs with bash-completion's entry points present. v2 left the row unknown on a
// machine without the bash-completion package (macOS), though the package is the script's documented
// prerequisite and not the CLI's fault. Where the shell has no _get_comp_words_by_ref,
// __ltrim_colon_completions or _filedir, bench defines them with the package's meaning
// (support.ts BASH_COMPLETION_ENTRY) before sourcing the script. Another missing command is still unknown.
export const hlp5 = defineCriterion({
  id: "cli/HLP-5",
  area: "cli",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.gh("pkg/cmdutil/json_flags.go", 56, "completion for --json fields"), ref.stripe("pkg/cmd/resource/operation.go", 212, "enum values as flag annotations")],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("list") ? true : { na: "the API has no list command to complete" };
  },
  async run(ctx) {
    const target = cliTarget(ctx)!;
    const list = ctx.role("list")!;
    const binding = cliBindingFor(ctx.subject, list.opKey);
    if (!binding) return ctx.unknown(`the manifest has no CLI binding for ${list.opKey}`);
    const evidence: EvidenceRef[] = [];
    const shells: string[] = [];
    let bashScript = "";
    for (const shell of ["bash", "zsh", "fish", "powershell"]) {
      const run = await runCli(ctx, ["completion", shell], { credential: null });
      if (run.exit === 0 && run.stdout.trim().length > 20 && !run.wire.length) shells.push(shell);
      if (shell === "bash" && run.exit === 0) bashScript = run.stdout;
    }
    evidence.push({ kind: "text", summary: `completion scripts: ${shells.join(", ") || "none"}` });
    if (!bashScript) return ctx.fail("there is no bash completion script", evidence);
    // Run the bash script for real: a shim on PATH named like the binary, then the registered function.
    const bin = join(ctx.scratch, "bin");
    mkdirSync(bin, { recursive: true });
    const shim = join(bin, target.bin);
    writeFileSync(shim, `#!/bin/sh\nexec ${[target.command, ...target.prefix].map((word) => `'${word}'`).join(" ")} "$@"\n`);
    chmodSync(shim, 0o755);
    const fn = /complete\s+(?:-\S+\s+\S*\s+)*-F\s+(\S+)/.exec(bashScript)?.[1];
    if (!fn) return ctx.unknown("the bash script registers no completion function", evidence);
    const scriptFile = join(ctx.scratch, "completion.bash");
    writeFileSync(scriptFile, bashScript);
    const entryFile = join(ctx.scratch, "bash-completion-entry.bash");
    writeFileSync(entryFile, BASH_COMPLETION_ENTRY);
    const missingLibrary: string[] = [];
    const complete = (words: string[]): string[] => {
      const line = `source ${JSON.stringify(entryFile)}; source ${JSON.stringify(scriptFile)}; COMP_WORDS=(${[target.bin, ...words].map((word) => `'${word}'`).join(" ")}); COMP_CWORD=${words.length}; COMP_LINE='${[target.bin, ...words].join(" ")}'; COMP_POINT=\${#COMP_LINE}; ${fn} ${target.bin} '${words[words.length - 1] ?? ""}'; printf '%s\\n' "\${COMPREPLY[@]}"`;
      const result = spawnSync("bash", ["--norc", "--noprofile", "-c", line], { encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: ctx.scratch }, timeout: 20_000 });
      const missing = /(\S+): command not found/.exec(result.stderr ?? "")?.[1];
      if (missing && !missingLibrary.includes(missing)) missingLibrary.push(missing);
      return result.stdout.split("\n").map((word) => word.trim()).filter(Boolean);
    };
    const [resource, verb] = binding.argv;
    const verbs = complete([resource!, ""]);
    const flag = Object.values(binding.flags)[0];
    const flags = flag ? complete([resource!, verb!, flag.slice(0, 4)]) : [];
    const enumParam = opFacts(ctx, list)?.query.find((param) => param.enum?.length && binding.flags[param.name]);
    const enumFlag = enumParam ? binding.flags[enumParam.name] : undefined;
    const values = enumFlag ? complete([resource!, verb!, enumFlag, ""]) : [];
    evidence.push({ kind: "text", summary: `bash: after "${resource} " -> ${verbs.slice(0, 5).join(" ")}; after "${flag?.slice(0, 4)}" -> ${flags.slice(0, 4).join(" ")}; after "${enumFlag ?? "-"} " -> ${values.slice(0, 4).join(" ")}` });
    const problems: string[] = [];
    if (!verbs.includes(verb!)) problems.push("verbs are not completed");
    if (flag && !flags.some((word) => word.startsWith(flag))) problems.push("flags are not completed");
    const enumValues = enumParam?.enum ?? [];
    if (enumValues.length && !enumValues.every((value) => values.includes(value))) problems.push("enum values are not completed");
    if (shells.length < 4) problems.push(`no completion for ${["bash", "zsh", "fish", "powershell"].filter((shell) => !shells.includes(shell)).join(", ")}`);
    if (!verbs.includes(verb!) && (!flag || !flags.length)) {
      if (missingLibrary.length) return ctx.unknown(`the bash completion script needs ${missingLibrary.join(", ")} (a shell library this machine does not have), so it completes nothing here`, evidence);
      return ctx.fail(`bash completion completes nothing: ${problems.join("; ")}`, evidence);
    }
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass("completion for bash, zsh, fish and PowerShell; bash completes verbs, flags and enum values", evidence);
  },
  redFixtures: [
    {
      id: "completion-empty",
      describe: "the completion helper offers nothing",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("bin/harbor.mjs", "function completeWords(words) {", "function completeWords(words) {\n    if (words)\n        return [];", "complete nothing"));
      },
    },
  ],
});

export const criteria = [hlp1, hlp2, hlp3, hlp4, hlp5];
