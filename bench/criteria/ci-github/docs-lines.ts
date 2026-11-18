// ci-github/CG-03 (buyer-first, owner PR 2): the install line in docs/install.md, run where this repo
// is not, ends with `lockstep --version` exit 0. ci-github/CG-08 (owner PR 9): every `lockstep`
// command line in a workflow snippet under docs/ names a registry command and only flags it accepts.
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "../architecture/support.js";
import { registryRows } from "../registry-rows.js";
import { exitLine, proc } from "../security/support.js";
import { markdownWorkflows } from "./workflows.js";

/** Split a shell line into words, honoring single and double quotes (no expansion). */
export function shellWords(line: string): string[] {
  const out: string[] = [];
  let word = "";
  let quote: string | undefined;
  let has = false;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = undefined;
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      has = true;
    } else if (/\s/.test(char)) {
      if (has || word) out.push(word);
      word = "";
      has = false;
    } else word += char;
  }
  if (has || word) out.push(word);
  return out;
}

const WRAPPERS = new Set(["pnpm", "npx", "yarn", "bunx", "exec", "--yes", "-y"]);

/** The `lockstep ...` invocations in a shell script: words after `lockstep`, wrappers and env assignments skipped. */
export function lockstepInvocations(script: string): string[][] {
  const out: string[][] = [];
  for (const raw of script.replace(/\\\n/g, " ").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    for (const segment of line.split(/&&|\|\||;|\|/)) {
      const words = shellWords(segment.replace(/\s#.*$/, "").trim());
      let index = 0;
      while (index < words.length && (/^[A-Z_][A-Z0-9_]*=/.test(words[index]!) || WRAPPERS.has(words[index]!) || (words[index - 1] === "--package" && index > 0))) index += 1;
      while (index < words.length && words[index]!.startsWith("--package")) index += words[index] === "--package" ? 2 : 1;
      if (words[index] === "lockstep") out.push(words.slice(index + 1));
    }
  }
  return out;
}

/** The `run:` scripts of a workflow text. */
function runScripts(text: string): string[] {
  const out: string[] = [];
  try {
    const doc = parse(text) as { jobs?: Record<string, { steps?: Array<{ run?: unknown }> }> };
    for (const job of Object.values(doc.jobs ?? {})) for (const step of job?.steps ?? []) if (typeof step?.run === "string") out.push(step.run);
  } catch {
    /* an unparsable snippet holds no runnable line */
  }
  return out;
}

/** A shell word that is a workflow or shell expression gets a plain stand-in value. */
const concrete = (word: string): string => (/\$\{\{|\$[A-Za-z_{]/.test(word) ? "bench-value" : word);
const SENTINEL = "--bench-probe-flag";

export const cg08 = defineCriterion({
  id: "ci-github/CG-08",
  area: "ci-github",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const docs = join(ctx.subject.root, "docs");
    const rows = registryRows(ctx.subject.root) ?? [];
    if (rows.length === 0) return ctx.unknown("no command registry rows found");
    const names = new Set(rows.map((row) => row.name));
    const lines: Array<{ where: string; words: string[] }> = [];
    for (const name of existsSync(docs) ? readdirSync(docs).filter((file) => file.endsWith(".md")).sort() : []) {
      for (const workflow of markdownWorkflows(`docs/${name}`, readFileSync(join(docs, name), "utf8"))) {
        for (const script of runScripts(workflow.text)) for (const words of lockstepInvocations(script)) lines.push({ where: workflow.where, words });
      }
    }
    const evidence: EvidenceRef[] = [];
    if (lines.length === 0) return ctx.unknown("no lockstep command line in any workflow snippet under docs/", evidence);
    const bad: string[] = [];
    let unsure = 0;
    for (const { where, words } of lines) {
      const [command, ...args] = words.map(concrete);
      const shown = `lockstep ${words.join(" ")}`.slice(0, 120);
      if (!command || command.startsWith("-")) {
        evidence.push({ kind: "text", summary: `${where}: ${shown}: no command word` });
        bad.push(`${where}: ${shown}`);
        continue;
      }
      if (!names.has(command)) {
        evidence.push({ kind: "text", summary: `${where}: ${shown}: ${command} is not a registry command` });
        bad.push(`${where}: unknown command ${command}`);
        continue;
      }
      // The flag check runs before any command; two sentinels at the end make it stop there.
      const cwd = join(ctx.scratch, `probe-${lines.indexOf(lines.find((line) => line.words === words)!)}`);
      mkdirSync(cwd, { recursive: true });
      const probe = await ctx.tool.run(command, [...args, SENTINEL, SENTINEL], { cwd, timeoutMs: 30_000 });
      const rejected = /unknown flag (\S+)/.exec(probe.stderr)?.[1];
      if (probe.exit === 2 && rejected === SENTINEL) evidence.push({ kind: "exit", summary: `${where}: ${shown}: every flag accepted` });
      else if (probe.exit === 2 && rejected) {
        evidence.push({ kind: "exit", summary: `${where}: ${shown}: ${rejected} is not a flag of ${command}` });
        bad.push(`${where}: ${command} rejects ${rejected}`);
      } else {
        unsure += 1;
        evidence.push({ kind: "exit", summary: `${where}: ${shown}: the flag check did not answer (exit ${probe.exit})` });
      }
    }
    if (bad.length) return ctx.fail(`${bad.length} of ${lines.length} docs workflow lines name an unknown command or flag: ${bad.slice(0, 4).join("; ")}`, evidence);
    if (unsure) return ctx.unknown(`${unsure} of ${lines.length} lines could not be checked`, evidence);
    return ctx.pass(`all ${lines.length} lockstep lines in docs workflow snippets name a registry command and accepted flags`, evidence);
  },
  redFixtures: [
    {
      id: "renamed-flag",
      describe: "a docs workflow runs pr-check with a flag the command does not take",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "src/commands/index.ts": '  { name: "pr-check", group: "provider", load: lazy(() => import("./github.js")) },\n',
          "docs/github.md": "# GitHub\n\n```yaml\non: pull_request\njobs:\n  pr-check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: lockstep pr-check openapi.yaml --comment\n```\n",
          "tool/pr-check.json": JSON.stringify({ exit: 2, stderr: "unknown flag --comment for pr-check. Run lockstep help pr-check.\n" }),
        }),
    },
  ],
});

/** The install line of docs/install.md: the first shell line that fetches or runs Lockstep. */
export function installLine(markdown: string): string | undefined {
  for (const match of markdown.matchAll(/^```(?:bash|sh|shell|console)?\n([\s\S]*?)^```/gm)) {
    for (const raw of (match[1] ?? "").split("\n")) {
      const line = raw.replace(/^\$\s+/, "").trim();
      if (!line || line.startsWith("#")) continue;
      if (/\b(npx|npm|pnpm|yarn|bunx|bun|brew|curl|pipx|uvx)\b/.test(line) && /lockstep/.test(line)) return line;
    }
  }
  return undefined;
}

/** The same line, ending in `lockstep --version` instead of its first command. */
export function versionLine(line: string): string {
  const words = shellWords(line);
  const at = words.lastIndexOf("lockstep");
  return at === -1 ? `${line} && lockstep --version` : [...words.slice(0, at + 1), "--version"].join(" ");
}

/** Words that name a file only a checkout of this repo has. */
const localRef = (line: string): string | undefined => shellWords(line).find((word) => /^(\.{1,2}\/|\/|~\/)/.test(word) || /\.(tgz|tar\.gz)$/.test(word));

async function dockerReady(ctx: RunContext): Promise<boolean> {
  const info = await proc(ctx, "docker-info", "docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 15_000 });
  return info.exit === 0;
}

export const cg03 = defineCriterion({
  id: "ci-github/CG-03",
  area: "ci-github",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: ["tool", "fixture"],
  exemplarRefs: [],
  applies: (ctx) => (existsSync(join(ctx.subject.root, "docs", "install.md")) ? true : { na: "the tree has no docs/install.md" }),
  async run(ctx) {
    const line = installLine(readFileSync(join(ctx.subject.root, "docs", "install.md"), "utf8"));
    if (!line) return ctx.fail("docs/install.md has no install line (no shell line that fetches or runs lockstep)");
    const command = versionLine(line);
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `install line: ${line}; run as: ${command}` }];
    const local = localRef(line);
    if (local) {
      // No container is needed to see this: an empty directory with a fresh HOME and npm cache has no
      // copy of the file, exactly like a clean container. Nothing is fetched from a registry.
      const clean = join(ctx.scratch, "clean");
      const home = join(ctx.scratch, "home");
      mkdirSync(clean, { recursive: true });
      mkdirSync(home, { recursive: true });
      const run = await proc(ctx, "install-line", "sh", ["-c", command], { cwd: clean, env: { HOME: home, npm_config_cache: join(home, ".npm"), npm_config_update_notifier: "false", npm_config_fund: "false" }, timeoutMs: 120_000 });
      evidence.push({ kind: "exit", summary: exitLine(`in an empty directory with a fresh HOME`, run) });
      if (run.exit === 0 && /\d+\.\d+\.\d+/.test(run.stdout)) return ctx.pass(`the install line ends with lockstep --version exit 0 (${run.stdout.trim().split("\n").pop()})`, evidence);
      return ctx.fail(`the install line needs ${local}, which only a checkout of this repo has; outside it the line exits ${run.exit}`, evidence);
    }
    // A registry line runs only inside a throwaway container: it executes whatever the registry serves.
    if (!(await dockerReady(ctx))) return ctx.unknown("the install line installs from a registry and no container runtime is available to run it in isolation", evidence);
    const run = await proc(ctx, "install-line-container", "docker", ["run", "--rm", "node:26-slim", "sh", "-c", command], { timeoutMs: 600_000 });
    evidence.push({ kind: "exit", summary: exitLine("in a clean node:26-slim container", run) });
    if (run.exit === 0 && /\d+\.\d+\.\d+/.test(run.stdout)) return ctx.pass("the install line ends with lockstep --version exit 0 in a clean container", evidence);
    return ctx.fail(`the install line exits ${run.exit} in a clean container`, evidence);
  },
  redFixtures: [
    {
      id: "local-tarball",
      describe: "the install line needs a tarball only the repo checkout has",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "docs/install.md": "# Install\n\n```bash\nnpx --yes --package ./lockstep-9.9.9.tgz lockstep init\n```\n",
          "proc/install-line.json": JSON.stringify({ exit: 1, stderr: "npm error enoent ENOENT: no such file or directory, open './lockstep-9.9.9.tgz'\n" }),
        }),
    },
  ],
});
