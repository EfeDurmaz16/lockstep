/**
 * The `sdk:` block of lockstep.yaml (design-pr6 4.3). Every key is optional.
 * src/project.ts parses it with parseSdkConfig when it loads the file;
 * clientConfigOf carries it to planClient (A4), so planClient stays the one
 * decider of what a kit's transport is.
 */
import type { ProjectConfig } from "../project.js";

export interface SdkConfig {
  /** Overrides TransportPlan.apiVersion. `false` turns the lift off. */
  apiVersion?: { header: string; value: string } | false;
  requestIdHeaders?: string[];
  /** Default true. */
  platformHeaders?: boolean;
  streamDialect?: "default" | "openai" | "anthropic";
  errorDocUrl?: string;
  /** Emit the OpenTelemetry bridge files. Default false: no file, no import, no dependency. */
  otel?: boolean;
  /** TypeScript int64 representation. Default "string-when-unsafe" (cut C4). */
  int64?: "string-when-unsafe" | "bigint-when-unsafe";
  /** Python: validate responses strictly by default. Default false (lenient). */
  strictResponses?: boolean;
  /** Default true: emit per-method tests. */
  tests?: boolean;
}

const KEYS = ["apiVersion", "requestIdHeaders", "platformHeaders", "streamDialect", "errorDocUrl", "otel", "int64", "strictResponses", "tests"] as const;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const DIALECTS = ["default", "openai", "anthropic"] as const;
const INT64 = ["string-when-unsafe", "bigint-when-unsafe"] as const;

function bool(rec: Record<string, unknown>, key: string): boolean | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Error(`sdk.${key} must be true or false`);
  return value;
}

function oneOf<T extends string>(rec: Record<string, unknown>, key: string, allowed: readonly T[]): T | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) throw new Error(`sdk.${key} must be one of ${allowed.join(", ")}, got ${JSON.stringify(value)}`);
  return value as T;
}

function header(value: unknown, label: string): string {
  if (typeof value !== "string" || !HEADER_NAME.test(value.trim())) throw new Error(`${label} must be an HTTP header name`);
  return value.trim();
}

/** Parses the raw `sdk:` value of a project file. Throws on an unknown key or a wrong type. */
export function parseSdkConfig(value: unknown): SdkConfig | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("sdk must be an object");
  const rec = value as Record<string, unknown>;
  const unknown = Object.keys(rec).filter((key) => !(KEYS as readonly string[]).includes(key));
  if (unknown.length) throw new Error(`sdk has unknown ${unknown.length === 1 ? "key" : "keys"}: ${unknown.join(", ")}`);
  const out: SdkConfig = {};
  const version = rec.apiVersion;
  if (version === false) out.apiVersion = false;
  else if (version !== undefined && version !== null) {
    if (typeof version !== "object" || Array.isArray(version)) throw new Error("sdk.apiVersion must be false or { header, value }");
    const inner = version as Record<string, unknown>;
    const extra = Object.keys(inner).filter((key) => key !== "header" && key !== "value");
    if (extra.length) throw new Error(`sdk.apiVersion has unknown ${extra.join(", ")}`);
    if (typeof inner.value !== "string" || !inner.value.trim()) throw new Error("sdk.apiVersion.value must be a non-empty string");
    out.apiVersion = { header: header(inner.header, "sdk.apiVersion.header"), value: inner.value.trim() };
  }
  if (rec.requestIdHeaders !== undefined && rec.requestIdHeaders !== null) {
    if (!Array.isArray(rec.requestIdHeaders)) throw new Error("sdk.requestIdHeaders must be a list of header names");
    out.requestIdHeaders = rec.requestIdHeaders.map((item, position) => header(item, `sdk.requestIdHeaders[${position}]`));
  }
  const platformHeaders = bool(rec, "platformHeaders");
  if (platformHeaders !== undefined) out.platformHeaders = platformHeaders;
  const dialect = oneOf(rec, "streamDialect", DIALECTS);
  if (dialect) out.streamDialect = dialect;
  if (rec.errorDocUrl !== undefined && rec.errorDocUrl !== null) {
    if (typeof rec.errorDocUrl !== "string" || !/^https?:\/\//.test(rec.errorDocUrl)) throw new Error("sdk.errorDocUrl must be an http(s) URL");
    out.errorDocUrl = rec.errorDocUrl;
  }
  const otel = bool(rec, "otel");
  if (otel !== undefined) out.otel = otel;
  const int64 = oneOf(rec, "int64", INT64);
  if (int64) out.int64 = int64;
  const strict = bool(rec, "strictResponses");
  if (strict !== undefined) out.strictResponses = strict;
  const tests = bool(rec, "tests");
  if (tests !== undefined) out.tests = tests;
  return Object.keys(out).length ? out : undefined;
}

/** The project's `sdk:` block, `{}` when there is none. */
export function sdkConfigOf(project: ProjectConfig | undefined): SdkConfig {
  return project?.sdk ? { ...project.sdk } : {};
}
