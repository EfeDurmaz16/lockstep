/**
 * One exit code table for every judging command, and the rule that a judgment with
 * no evidence is not a pass.
 *
 *   0  ok           the command judged and found nothing
 *   1  finding      the command judged and found a disagreement
 *   2  cannot judge usage error, unreadable or placeholder input, unreachable server,
 *                   or nothing to compare
 *   3  reduced coverage  the change engine judged on its native fallback, not the pinned
 *                   differ (design-pr8 3.2): diff, pr-check, bump and demo-evolve.
 *
 * Exit 2 used to mean only "usage error". A run that compared nothing (an audit whose
 * clients did not load, a trust run the API never answered, a check on the init stub)
 * exited 0, so CI went green on no evidence. Each such run now exits 2 and prints the
 * next command to run. A bot or a CI step can tell "drift found" (1) from "fix the setup" (2).
 */
export const EXIT = { ok: 0, finding: 1, cannotJudge: 2, reducedCoverage: 3 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export interface CannotJudge {
  command: string;
  reason: string;
  /** Commands or edits to run next, most likely first. */
  next: string[];
}

export interface Judgment {
  exit: ExitCode;
  cannotJudge?: CannotJudge;
}

export function formatCannotJudge(verdict: CannotJudge): string {
  const lines = [`lockstep ${verdict.command} cannot judge: ${verdict.reason}.`];
  if (verdict.next.length) {
    lines.push("Next:");
    for (const step of verdict.next) lines.push(`  ${step}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Thrown where a command must stop before it runs. The CLI prints it and exits 2. */
export class CannotJudgeError extends Error {
  readonly verdict: CannotJudge;
  readonly exitCode = EXIT.cannotJudge;
  constructor(verdict: CannotJudge) {
    super(formatCannotJudge(verdict).trimEnd());
    this.name = "CannotJudgeError";
    this.verdict = verdict;
  }
}

function judged(findings: number): Judgment {
  return { exit: findings > 0 ? EXIT.finding : EXIT.ok };
}

function cannot(command: string, reason: string, next: string[]): Judgment {
  return { exit: EXIT.cannotJudge, cannotJudge: { command, reason, next } };
}

/* ------------------------------------------------------- audit and trust */

/**
 * What an engine run is to the exit table: the part of a verdict this file reads. audit and
 * trust run on the evidence engine, which makes the judgment itself (pass, fail, cannot judge).
 * This maps it onto the table and adds the next commands to a run that could not judge.
 */
export interface EngineResult {
  result: "pass" | "fail" | "cannot-judge";
  cannotJudge?: string;
}

/** The commands to run next when audit could not judge, read from the reason the engine gave. */
function auditNext(reason: string): string[] {
  // Reachability first, and the status as a whole number: the reason quotes the base URL, and a port such as
  // 34011 holds "401".
  if (/unreachable|cannot answer|not a URL/i.test(reason)) return ["check that --base-url is right and reachable from this machine", "lockstep audit --base-url <sandbox url>"];
  if (/token|credential|\b(401|403)\b/i.test(reason)) return ["export LOCKSTEP_TOKEN=<a token for this API>   (or the variable api.tokenEnv names)", "lockstep audit --base-url <sandbox url>"];
  if (/client/i.test(reason)) return ["lockstep adapt <npm-or-pypi-package> --language ts|py   (drafts the client an audit loads)", "open the file each client's path names and check that it imports, then: lockstep audit"];
  if (/scenario/i.test(reason)) return ["lockstep propose   (writes scenarios/proposed.yaml; set scenarios: to it)", "lockstep audit"];
  return ["lockstep audit --base-url <sandbox url>", "lockstep help audit"];
}

function trustNext(reason: string): string[] {
  // Reachability first, and the status as a whole number: the reason quotes the base URL, and a port such as
  // 34011 holds "401".
  if (/unreachable|cannot answer|not a URL/i.test(reason)) return ["check that --base-url is right and reachable from this machine", "lockstep trust --base-url <url>"];
  if (/token|credential|\b(401|403)\b/i.test(reason)) return ["export LOCKSTEP_TOKEN=<a token for this API>", "lockstep trust --base-url <url>"];
  return ["lockstep trust --base-url <url>   (default limit)", "lockstep audit   (scenarios create the ids that trust cannot invent)"];
}

/** Exit 0 on pass, 1 on a finding that fails the run, 2 with the reason and the next commands when nothing could be judged. */
export function judgeEngine(command: "audit" | "trust", run: EngineResult): Judgment {
  if (run.result === "pass") return judged(0);
  if (run.result === "fail") return judged(1);
  const reason = (run.cannotJudge ?? "nothing was compared").replace(/[.\s]+$/, "");
  return cannot(command, reason, command === "audit" ? auditNext(reason) : trustNext(reason));
}

/* ----------------------------------------------------------------- adapt */

export function judgeAdapt(input: {
  pkg: string;
  language: "ts" | "py";
  languageExplicit: boolean;
  mapped: number;
  total: number;
}): Judgment {
  if (input.mapped > 0) return judged(0);
  if (input.total === 0) {
    return cannot("adapt", "the spec has no operations to map", ["point --spec or api.spec at the API's real spec"]);
  }
  const other = input.language === "py" ? "ts" : "py";
  const ecosystem = input.language === "py" ? "PyPI" : "npm";
  return cannot(
    "adapt",
    `${input.pkg} (${ecosystem}) mapped 0 of ${input.total} operations, so no mapping was recorded`,
    input.languageExplicit
      ? [
          `pass --import <module> if ${input.pkg} imports under another name`,
          "or --exports <file> with the exported method names",
        ]
      : [
          `lockstep adapt ${input.pkg} --language ${other}   (the language was guessed as ${input.language})`,
          `pass --import <module> if ${input.pkg} imports under another name`,
        ],
  );
}

/* ----------------------------------------------------------------- check */

/**
 * A spec with no operations and no webhooks gives check nothing to compare: all four
 * claims pass vacuously and the run said PASS. A webhooks-only document still exits 0
 * (its claims say "no operations", and the corpus counts it as a pass), and a spec
 * whose only operations were omitted fails on the omissions (exit 1).
 */
export function judgeCheckScope(ir: {
  name: string;
  resources: readonly { operations: readonly unknown[] }[];
  webhooks?: { events: readonly unknown[] };
  omitted?: readonly unknown[];
}): Judgment | undefined {
  const operations = ir.resources.reduce((sum, resource) => sum + resource.operations.length, 0);
  if (operations > 0 || (ir.webhooks?.events.length ?? 0) > 0 || (ir.omitted?.length ?? 0) > 0) return undefined;
  return cannot("check", `the spec ("${ir.name}") declares no operations and no webhooks, so check has nothing to compare`, [
    "point api.spec at the file that declares your paths (lockstep init --force lists what it found)",
    "lockstep inspect   (shows what Lockstep read from the spec)",
  ]);
}

/* ----------------------------------------------------------- check --against */

export function judgeOracleCheck(report: { ok: boolean; findings: number; inconclusive: boolean }, refusedOmissions: boolean): Judgment {
  if (report.ok) return judged(0);
  // An omitted operation is a finding about the spec, the same as local check's FAIL.
  if (report.findings > 0 || refusedOmissions) return { exit: EXIT.finding };
  if (report.inconclusive) {
    return cannot("check", "the oracle comparison was inconclusive (see the reason above)", [
      "lockstep check --against <url> --limit <higher>   (when the limit left reads unprobed)",
      "lockstep check --against <url> --token-env <NAME>   (when the oracle refused the reads)",
    ]);
  }
  return { exit: EXIT.finding };
}

/* ------------------------------------------------------------- the table */

export interface ExitRow {
  code: ExitCode;
  name: string;
  meaning: string;
}

export const EXIT_TABLE: readonly ExitRow[] = [
  { code: 0, name: "ok", meaning: "The command ran and judged. Nothing disagreed." },
  { code: 1, name: "finding", meaning: "The command ran and judged. Something disagreed: a mismatch, a failed claim, an observed break, audit findings, or a `check` finding blamed on an SDK, the CLI, the MCP server or the API." },
  {
    code: 2,
    name: "cannot judge",
    meaning: "The command could not judge: a usage error, an unreadable or unsupported input, the init stub, an unreachable server, or nothing to compare. The output names the next command to run.",
  },
  {
    code: 3,
    name: "reduced coverage",
    meaning: "The change engine judged on its native fallback because the pinned oasdiff could not be had, and found nothing it could fail on. `diff`, `pr-check`, `bump` and `demo-evolve` return it; the first line of their output says REDUCED WIRE COVERAGE. `--engine native` makes the fallback a choice and returns 0.",
  },
];

export function formatExitTable(): string {
  return [
    "| Exit | Name | Meaning |",
    "| --- | --- | --- |",
    ...EXIT_TABLE.map((row) => `| ${row.code} | ${row.name} | ${row.meaning} |`),
  ].join("\n");
}
