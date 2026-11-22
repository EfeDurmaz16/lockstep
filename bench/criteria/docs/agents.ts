// docs agent rows, read and run from what the subject ships. AG1 parses llms.txt against the
// llmstxt.org shape and resolves every link to a markdown page. AG2 finds AGENTS.md at the docs root,
// pulls the build, test and lint commands out of it and runs them in a fresh copy (kits only: bench
// does not run shell commands from a downloaded exemplar). AG3 parses every SKILL.md's frontmatter
// against the Agent Skills spec. AG5 lists the MCP server's tools and calls one into a 404. X4 looks
// for shipped agent evals: a prompt and a grader per task, and results kept per release.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parse } from "yaml";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { noServer } from "../mcp/shape.js";
import { operationSurface, routeFor, withMcp } from "../mcp/support.js";
import { carriesRepo, docRoot, DOCS_SCOPE, headingsOf, readText, REPO_SCOPE, scriptOf } from "./probe.js";
import { ref } from "./refs.js";

const SKIP = /(^|\/)(node_modules|\.git|dist|build|vendor|_vendor|ecosystem-tests|\.venv|__pycache__)(\/|$)/;

interface LlmsCheck {
  h1: boolean;
  summary: boolean;
  sections: number;
  links: number;
  broken: string[];
  notMarkdown: string[];
}

/** llms.txt per llmstxt.org: an H1, a blockquote summary, H2 sections of `- [name](url)` links. */
function checkLlms(text: string, dir: string): LlmsCheck {
  const lines = text.split("\n");
  const firstLine = lines.find((line) => line.trim()) ?? "";
  const h1 = /^#\s+\S/.test(firstLine);
  const afterH1 = lines.slice(lines.indexOf(firstLine) + 1).find((line) => line.trim()) ?? "";
  const summary = /^>\s*\S/.test(afterH1);
  const sections = lines.filter((line) => /^##\s+\S/.test(line)).length;
  const links: string[] = [];
  for (const line of lines) {
    const match = /^\s*[-*]\s*\[[^\]]+\]\(([^)\s]+)\)/.exec(line);
    if (match) links.push(match[1]!);
  }
  const broken: string[] = [];
  const notMarkdown: string[] = [];
  for (const link of links) {
    const target = link.split("#")[0]!;
    if (/^https?:/i.test(target)) {
      if (!/\.(md|txt)$/i.test(new URL(target).pathname)) notMarkdown.push(link);
      continue;
    }
    if (!target) continue;
    const path = join(dir, target);
    if (!existsSync(path)) broken.push(link);
    else if (!/\.(md|mdx|txt)$/i.test(target)) notMarkdown.push(link);
  }
  return { h1, summary, sections, links: links.length, broken, notMarkdown };
}

export const ag1 = defineCriterion({
  id: "docs/AG1",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("README.md", 1, "docs.stripe.com/llms.txt: every link ends in .md")],
  applies(ctx) {
    return ctx.subject.manifest?.operations.length ? true : { na: "the subject documents no API" };
  },
  async run(ctx) {
    const dir = docRoot(ctx.subject.root);
    const text = readText(join(dir, "llms.txt"));
    if (text === undefined) return ctx.subject.kind === "exemplar" ? ctx.unknown(`no llms.txt in the package or repository; ${DOCS_SCOPE}`) : ctx.fail("the subject ships no llms.txt at its docs root");
    const check = checkLlms(text, dir);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `llms.txt: H1 ${check.h1}, blockquote summary ${check.summary}, ${check.sections} H2 sections, ${check.links} links, ${check.broken.length} missing targets, ${check.notMarkdown.length} not markdown${check.broken.length ? ` (${check.broken.slice(0, 3).join(", ")})` : ""}` }];
    if (!check.h1 || !check.sections || !check.links) return ctx.fail(`llms.txt does not follow the spec: ${[!check.h1 ? "no H1" : "", !check.sections ? "no H2 sections" : "", !check.links ? "no link lists" : ""].filter(Boolean).join(", ")}`, evidence);
    const gaps = [...(check.summary ? [] : ["no blockquote summary after the H1"]), ...(check.broken.length ? [`${check.broken.length} links point at nothing`] : []), ...(check.notMarkdown.length ? [`${check.notMarkdown.length} links are not markdown`] : [])];
    if (gaps.length) return ctx.partial(`llms.txt parses, but ${gaps.join("; ")}`, evidence);
    return ctx.pass(`llms.txt follows the spec and its ${check.links} links all resolve to markdown pages`, evidence);
  },
  redFixtures: [
    {
      id: "llms-without-links",
      describe: "llms.txt is a paragraph with no H1 or link lists",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("llms.txt", "Harbor SDK. See the README.\n", "llms.txt is prose only"));
      },
    },
  ],
});

/** Commands AGENTS.md lists for build, test, lint or check: inline code and fenced shell lines. */
function agentCommands(text: string): string[] {
  const out: string[] = [];
  const program = /^(\.\/[\w./-]+|npm|pnpm|yarn|npx|node|python3?|pip3?|uv|go|cargo|make|bash|sh|pytest|tox|nox|ruff|mypy|tsc|vitest|jest|deno|bun|[a-z][\w-]*)\s/;
  const relevant = /\b(test|build|lint|check|typecheck|format|verify|smoke)\b/i;
  const lines = text.split("\n");
  let fenced = false;
  let shell = false;
  for (const [index, line] of lines.entries()) {
    const fence = /^\s*```(\w*)/.exec(line);
    if (fence) {
      fenced = !fenced;
      shell = fenced && /^(sh|bash|shell|console|zsh)?$/.test(fence[1] ?? "");
      continue;
    }
    if (fenced) {
      const command = line.replace(/^\s*\$\s*/, "").trim();
      const heading = headingsOf(lines.slice(0, index).join("\n")).pop()?.text ?? "";
      if (shell && command && !command.startsWith("#") && program.test(`${command} `) && relevant.test(`${heading} ${command}`)) out.push(command);
      continue;
    }
    // Inline code counts on a list item or a labelled line ("Test: `npm test`"), not inside prose.
    if (!relevant.test(line) || !/^\s*([-*]|\d+\.)\s|^\s*\**(test|build|lint|check|typecheck)\**\s*:/i.test(line)) continue;
    for (const match of line.matchAll(/`([^`]+)`/g)) {
      const command = match[1]!.trim();
      if (program.test(`${command} `) && /\s/.test(command)) out.push(command);
      else if (/^(npm|pnpm|yarn|make|pytest|tox|go)\b/.test(command)) out.push(command);
    }
  }
  return [...new Set(out)];
}

export const ag2 = defineCriterion({
  id: "docs/AG2",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  timeoutMs: 600_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("AGENTS.md", 1, "repository guidance with the canonical test, lint and build commands")],
  applies(ctx) {
    return ctx.subject.manifest?.packages.ts || ctx.subject.manifest?.packages.python || ctx.subject.manifest?.packages.go ? true : { na: "the subject ships no SDK repository" };
  },
  async run(ctx) {
    const dir = docRoot(ctx.subject.root);
    const text = readText(join(dir, "AGENTS.md"));
    if (text === undefined) return carriesRepo(ctx.subject) ? ctx.fail("the subject ships no AGENTS.md at its root") : ctx.unknown(`no AGENTS.md in the package; ${REPO_SCOPE}`);
    const commands = agentCommands(text);
    const headings = headingsOf(text).map((heading) => heading.text);
    const map = headings.some((heading) => /\b(map|layout|structure|architecture|surface|where|files|code)\b/i.test(heading));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `AGENTS.md: ${commands.length} build, test or lint commands (${commands.slice(0, 5).join("; ") || "none"}); a code map section ${map}` }];
    if (!commands.length) return ctx.fail("AGENTS.md lists no build, test or lint command", evidence);
    if (ctx.subject.kind !== "kit") return ctx.unknown(`AGENTS.md lists ${commands.length} commands; bench does not run shell commands from a downloaded exemplar, so whether they run in a fresh clone is not measured`, evidence);
    // A fresh copy, a private HOME and venv on PATH, no network: what a coding agent gets in a clean clone.
    const copy = join(ctx.scratch, "fresh");
    cpSync(dir, copy, { recursive: true, filter: (source) => !/(^|\/)(node_modules|\.venv|__pycache__)(\/|$)/.test(source) });
    const home = join(ctx.scratch, "home");
    mkdirSync(home, { recursive: true });
    const venv = join(ctx.scratch, "venv");
    await runProcess("python3", ["-m", "venv", venv], { timeoutMs: 120_000 });
    const env: Record<string, string> = {
      PATH: [join(venv, "bin"), dirname(process.execPath), "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"].join(":"),
      HOME: home,
      TMPDIR: ctx.scratch,
      npm_config_cache: join(ctx.scratch, "npm-cache"),
      PIP_CACHE_DIR: join(ctx.scratch, "pip-cache"),
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost,::1",
      PIP_NO_INDEX: "1",
    };
    const results: Array<{ command: string; exit: number | null; offline: boolean }> = [];
    for (const command of commands.slice(0, 8)) {
      const run = await runProcess("/bin/bash", ["-c", command], { cwd: copy, env, timeoutMs: 180_000 });
      const out = `${run.stdout}\n${run.stderr}`;
      const offline = run.exit !== 0 && /ENOTFOUND|EAI_AGAIN|ProxyError|ECONNREFUSED 127\.0\.0\.1:9|Could not find a version that satisfies|No matching distribution|network is unreachable|getaddrinfo/i.test(out);
      results.push({ command, exit: run.exit, offline });
    }
    evidence.push({ kind: "exit", summary: results.map((result) => `${result.command.slice(0, 50)} -> exit ${result.exit}${result.offline ? " (needs the network)" : ""}`).join("; ") });
    const failed = results.filter((result) => result.exit !== 0 && !result.offline);
    const offline = results.filter((result) => result.offline);
    const ok = results.filter((result) => result.exit === 0);
    if (!ok.length && failed.length) return ctx.fail(`none of the ${results.length} AGENTS.md commands runs in a fresh copy (${failed.slice(0, 3).map((result) => `${result.command} exit ${result.exit}`).join("; ")})`, evidence);
    if (failed.length) return ctx.partial(`${failed.length} of ${results.length} AGENTS.md commands fail in a fresh copy (${failed.slice(0, 3).map((result) => `${result.command} exit ${result.exit}`).join("; ")})`, evidence);
    if (offline.length) return ctx.unknown(`${ok.length} commands run; ${offline.length} need the network bench does not give them (${offline.map((result) => result.command).join("; ")})`, evidence);
    if (!map) return ctx.partial(`all ${ok.length} commands run, but AGENTS.md has no code map`, evidence);
    return ctx.pass(`all ${ok.length} AGENTS.md commands exit 0 in a fresh copy, and it carries a code map`, evidence);
  },
  redFixtures: [
    {
      id: "agents-commands-broken",
      describe: "AGENTS.md lists test commands that cannot run",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("AGENTS.md", "# Agent notes\n\n## Commands\n\n- Test: `npm run bench-no-such-script`\n- Lint: `node ./bench-missing-linter.mjs`\n", "AGENTS.md commands point at nothing"));
      },
    },
  ],
});

interface SkillCheck {
  file: string;
  problems: string[];
}

/** Agent Skills frontmatter: name (lowercase, hyphens, 64 max, equals the folder) and description (1024 max). */
function checkSkill(file: string, text: string): SkillCheck {
  const problems: string[] = [];
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) return { file, problems: ["no YAML frontmatter"] };
  let front: Record<string, unknown> = {};
  try {
    front = (parse(match[1]!) ?? {}) as Record<string, unknown>;
  } catch (error) {
    return { file, problems: [`frontmatter does not parse: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`] };
  }
  const name = front.name;
  const folder = basename(dirname(file));
  if (typeof name !== "string" || !name) problems.push("no name");
  else {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) problems.push(`name ${name} is not lowercase-hyphen up to 64 chars`);
    if (name !== folder) problems.push(`name ${name} differs from its folder ${folder}`);
  }
  const description = front.description;
  if (typeof description !== "string" || !description.trim()) problems.push("no description");
  else if (description.length > 1024) problems.push(`description is ${description.length} chars (over 1024)`);
  else if (!/\b(use (it )?when|when (a|the|you)|use for|use this)\b/i.test(description)) problems.push("the description does not say when to use it");
  return { file, problems };
}

/** SKILL.md files under the docs root (relative paths), outside build and vendored dirs. */
function skillFiles(root: string): string[] {
  return listFiles(docRoot(root), (rel) => SKIP.test(rel)).filter((file) => basename(file) === "SKILL.md");
}

export const ag3 = defineCriterion({
  id: "docs/AG3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("README.md", 1, "stripe agent-toolkit skills/*/SKILL.md with name and description frontmatter")],
  // The rule is about the form of the skills a subject ships; it does not ask every SDK to ship skills.
  // A subject with no SKILL.md has no such surface (AUTHORING rule 7), like AG5 without an MCP server.
  applies(ctx) {
    if (!ctx.subject.manifest?.operations.length) return { na: "the subject documents no API" };
    return skillFiles(ctx.subject.root).length ? true : { na: "the subject ships no Agent Skills (no SKILL.md)" };
  },
  async run(ctx) {
    const dir = docRoot(ctx.subject.root);
    const skills = skillFiles(ctx.subject.root);
    if (!skills.length) return ctx.unknown("the subject ships no SKILL.md");
    const checks = skills.map((file) => checkSkill(join(dir, file), readFileSync(join(dir, file), "utf8")));
    const bad = checks.filter((check) => check.problems.length);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${skills.length} SKILL.md files; ${bad.length} break the spec${bad.length ? ` (${bad.slice(0, 3).map((check) => `${check.file.slice(dir.length + 1)}: ${check.problems.join(", ")}`).join("; ")})` : ""}` }];
    if (bad.length === checks.length) return ctx.fail(`none of the ${skills.length} skills follows the Agent Skills spec`, evidence);
    if (bad.length) return ctx.partial(`${bad.length} of ${skills.length} skills break the Agent Skills spec`, evidence);
    return ctx.pass(`all ${skills.length} skills carry valid Agent Skills frontmatter`, evidence);
  },
  redFixtures: [
    {
      id: "skill-without-frontmatter",
      describe: "every SKILL.md starts with a heading, not frontmatter",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["skills/*/SKILL.md"], /^---\n[\s\S]*?\n---\n/, "", "drop the frontmatter"));
      },
    },
  ],
});

export const ag5 = defineCriterion({
  id: "docs/AG5",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("README.md", 444, "read-only and annotated tools")],
  applies: noServer,
  async run(ctx) {
    const surface = await operationSurface(ctx).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
    if (!surface || "error" in surface) return ctx.unknown(`the MCP server's tools could not be listed: ${surface && "error" in surface ? surface.error.slice(0, 160) : "no operation tools"}`);
    const hints = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
    const annotated = surface.tools.filter((tool) => hints.every((hint) => typeof tool.annotations?.[hint] === "boolean"));
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${surface.tools.length} tools${surface.args.length ? ` (with ${surface.args.join(" ")})` : ""}: ${annotated.length} carry all four hints` }];
    const wrong: string[] = [];
    for (const name of ["delete", "get", "list"] as const) {
      const role = ctx.role(name);
      const tool = role ? surface.byKey.get(role.opKey) : undefined;
      if (!tool) continue;
      if (name === "delete" && tool.annotations?.destructiveHint !== true) wrong.push(`${tool.name} deletes but is not destructiveHint`);
      if (name !== "delete" && tool.annotations?.readOnlyHint !== true) wrong.push(`${tool.name} reads but is not readOnlyHint`);
    }
    const role = ctx.role("get") ?? ctx.role("list");
    let isError: boolean | undefined;
    if (role) {
      const outcome = await withMcp(ctx, { args: surface.args }, async (session) => {
        const route = await routeFor(ctx, session, role.opKey);
        return route ? session.call(route.tool, route.args(role.args), { script: scriptOf(role, [role.error(404, { requestId: "req_ag5" })]) }) : undefined;
      }).catch(() => undefined);
      if (outcome) {
        isError = Boolean(outcome.result?.isError) && !outcome.error;
        evidence.push({ kind: "result", summary: `a 404 behind ${role.opKey}: ${outcome.error ? `JSON-RPC error ${outcome.error.code}` : outcome.result ? `tool result isError ${outcome.result.isError === true}` : "no reply"}` });
      }
    }
    if (!annotated.length) return ctx.fail(`no MCP tool carries the four annotations (readOnlyHint, destructiveHint, idempotentHint, openWorldHint)`, evidence);
    if (isError === false) return ctx.fail("an API 404 comes back as a protocol error or a success, not an isError tool result", evidence);
    const gaps = [...(annotated.length < surface.tools.length ? [`${surface.tools.length - annotated.length} of ${surface.tools.length} tools miss a hint`] : []), ...wrong, ...(isError === undefined ? ["the 404 call could not be made"] : [])];
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`all ${surface.tools.length} tools carry the four hints with the right read and delete values, and a 404 is an isError result`, evidence);
  },
  redFixtures: [
    {
      id: "no-annotations",
      describe: "the MCP server lists tools without annotations",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["bin/harbor-mcp.mjs", "dist/mcp-server.mjs"], /function annotationsOf\(([^)]*)\) \{/g, "function annotationsOf($1) { return { title };", "tools carry a title and no hints"));
      },
    },
  ],
});

/** Eval tasks a subject ships: a dir holding a prompt file, and whether it also holds a grader. */
function evalTasks(root: string): Array<{ dir: string; grader: boolean }> {
  const files = listFiles(root, (rel) => SKIP.test(rel));
  const prompts = files.filter((file) => /(^|\/)(PROMPT|prompt|task|TASK)\.(md|txt)$/.test(file) && /(^|\/)(evals?|agent-?evals?|benchmarks?)\//i.test(file));
  return prompts.map((file) => {
    const dir = dirname(file);
    const grader = files.some((other) => dirname(other) === dir && /^(EVAL|eval|grader|grade|check)\.(ts|js|mjs|py|sh)$/.test(basename(other)));
    return { dir, grader };
  });
}

export const x4 = defineCriterion({
  id: "docs/X4",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 1, "vercel/vercel packages/cli/evals: PROMPT.md plus EVAL.ts per task (rubric-docs.md X4)")],
  applies(ctx) {
    return ctx.subject.manifest?.operations.length ? true : { na: "the subject has no API surface to evaluate agents on" };
  },
  async run(ctx) {
    const dir = docRoot(ctx.subject.root);
    const tasks = evalTasks(dir);
    const graded = tasks.filter((task) => task.grader);
    const results = listFiles(dir, (rel) => SKIP.test(rel)).filter((file) => /(^|\/)(evals?|agent-?evals?)\/.*(results?|RESULTS)[^/]*\.(json|md|jsonl)$/i.test(file));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${tasks.length} eval tasks with a prompt, ${graded.length} with a grader; ${results.length} result files` }];
    if (!tasks.length && !carriesRepo(ctx.subject)) return ctx.unknown(`no agent evals in the package; ${REPO_SCOPE}`, evidence);
    if (!graded.length) return ctx.fail(tasks.length ? `${tasks.length} eval prompts ship with no grader` : "the subject ships no agent evals (a prompt and a grader per task)", evidence);
    if (graded.length < 3 || !results.length) return ctx.partial(`${graded.length} graded eval tasks ship${results.length ? "" : ", with no results kept per release"}`, evidence);
    return ctx.pass(`${graded.length} graded eval tasks ship with results kept per release`, evidence);
  },
  redFixtures: [
    {
      id: "prompts-without-graders",
      describe: "an eval task ships its prompt and no grader",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        // A new dir: the writeFile mutation writes into dirs that exist, so the task dir is made on a copy.
        const copy = await fx.copy(base);
        mkdirSync(join(copy.root, "evals", "list-orders"), { recursive: true });
        writeFileSync(join(copy.root, "evals", "list-orders", "PROMPT.md"), "List the three newest orders.\n");
        return copy;
      },
    },
  ],
});

export const agentCriteria = [ag1, ag2, ag3, ag5, x4];

