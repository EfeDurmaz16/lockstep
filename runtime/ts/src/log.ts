// The logger option and the <PREFIX>_LOG level (CONSTANTS.logEnv). R.1 fixes the module and its types;
// stage C.1 writes redacted debug lines through it.

export type LogLevel = "off" | "error" | "warn" | "info" | "debug";

export interface Logger {
  error(message: string, ...rest: unknown[]): void;
  warn(message: string, ...rest: unknown[]): void;
  info(message: string, ...rest: unknown[]): void;
  debug(message: string, ...rest: unknown[]): void;
}
