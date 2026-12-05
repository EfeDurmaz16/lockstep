/**
 * The fence lint (design-pr7 decision 9 and 5.11). Every fenced block of a shipped document must be an include of a
 * tested example, byte for byte, or one of the four static kinds with its check. A fence that is neither, or one
 * whose text drifted from what it claims to be, is a problem; the docs renderer throws FenceLintError on any problem,
 * so generateKit stops before a file is written.
 *
 * Every fence counts, with or without a language: a reader runs a bare fence as readily as a tagged one.
 */
import { isDeepStrictEqual } from "node:util";
import type { ExampleSet } from "../../examples/render.js";
import type { ExampleLang } from "../../examples/types.js";
import { EXAMPLE_LANGS } from "../../examples/catalog.js";
import type { IdentityRow, KitTable } from "../../kit-runtime/core/row.js";
import { clientConfigs, installLines, installPlan, type ClientConfigs, type InstallPlan } from "../mcp/install.js";
import type { SurfaceContext } from "../registry.js";
import { STATIC_KINDS, type StaticKind } from "./include.js";

export type FenceProblemKind = "not-an-include" | "text-differs" | "unknown-example" | "stale-output" | "unknown-static-kind" | "env-not-in-identity" | "install-not-planned" | "mcp-config-invalid";

export interface FenceProblem {
  readonly file: string;
  /** 1-based line of the opening fence. */
  readonly line: number;
  readonly problem: FenceProblemKind;
  readonly detail: string;
}

export class FenceLintError extends Error {
  readonly problems: readonly FenceProblem[];
  constructor(problems: readonly FenceProblem[]) {
    const shown = problems.slice(0, 20).map((problem) => `  ${problem.file}:${problem.line} ${problem.problem}: ${problem.detail}`);
    const more = problems.length > shown.length ? [`  ... and ${problems.length - shown.length} more`] : [];
    super(`the docs hold ${problems.length} fence${problems.length === 1 ? "" : "s"} that ${problems.length === 1 ? "is" : "are"} neither an include of a tested example nor a checked static block:\n${[...shown, ...more].join("\n")}`);
    this.name = "FenceLintError";
    this.problems = Object.freeze([...problems]);
  }
}

export interface Fence {
  readonly line: number;
  readonly info: string;
  readonly body: string;
  /** The nearest non-blank line above the fence, trimmed. */
  readonly marker?: string;
}

/** Fenced blocks of a Markdown text: ``` or ~~~, closed by the same character at least as long. */
export function fencesOf(text: string): Fence[] {
  const lines = text.split("\n");
  const out: Fence[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const open = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/.exec(lines[at]!);
    if (!open) continue;
    const mark = open[1]!;
    const close = new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
    let end = at + 1;
    while (end < lines.length && !close.test(lines[end]!)) end += 1;
    let above = at - 1;
    while (above >= 0 && !lines[above]!.trim()) above -= 1;
    out.push({ line: at + 1, info: open[2]!.trim(), body: lines.slice(at + 1, end).join("\n"), ...(above >= 0 ? { marker: lines[above]!.trim() } : {}) });
    at = end;
  }
  return out;
}

/** The environment names a kit owns: the identity's, the fallback credential's, the context parameters'. */
export function identityEnvNames(identity: IdentityRow, context: KitTable["context"]): Set<string> {
  const names = new Set<string>([identity.credentialEnv, identity.baseUrlEnv, ...Object.values(identity.extraCredentialEnv), ...Object.values(identity.cliEnv)]);
  if (identity.auth.fallback) names.add(identity.auth.fallback.env);
  for (const row of context) names.add(row.env);
  return names;
}

export interface LintFacts {
  readonly examples: ExampleSet;
  readonly install: InstallPlan;
  /** The MCP client commands the docs print (Claude Code, Codex, VS Code): allowed in an install fence too. */
  readonly clients?: ClientConfigs;
  readonly identity: IdentityRow;
  readonly envNames: ReadonlySet<string>;
}

/** The facts every shipped document of one generation is linted against: the same for the docs, CLI.md and MCP.md. */
export function lintFactsOf(ctx: SurfaceContext): LintFacts {
  const install = installPlan(ctx.model.identity, ctx.inputs.options.registries);
  return {
    examples: ctx.examples,
    install,
    clients: clientConfigs(ctx.model.identity, install),
    identity: ctx.table.identity,
    envNames: identityEnvNames(ctx.table.identity, ctx.table.context),
  };
}

/** Lints `files` and throws FenceLintError on the first generation with a problem, so nothing is written. */
export function assertFences(files: ReadonlyMap<string, string>, facts: LintFacts): void {
  const problems = lintFences(files, facts);
  if (problems.length) throw new FenceLintError(problems);
}

function jsonEqual(text: string, value: unknown): boolean {
  try {
    return isDeepStrictEqual(JSON.parse(text), value);
  } catch {
    return false;
  }
}

function problemOf(fence: Fence, facts: LintFacts): { problem: FenceProblemKind; detail: string } | undefined {
  const marker = fence.marker ? /^<!--\s*(example|static):\s*(.*?)\s*-->$/.exec(fence.marker) : null;
  if (!marker) return { problem: "not-an-include", detail: `a ${fence.info || "bare"} fence with no <!-- example --> or <!-- static --> marker above it` };
  const args = marker[2]!.split(/\s+/).filter(Boolean);
  if (marker[1] === "example") {
    const [id, lang] = args as [string | undefined, string | undefined];
    if (!id || !lang || !EXAMPLE_LANGS.includes(lang as ExampleLang)) return { problem: "unknown-example", detail: `marker ${fence.marker}` };
    const snippet = facts.examples.snippet(id, lang as ExampleLang);
    if (snippet === undefined) return { problem: "unknown-example", detail: `no ${lang} example ${id}` };
    const same = lang === "mcp" ? jsonEqual(fence.body, JSON.parse(snippet)) : fence.body === snippet;
    return same ? undefined : { problem: "text-differs", detail: `the fence is not the tested ${lang} text of ${id}` };
  }
  const [kind, id] = args;
  if (!STATIC_KINDS.includes(kind as StaticKind)) return { problem: "unknown-static-kind", detail: `static kind ${JSON.stringify(kind)}` };
  const lines = fence.body.split("\n").map((line) => line.trim().replace(/^\$\s+/, "")).filter((line) => line && !line.startsWith("#"));
  switch (kind as StaticKind) {
    case "install": {
      const allowed = installLines(facts.install, facts.clients);
      const wrong = lines.filter((line) => !allowed.has(line));
      if (!lines.length || wrong.length) return { problem: "install-not-planned", detail: lines.length ? `not in the install plan: ${wrong.join("; ")}` : "an empty install fence" };
      return undefined;
    }
    case "env": {
      const names = [...fence.body.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/gm)].map((match) => match[1]!);
      const foreign = names.filter((name) => !facts.envNames.has(name));
      if (!names.length || foreign.length) return { problem: "env-not-in-identity", detail: names.length ? `not the kit's: ${foreign.join(", ")}` : "no NAME= line" };
      return undefined;
    }
    case "mcp-config": {
      let config: unknown;
      try {
        config = JSON.parse(fence.body);
      } catch {
        return { problem: "mcp-config-invalid", detail: "not JSON" };
      }
      if (!fence.body.includes(facts.identity.bins.mcp)) return { problem: "mcp-config-invalid", detail: `does not name ${facts.identity.bins.mcp}` };
      const foreign: string[] = [];
      const walk = (value: unknown): void => {
        if (!value || typeof value !== "object") return;
        for (const [key, item] of Object.entries(value)) {
          if (key === "env" && item && typeof item === "object" && !Array.isArray(item)) foreign.push(...Object.keys(item).filter((name) => !facts.envNames.has(name)));
          walk(item);
        }
      };
      walk(config);
      return foreign.length ? { problem: "env-not-in-identity", detail: `not the kit's: ${foreign.join(", ")}` } : undefined;
    }
    case "output": {
      const recording = id ? facts.examples.recording(id) : undefined;
      if (!recording) return { problem: "stale-output", detail: `no current recording of ${id ?? "(no id)"}` };
      return jsonEqual(fence.body, recording.result) ? undefined : { problem: "stale-output", detail: `the fence is not the recorded output of ${id}` };
    }
  }
}

/** Every problem of every fence of `files` (path to text): the .md files and llms-full.txt a kit ships. */
export function lintFences(files: ReadonlyMap<string, string>, facts: LintFacts): FenceProblem[] {
  const problems: FenceProblem[] = [];
  for (const [file, text] of files) {
    if (!file.endsWith(".md") && !file.endsWith("llms-full.txt")) continue;
    for (const fence of fencesOf(text)) {
      const problem = problemOf(fence, facts);
      if (problem) problems.push({ file, line: fence.line, ...problem });
    }
  }
  return problems;
}
