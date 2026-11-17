import { randomBytes } from "node:crypto";
import type { Change, ImpactReport } from "../impact.js";

/**
 * Text a spec controls (the API title and version, schema, field and
 * operation names, enum values) ends up in stdout, the sticky comment, the
 * job summary, issues and pull requests. In GitHub Actions a stdout line that
 * starts with `::` is a workflow command, so a spec in a fork's pull request
 * could forge annotations or stop Lockstep's own. Two defenses:
 *
 *   1. oneLine collapses line breaks in every spec-derived name, so a name
 *      cannot start a line of its own in any output.
 *   2. CommandFence wraps the whole human output in a stop-commands block
 *      with a random token, and opens it only for Lockstep's own annotations.
 */

/** Line breaks of every kind, including the Unicode ones Markdown and some log viewers honor. */
const BREAKS = /[\r\n\v\f\u0085\u2028\u2029]+/g;
/** Other control characters, which have no business in a name and can hide text in a terminal. */
const CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f]/g;

export function oneLine(text: string): string {
  return text.replace(BREAKS, " ").replace(CONTROLS, "");
}

function oneLineValue(value: unknown): unknown {
  return typeof value === "string" ? oneLine(value) : value;
}

export function oneLineChange<T extends Change>(change: T): T {
  return {
    ...change,
    path: oneLine(change.path),
    ...(change.operationId !== undefined ? { operationId: oneLine(change.operationId) } : {}),
    ...(change.before !== undefined ? { before: oneLineValue(change.before) } : {}),
    ...(change.after !== undefined ? { after: oneLineValue(change.after) } : {}),
  };
}

/** The report with every name a spec controls on one line. Counts and kinds are unchanged. */
export function oneLineReport(report: ImpactReport): ImpactReport {
  const side = (row: ImpactReport["from"]): ImpactReport["from"] => ({ ...row, name: oneLine(row.name), version: oneLine(row.version) });
  return {
    ...report,
    from: side(report.from),
    to: side(report.to),
    changes: report.changes.map(oneLineChange),
    ...(report.omitted ? { omitted: report.omitted.map(oneLine) } : {}),
    ...(report.waived ? { waived: report.waived.map(oneLine) } : {}),
  };
}

/**
 * GitHub's stop-commands block: between `::stop-commands::<token>` and
 * `::<token>::` the runner runs no workflow command. The token is random per
 * run, as GitHub asks, so text inside the block cannot guess it and end the
 * block early.
 */
export class CommandFence {
  readonly token: string;
  private stopped = false;

  constructor(private readonly write: (text: string) => void, token = randomBytes(16).toString("hex")) {
    this.token = token;
  }

  stop(): void {
    if (this.stopped) return;
    this.write(`::stop-commands::${this.token}\n`);
    this.stopped = true;
  }

  resume(): void {
    if (!this.stopped) return;
    this.write(`::${this.token}::\n`);
    this.stopped = false;
  }
}
