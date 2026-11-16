/**
 * One exit code table for every judging command, and the rule that a judgment with
 * no evidence is not a pass.
 *
 *   0  ok           the command judged and found nothing
 *   1  finding      the command judged and found a disagreement
 *   2  cannot judge usage error, unreadable or placeholder input, unreachable server,
 *                   or nothing to compare
 *
 * Exit 2 used to mean only "usage error". A run that compared nothing (an audit with
 * no client, a trust run where every GET was a 404, a check on the init stub) exited
 * 0, so CI went green on no evidence. Each such run now exits 2 and prints the next
 * command to run. A bot or a CI step can tell "drift found" (1) from "fix the setup" (2).
 */
import type { AuditResult } from "./audit.js";
import type { TrustReport } from "./trust.js";

export const EXIT = { ok: 0, finding: 1, cannotJudge: 2 } as const;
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

/* ----------------------------------------------------------------- audit */

export interface AuditJudgeInput {
  result: Pick<AuditResult, "findings" | "runs" | "mode">;
  /** Clients the audit compared: configured published clients plus included generated ones. */
  clients: number;
  /** True when every finding is a harness failure and no client produced wire. */
  harnessCouldNotDrive: boolean;
  scenariosPath?: string;
}

export function judgeAudit(input: AuditJudgeInput): Judgment {
  const { result } = input;
  if (input.harnessCouldNotDrive) {
    return cannot("audit", "the harness could not drive any configured client, so no client was compared with HTTP", [
      "open the adapter each client's path names and wire the published SDK, then: lockstep audit",
    ]);
  }
  if (result.findings.length) return judged(result.findings.length);
  if (result.mode !== "live") {
    return cannot(
      "audit",
      result.mode
        ? `audit mode is ${result.mode}; only mode: live runs scenarios, so 0 scenarios ran`
        : "lockstep.yaml sets no audit mode; only mode: live runs scenarios, so 0 scenarios ran",
      [
        "set mode: live in lockstep.yaml",
        "lockstep propose   (writes scenarios/proposed.yaml; set scenarios: to it)",
        "lockstep audit --base-url <sandbox url>",
      ],
    );
  }
  if (!result.runs.length) {
    return cannot("audit", `${input.scenariosPath ?? "the scenario source"} has 0 scenarios, so nothing ran`, [
      "lockstep propose   (writes scenarios/proposed.yaml)",
      "lockstep audit",
    ]);
  }
  if (input.clients === 0) {
    return cannot("audit", `${result.runs.length} scenario${result.runs.length === 1 ? "" : "s"} ran against HTTP, but no client is configured, so no client was compared`, [
      "lockstep adapt <npm-or-pypi-package> --language ts|py   (drafts an adapter)",
      "add the adapter under clients: in lockstep.yaml (see docs/config.md), then: lockstep audit",
    ]);
  }
  return judged(0);
}

/* ----------------------------------------------------------------- trust */

function statusClass(status: number | undefined): string {
  if (status === undefined) return "no response";
  return String(status);
}

function statusBreakdown(probed: TrustReport["probed"]): string {
  const counts = new Map<string, number>();
  for (const probe of probed) {
    const key = statusClass(probe.status);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([status, n]) => `${n} x ${status}`).join(", ");
}

export function judgeTrust(
  report: Pick<TrustReport, "findings" | "coverage" | "probed">,
  context: { baseUrl?: string; tokenSet?: boolean } = {},
): Judgment {
  const blocking = report.findings.filter((finding) => finding.severity !== "informational");
  if (blocking.length) return judged(blocking.length);
  const base = context.baseUrl ? ` ${context.baseUrl}` : "";
  if (report.coverage.probeable === 0) {
    return cannot("trust", "the spec has no GET that trust can call without inventing an id or a required input", [
      "lockstep audit   (scenarios create the ids that trust cannot invent)",
      "lockstep check --against <url>",
    ]);
  }
  if (report.coverage.probed === 0 || report.probed.length === 0) {
    return cannot("trust", `--limit ${report.coverage.limit} probed none of ${report.coverage.probeable} GET operations`, [
      "lockstep trust   (default limit)",
    ]);
  }
  if (!report.probed.some((probe) => probe.status !== undefined)) {
    return cannot("trust", `no GET to${base} received an HTTP response`, [
      "check that --base-url is right and reachable from this machine",
      "lockstep trust --base-url <url>",
    ]);
  }
  const answered = report.probed.filter((probe) => probe.status !== undefined && probe.status >= 200 && probe.status < 300);
  if (answered.length === 0) {
    const statuses = report.probed.map((probe) => probe.status ?? 0);
    const allAuth = statuses.every((status) => status === 401 || status === 403);
    const allMissing = statuses.every((status) => status === 404);
    const next = allAuth
      ? [
          context.tokenSet ? "the token in LOCKSTEP_TOKEN was refused; check it is for this API and environment" : "export LOCKSTEP_TOKEN=<a token for this API>",
          "lockstep trust",
        ]
      : allMissing
        ? [
            "check --base-url: every probed path returned 404 (a missing prefix such as /v1 is common)",
            "or the spec does not describe the API at this URL",
            "lockstep trust --base-url <url>",
          ]
        : ["check --base-url and LOCKSTEP_TOKEN, then: lockstep trust"];
    return cannot(
      "trust",
      `no GET returned a 2xx response (${statusBreakdown(report.probed)}), so no response was compared with the spec`,
      next,
    );
  }
  return judged(0);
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

/* ----------------------------------------------------------- check --against */

export function judgeOracleCheck(report: { ok: boolean; findings: number; inconclusive: boolean }, refusedOmissions: boolean): Judgment {
  if (report.ok) return judged(0);
  // An omitted operation is a finding about the spec, the same as local check's FAIL.
  if (report.findings > 0 || refusedOmissions) return { exit: EXIT.finding };
  if (report.inconclusive) {
    return cannot("check", "the oracle comparison was inconclusive (see the reason above)", [
      "lockstep check --against <url> --limit <higher>   (when the limit left reads unprobed)",
      "lockstep check --against <url> --token <token>   (when the oracle refused the reads)",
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
  { code: 1, name: "finding", meaning: "The command ran and judged. Something disagreed: a mismatch, a failed claim, an observed break, audit findings, or operations Lockstep could not model." },
  {
    code: 2,
    name: "cannot judge",
    meaning: "The command could not judge: a usage error, an unreadable or unsupported input, the init stub, an unreachable server, or nothing to compare. The output names the next command to run.",
  },
];

export function formatExitTable(): string {
  return [
    "| Exit | Name | Meaning |",
    "| --- | --- | --- |",
    ...EXIT_TABLE.map((row) => `| ${row.code} | ${row.name} | ${row.meaning} |`),
  ].join("\n");
}
