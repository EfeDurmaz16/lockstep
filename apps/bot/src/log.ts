// Structured logging with a closed set of fields. There is no free-form
// object argument, so a payload, a header map, a token, or the private key
// cannot be logged by accident: the type does not accept them. Strings are
// trimmed and stripped of control characters because some of them (the
// delivery id, event name) come from unauthenticated headers.

export type LogLevel = "info" | "warn" | "error";

export type LogFields = {
  delivery?: string | undefined;
  event?: string | undefined;
  action?: string | undefined;
  installation?: number | undefined;
  repo?: string | undefined;
  workflow?: string | undefined;
  trigger?: string | undefined;
  dispatchId?: string | undefined;
  reason?: string | undefined;
  status?: number | undefined;
  count?: number | undefined;
  runId?: number | undefined;
  detail?: string | undefined;
};

export type LogLine = { level: LogLevel; msg: string } & LogFields;

export interface Logger {
  log(level: LogLevel, msg: string, fields?: LogFields): void;
}

const MAX_FIELD = 200;

export function cleanLogText(value: string): string {
  // eslint-disable-next-line no-control-regex
  const stripped = value.replace(/[\u0000-\u001f\u007f]/g, " ");
  return stripped.length > MAX_FIELD ? `${stripped.slice(0, MAX_FIELD)}...` : stripped;
}

export function toLogLine(level: LogLevel, msg: string, fields: LogFields = {}): LogLine {
  const line: LogLine = { level, msg: cleanLogText(msg) };
  for (const [key, value] of Object.entries(fields) as [keyof LogFields, LogFields[keyof LogFields]][]) {
    if (value === undefined) continue;
    (line as Record<string, unknown>)[key] = typeof value === "string" ? cleanLogText(value) : value;
  }
  return line;
}

export class ConsoleLogger implements Logger {
  log(level: LogLevel, msg: string, fields?: LogFields): void {
    const line = JSON.stringify(toLogLine(level, msg, fields));
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  }
}

export class MemoryLogger implements Logger {
  readonly lines: LogLine[] = [];
  log(level: LogLevel, msg: string, fields?: LogFields): void {
    this.lines.push(toLogLine(level, msg, fields));
  }
  text(): string {
    return this.lines.map((line) => JSON.stringify(line)).join("\n");
  }
}
