/**
 * What the kit CLI prints (design-pr7 4.6, 5.6 Output mode and Errors). A terminal gets a table for a list and a key
 * and value view for one object, times relative to now; a pipe gets tab-separated values with a header when no
 * agent is detected, else JSON (decision D5); `--json` always wins and gives a list as {data, next} (decision D4);
 * `--raw` gives the API's own body. stdout carries only the result; warnings and errors go to stderr.
 *
 * Every cell and every message is text from the API or the spec, so each goes through untrusted("terminal") before
 * it is printed. JSON output escapes the characters JSON.stringify leaves raw (C1 controls, line and paragraph
 * separators, bidirectional and invisible format characters), so it stays the same value and prints nothing a
 * terminal acts on.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { CommandResult, Failure, NextStep, Warning } from "../core/result.js";
import type { InputRow, OperationRow, TableSource } from "../core/row.js";
import { untrusted } from "../core/sanitize.js";
import { isPlainObject } from "../core/shapes.js";
import { exitCodeFor } from "./help.js";
import type { GlobalFlags } from "./parse.js";

export type OutputMode = "table" | "detail" | "tsv" | "json" | "jsonl";

/** The output mode of one result. `agent` is the detected agent's name, when there is one. */
export function outputMode(globals: Pick<GlobalFlags, "json" | "jsonl" | "raw">, io: { stdoutIsTty: boolean; agent?: string }, row: Pick<OperationRow, "kind" | "page">): OutputMode {
  if (globals.json || globals.raw) return "json";
  if (globals.jsonl) return "jsonl";
  if (io.agent !== undefined) return "json";
  const list = row.page !== undefined || row.kind === "list";
  if (!io.stdoutIsTty) return "tsv";
  return list ? "table" : "detail";
}

// C1 controls, DEL, line and paragraph separators, bidirectional controls and other invisible format characters.
const UNSAFE_IN_JSON = /[\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;

/** JSON text that is safe to print on a terminal: the same value, with every character a terminal could act on escaped. */
export function jsonText(value: unknown, indent?: number): string {
  const text = JSON.stringify(value === undefined ? null : value, null, indent) ?? "null";
  return text.replace(UNSAFE_IN_JSON, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return JSON.stringify(value) ?? "";
};

/** One table cell: one safe line, cut to `max` characters. */
function cell(value: unknown, max: number): string {
  return untrusted(cellText(value), "terminal", { maxChars: max });
}

/** The most columns a list shows when its row chooses none. */
const MAX_COLUMNS = 6;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** "3 hours ago", "in 2 days", for an ISO time on a terminal. */
export function relativeTime(text: string, now: number): string | undefined {
  if (!ISO_TIME.test(text)) return undefined;
  const at = Date.parse(text);
  if (Number.isNaN(at)) return undefined;
  const seconds = Math.round((at - now) / 1000);
  const abs = Math.abs(seconds);
  const units: Array<[number, string]> = [[31_536_000, "year"], [2_592_000, "month"], [86_400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
  const [size, unit] = units.find(([limit]) => abs >= limit) ?? [1, "second"];
  const count = Math.max(1, Math.floor(abs / size));
  const words = `${count} ${unit}${count === 1 ? "" : "s"}`;
  return abs < 5 ? "just now" : seconds < 0 ? `${words} ago` : `in ${words}`;
}

/** The value with only the named fields (dotted paths) kept. */
export function pickFields(value: unknown, fields: readonly string[] | undefined): unknown {
  if (!fields?.length) return value;
  if (Array.isArray(value)) return value.map((item) => pickFields(item, fields));
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const parts = field.split(".");
    let at: unknown = value;
    for (const part of parts) at = isPlainObject(at) ? at[part] : undefined;
    if (at === undefined) continue;
    let into = out;
    for (const part of parts.slice(0, -1)) into = (isPlainObject(into[part]) ? into[part] : (into[part] = {})) as Record<string, unknown>;
    into[parts.at(-1)!] = at;
  }
  return out;
}

/** The --fields paths no item of the value has: a typo there would print empty rows and say nothing. */
export function unmatchedFields(items: readonly unknown[], fields: readonly string[] | undefined): string[] {
  if (!fields?.length || !items.length) return [];
  const has = (item: unknown, field: string): boolean => {
    let at: unknown = item;
    for (const part of field.split(".")) at = isPlainObject(at) ? at[part] : undefined;
    return at !== undefined;
  };
  return fields.filter((field) => !items.some((item) => has(item, field)));
}

/**
 * The columns of a list: the row's chosen columns, else the scalar fields of the first items, at most 6. The chosen
 * columns end with when a record was made; the fallback keeps that too: when none of its fields is a time, its last
 * column is the items' first time field (gh's tables keep UPDATED the same way).
 */
function columnsOf(items: readonly unknown[], row: Pick<OperationRow, "cli">, fields: readonly string[] | undefined): string[] {
  if (fields?.length) return [...fields];
  const present = new Set<string>();
  const times = new Set<string>();
  for (const item of items.slice(0, 20)) {
    if (!isPlainObject(item)) continue;
    for (const [name, value] of Object.entries(item)) {
      if (value === null || typeof value !== "object") present.add(name);
      if (typeof value === "string" && ISO_TIME.test(value)) times.add(name);
    }
  }
  const chosen = (row.cli.columns ?? []).filter((name) => present.has(name) || !items.length);
  if (chosen.length >= 2) return chosen;
  const out = [...chosen];
  for (const name of present) {
    if (out.length >= MAX_COLUMNS) break;
    if (!out.includes(name)) out.push(name);
  }
  const time = [...times][0];
  if (time !== undefined && !out.some((name) => times.has(name))) out.splice(Math.min(out.length, MAX_COLUMNS - 1), 1, time);
  return out;
}

const at = (item: unknown, column: string): unknown => {
  let value: unknown = item;
  for (const part of column.split(".")) value = isPlainObject(value) ? value[part] : undefined;
  return value;
};

/** A terminal table: a header, then one line per row, columns padded, long cells cut. */
export function renderTable(items: readonly unknown[], columns: readonly string[], now: number): string {
  if (!items.length) return "No results.\n";
  if (!columns.length) return `${items.map((item) => cell(item, 200)).join("\n")}\n`;
  const shown = items.map((item) => columns.map((column) => {
    const value = at(item, column);
    return typeof value === "string" ? (relativeTime(value, now) ?? cell(value, 48)) : cell(value, 48);
  }));
  const header = columns.map((column) => untrusted(column.toUpperCase(), "terminal", { maxChars: 48 }));
  const widths = header.map((title, index) => Math.max(title.length, ...shown.map((line) => line[index]!.length)));
  const line = (cells: readonly string[]): string => cells.map((text, index) => (index === cells.length - 1 ? text : text.padEnd(widths[index]!))).join("  ").trimEnd();
  return `${[line(header), ...shown.map(line)].join("\n")}\n`;
}

/** Tab-separated values with a header: tabs and line breaks inside a value become spaces. */
export function renderTsv(items: readonly unknown[], columns: readonly string[]): string {
  const value = (item: unknown, column: string): string => cell(at(item, column), 10_000).replace(/\t/g, " ");
  if (!columns.length) return `${items.map((item) => cell(item, 10_000)).join("\n")}${items.length ? "\n" : ""}`;
  return `${[columns.join("\t"), ...items.map((item) => columns.map((column) => value(item, column)).join("\t"))].join("\n")}\n`;
}

/** One object as key and value lines; nested values as one line of JSON. */
export function renderDetail(value: unknown, now: number): string {
  if (!isPlainObject(value)) return `${cell(value, 4000)}\n`;
  const entries = Object.entries(value);
  if (!entries.length) return "(empty)\n";
  const keys = entries.map(([name]) => untrusted(name, "terminal", { maxChars: 40 }));
  const width = Math.max(...keys.map((name) => name.length));
  return `${entries.map(([, item], index) => {
    const text = typeof item === "string" ? (relativeTime(item, now) ?? cell(item, 2000)) : cell(item, 2000);
    return `${keys[index]!.padEnd(width)}  ${text}`;
  }).join("\n")}\n`;
}

/**
 * The rows of a list result: the array itself (a collected list), else, for a list the API answers with an object,
 * the array at the row's items path or the one array property of the object.
 */
export function listItems(row: Pick<OperationRow, "kind" | "page" | "response">, data: unknown): unknown[] | undefined {
  if (row.page === undefined && row.kind !== "list") return undefined;
  if (Array.isArray(data)) return data;
  if (!isPlainObject(data)) return undefined;
  if (row.response.itemsPath?.length) {
    let at: unknown = data;
    for (const part of row.response.itemsPath) at = Array.isArray(at) && typeof part === "number" ? at[part] : isPlainObject(at) ? at[String(part)] : undefined;
    if (Array.isArray(at)) return at;
  }
  for (const name of ["data", "items", "results"]) if (Array.isArray(data[name])) return data[name] as unknown[];
  const arrays = Object.values(data).filter(Array.isArray);
  return arrays.length === 1 ? arrays[0]! : undefined;
}

/** The text of a successful result on stdout. */
/** `pretty`: indented JSON for a person at a terminal; a pipe gets one compact line. */
export function renderResult(result: Extract<CommandResult, { ok: true }>, row: OperationRow, mode: OutputMode, globals: GlobalFlags, now: number, options: { pretty: boolean } = { pretty: true }): string {
  const items = globals.raw ? undefined : listItems(row, result.data);
  const list = items !== undefined;
  const data = items ?? result.data;
  const next = result.meta.page?.next ?? null;
  const indent = options.pretty ? 2 : undefined;
  if (mode === "json") {
    if (globals.raw) return `${jsonText(data, indent)}\n`;
    if (list) return `${jsonText({ data: pickFields(data, globals.fields), next }, indent)}\n`;
    return `${jsonText(pickFields(data, globals.fields), indent)}\n`;
  }
  if (mode === "jsonl") {
    const items = list ? (data as unknown[]) : [data];
    return items.map((item) => `${jsonText(pickFields(item, globals.fields))}\n`).join("");
  }
  if (data === null || data === undefined || data === "") return mode === "tsv" ? "" : "Done.\n";
  if (list) {
    const items = data as unknown[];
    const columns = columnsOf(items, row, globals.fields);
    return mode === "tsv" ? renderTsv(items, columns) : renderTable(items, columns, now);
  }
  if (Array.isArray(data)) {
    const columns = columnsOf(data, row, globals.fields);
    return mode === "tsv" ? renderTsv(data, columns) : renderTable(data, columns, now);
  }
  const picked = pickFields(data, globals.fields);
  if (mode === "tsv") {
    if (!isPlainObject(picked)) return `${cell(picked, 10_000)}\n`;
    const columns = Object.keys(picked);
    return renderTsv([picked], columns);
  }
  return renderDetail(picked, now);
}

/** A warning as one stderr line (text), or one JSON line under --json. */
export function renderWarning(warning: Warning, json: boolean): string {
  if (json) return `${jsonText({ warning: { kind: warning.kind, message: warning.message } })}\n`;
  return `warning: ${untrusted(warning.message, "terminal", { maxChars: 300 })}\n`;
}

const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;
/** A shell word that reads back as `text`. */
export function shellWord(text: string): string {
  if (text !== "" && SHELL_SAFE.test(text)) return text;
  return `'${untrusted(text, "terminal", { maxChars: 200 }).replace(/'/g, `'\\''`)}'`;
}

function argOf(input: InputRow, args: NonNullable<NextStep["args"]>): unknown {
  switch (input.in) {
    case "path":
      return args.path?.[input.wire];
    case "query":
      return args.query?.[input.wire];
    case "header":
      return args.headers?.[input.wire];
    case "cookie":
      return args.cookies?.[input.wire];
    case "body":
      return isPlainObject(args.body) ? args.body[input.bodyPath?.[0] ?? input.wire] : undefined;
  }
}

/** A runnable command line for `row` with `args`; a required input with no value is shown as <name>. */
export function commandLine(bin: string, row: OperationRow, args: NextStep["args"] = {}, extra: readonly string[] = []): string {
  const words = [bin, ...row.cli.path];
  for (const input of row.inputs.filter((candidate) => candidate.position !== undefined).sort((a, b) => a.position! - b.position!)) {
    const value = argOf(input, args);
    words.push(value === undefined ? `<${input.wire}>` : shellWord(cellText(value)));
  }
  for (const input of row.inputs) {
    if (input.position !== undefined || !input.flag) continue;
    const value = argOf(input, args);
    if (value === undefined && !(input.required && !input.context)) continue;
    words.push(input.flag, value === undefined ? `<${input.wire}>` : shellWord(cellText(value)));
  }
  return [...words, ...extra].join(" ");
}

/** The next steps of a failure as command lines (an op step) or plain text (a text step). */
export async function nextLines(failure: Failure, bin: string, table: TableSource, current?: OperationRow): Promise<string[]> {
  const out: string[] = [];
  for (const step of failure.next) {
    if (step.op) {
      let row: OperationRow | undefined;
      try {
        row = step.op === current?.key ? current : await table.operation(step.op);
      } catch {
        row = undefined;
      }
      if (row) {
        const expect = failure.detail?.confirm === "typed" && typeof failure.detail.expect === "string" ? failure.detail.expect : undefined;
        const extra = step.op === current?.key && failure.reason === "confirmation_required" ? [expect === undefined ? "--yes" : `--yes=${shellWord(expect)}`] : [];
        out.push(commandLine(bin, row, step.args, extra));
        continue;
      }
    }
    if (step.text) out.push(untrusted(step.text, "terminal", { maxChars: 300 }));
  }
  return out;
}

/** The reason an error line carries: "action_required" when the caller must act and nothing was sent (an agent reads this). */
/** A problem with the command line itself is `action_required` (the caller fixes the call); the cause says which. */
function shownReason(failure: Failure): string {
  return failure.sent === "none" && ["usage", "validation", "context_missing"].includes(failure.reason) ? "action_required" : failure.reason;
}

const WRITE_FAILED_UNKNOWN = "The outcome is unknown: the write may have been applied. Check before sending it again.";

/** A failure on stderr: one JSON line under JSON output, else at most 8 lines a person reads. */
export async function renderFailure(failure: Failure, json: boolean, ctx: { bin: string; table: TableSource; row?: OperationRow; debug: boolean; warnings?: readonly Warning[]; subject?: string }): Promise<{ stderr: string; exit: number }> {
  const exit = exitCodeFor(failure.reason);
  const next = await nextLines(failure, ctx.bin, ctx.table, ctx.row);
  const retryAfterMs = typeof failure.detail?.retryAfterMs === "number" ? failure.detail.retryAfterMs : undefined;
  // A list that failed part way: the rows it had fetched (printed already under --jsonl) and where to resume.
  const fetched = typeof failure.detail?.fetched === "number" ? failure.detail.fetched : undefined;
  const resume = typeof failure.detail?.next === "string" ? failure.detail.next : undefined;
  // A write that reached the API and failed on its side may still have been applied.
  const unknownWrite = ctx.row !== undefined && ctx.row.safety.class !== "read" && failure.sent !== "none" && failure.reason !== "outcome_unknown" && (failure.status === undefined || failure.status >= 500);
  if (json) {
    const shown = shownReason(failure);
    const doc = {
      error: failure.message,
      reason: shown,
      ...(shown !== failure.reason ? { cause: failure.reason } : {}),
      message: failure.message,
      ...(failure.status !== undefined ? { status: failure.status } : {}),
      ...(failure.code !== undefined ? { code: failure.code } : {}),
      ...(failure.requestId !== undefined ? { request_id: failure.requestId } : {}),
      retryable: failure.retryable,
      ...(retryAfterMs !== undefined ? { retry_after: Math.ceil(retryAfterMs / 1000) } : {}),
      ...(failure.fields?.length ? { fields: failure.fields } : {}),
      next,
      sent: failure.sent,
      ...(unknownWrite ? { outcome: "unknown" } : {}),
      ...(fetched !== undefined ? { rows_fetched: fetched } : {}),
      ...(resume !== undefined ? { resume } : {}),
      ...(failure.idempotencyKey !== undefined ? { idempotency_key: failure.idempotencyKey } : {}),
      ...(ctx.warnings?.length ? { warnings: ctx.warnings.map((warning) => ({ kind: warning.kind, message: warning.message })) } : {}),
      exit_code: exit,
    };
    return { stderr: `${jsonText(doc)}\n`, exit };
  }
  const safe = (text: string): string => untrusted(text, "terminal", { maxChars: 400 });
  const about = failure.reason === "not_found" && ctx.subject && !failure.message.includes(ctx.subject.split(" ").at(-1)!) ? ` (${safe(ctx.subject)})` : "";
  const lines = [`error: ${safe(failure.message)}${about}`];
  for (const field of (failure.fields ?? []).slice(0, 3)) lines.push(`  ${safe(field.path)}: ${safe(field.message)}`);
  if ((failure.fields?.length ?? 0) > 3) lines.push(`  (and ${failure.fields!.length - 3} more)`);
  const facts = [failure.status !== undefined ? `status ${failure.status}` : "", failure.requestId !== undefined ? `request id ${safe(failure.requestId)}` : "", retryAfterMs !== undefined ? `retry after ${Math.ceil(retryAfterMs / 1000)} s` : "", failure.idempotencyKey !== undefined ? `idempotency key ${safe(failure.idempotencyKey)}` : ""].filter(Boolean);
  if (facts.length) lines.push(facts.join(", "));
  if (unknownWrite) lines.push(WRITE_FAILED_UNKNOWN);
  if (fetched !== undefined) lines.push(`${fetched} row${fetched === 1 ? "" : "s"} fetched before it stopped${resume ? `; resume with --next ${safe(resume)}` : ""}`);
  if (next.length) lines.push(`next: ${next[0]}`);
  if (ctx.debug && failure.detail) lines.push(`debug: ${jsonText(failure.detail)}`);
  return { stderr: `${lines.slice(0, 8).join("\n")}\n`, exit };
}
