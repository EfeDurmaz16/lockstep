import type { KitConstants } from "./descriptor.ts";
import { envValue } from "./platform.ts";

// The logger option and the <PREFIX>_LOG level (design 4.12, C.1). Levels in order: off, error, warn, info,
// debug. The default is warn, so deprecation notices reach the developer; <PREFIX>_LOG overrides the default,
// an explicit logLevel overrides both. Callers redact before they log: no line here carries a credential.

export type LogLevel = "off" | "error" | "warn" | "info" | "debug";

export interface Logger {
  error(message: string, ...rest: unknown[]): void;
  warn(message: string, ...rest: unknown[]): void;
  info(message: string, ...rest: unknown[]): void;
  debug(message: string, ...rest: unknown[]): void;
}

const ORDER: readonly LogLevel[] = ["off", "error", "warn", "info", "debug"];

export function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === "string" && (ORDER as readonly string[]).includes(value);
}

/** The level a client logs at: the option, else <PREFIX>_LOG, else warn. */
export function logLevelOf(constants: KitConstants, option: LogLevel | undefined): LogLevel {
  if (option) return option;
  const env = envValue(constants.logEnv)?.toLowerCase();
  return isLogLevel(env) ? env : "warn";
}

/** A logger that drops lines below the level and prefixes each with the product name. */
export class LevelLogger {
  private readonly level: LogLevel;
  private readonly sink: Logger;
  private readonly prefix: string;
  constructor(level: LogLevel, sink: Logger, prefix: string) {
    this.level = level;
    this.sink = sink;
    this.prefix = prefix;
  }
  enabled(level: Exclude<LogLevel, "off">): boolean {
    return ORDER.indexOf(level) <= ORDER.indexOf(this.level) && this.level !== "off";
  }
  log(level: Exclude<LogLevel, "off">, message: string, details?: Record<string, unknown>): void {
    if (!this.enabled(level)) return;
    const line = `[${this.prefix}] ${message}`;
    if (details) this.sink[level](line, details);
    else this.sink[level](line);
  }
}

/** The console of the host, or a logger that drops everything where there is none. */
export function consoleLogger(): Logger {
  const sink = (globalThis as { console?: Partial<Logger> }).console;
  const pick = (level: keyof Logger): ((message: string, ...rest: unknown[]) => void) => {
    const fn = sink?.[level];
    return typeof fn === "function" ? fn.bind(sink) : () => undefined;
  };
  return { error: pick("error"), warn: pick("warn"), info: pick("info"), debug: pick("debug") };
}
