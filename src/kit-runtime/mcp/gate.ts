/**
 * The MCP front's half of the safety rule (design-pr7 5.3, 5.8). The rule itself is core gate(), the one gate every
 * front calls; this file only builds the Consent an MCP call carries: the operator's start switches (read-only, the
 * selectors allowed without approval) and, for one call, a verified approval of exactly its arguments. Nothing a tool
 * argument carries can grant consent: an approval is either sealed state the server minted and the client's own UI
 * answered, or an approval id a human approved on the loopback page; both are bound to the arguments' digest and used
 * once.
 *
 * Sealed state is HMAC-SHA256 under a key drawn at random per process, so a restart voids every pending approval
 * (fail closed).
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { OperationRow, TableSource } from "../core/row.js";
import type { Consent } from "../core/safety.js";

export interface McpPolicy {
  readOnly: boolean;
  toolsets?: string[];
  tools?: string[];
  /** Selectors ("payments.refund", "payments.*", "DELETE /v1/orders/{id}", "*") that may run without a per-call approval. */
  allowUnapproved: string[];
  /** "off" needs an explicit flag and prints a warning at start. */
  approval: "require" | "off";
}

/** The names a selector can match for one row: its key, operationId, tool, aliases, "METHOD /path" and the CLI path. */
export function selectorNames(row: OperationRow): string[] {
  const names = [row.key, `${row.method.toUpperCase()} ${row.path}`, row.mcp.tool, ...(row.mcp.aliases ?? [])];
  if (row.operationId) names.push(row.operationId);
  if (row.cli.path.length) names.push(row.cli.path.join("."));
  return names;
}

/** "*" matches all; "a.*" matches "a" and anything under "a."; anything else matches a name exactly (case-insensitive for METHOD /path). */
export function selectorMatches(selector: string, row: OperationRow): boolean {
  const wanted = selector.trim();
  if (wanted === "") return false;
  if (wanted === "*") return true;
  const names = selectorNames(row);
  if (wanted.endsWith(".*")) {
    const head = wanted.slice(0, -2);
    return names.some((name) => name === head || name.startsWith(`${head}.`) || name.startsWith(`${head}_`));
  }
  const route = /^([A-Za-z]+)\s+(\/.*)$/.exec(wanted);
  if (route) return `${route[1]!.toUpperCase()} ${route[2]}` === `${row.method.toUpperCase()} ${row.path}`;
  return names.includes(wanted);
}

/** Whether the row is listed (and callable) under the policy: read-only and the toolset and tool filters. */
export function listed(row: OperationRow, policy: McpPolicy): boolean {
  if (policy.readOnly && row.safety.class !== "read") return false;
  if (policy.toolsets?.length && !policy.toolsets.includes(row.mcp.toolset)) return false;
  if (policy.tools?.length && !policy.tools.some((selector) => selectorMatches(selector, row))) return false;
  return true;
}

/**
 * Why a --toolsets or --tools value selects nothing, or undefined when each one selects at least one operation. A
 * selector that matches nothing would start a server with fewer tools than asked, or none, and say nothing; the
 * server refuses to start instead and names the value.
 */
export async function unmatchedSelector(table: Pick<TableSource, "all">, policy: Pick<McpPolicy, "toolsets" | "tools">): Promise<string | undefined> {
  if (!policy.toolsets?.length && !policy.tools?.length) return undefined;
  const toolsets = new Set<string>();
  const rows: OperationRow[] = [];
  for await (const row of table.all()) {
    toolsets.add(row.mcp.toolset);
    rows.push(row);
  }
  for (const name of policy.toolsets ?? []) {
    if (!toolsets.has(name)) return `the toolset ${JSON.stringify(name.slice(0, 80))} has no tools; the toolsets are ${[...toolsets].sort().join(", ").slice(0, 600)}`;
  }
  for (const selector of policy.tools ?? []) {
    if (!rows.some((row) => selectorMatches(selector, row))) return `the tool selector ${JSON.stringify(selector.slice(0, 80))} matches no operation; give a tool name, an operationId, "METHOD /path" or "group.*"`;
  }
  return undefined;
}

/** The consent of one MCP call. `approved` is a verified approval of exactly this call's arguments, when there is one. */
export function consentFor(_row: OperationRow, policy: McpPolicy, approved?: { id: string; argsDigest: string }): Consent {
  const allowed = policy.allowUnapproved;
  return {
    surface: "mcp",
    yes: false,
    ...(approved ? { approval: { id: approved.id, argsDigest: approved.argsDigest } } : {}),
    readOnly: policy.readOnly,
    preApproved: (candidate) => policy.approval === "off" || allowed.some((selector) => selectorMatches(selector, candidate)),
    interactive: false,
  };
}

/* ------------------------------------------------------------------------
 * Sealed request state (design-pr7 5.8 path A)
 * --------------------------------------------------------------------- */

export interface SealedState { tool: string; argsDigest: string; exp: number; nonce: string; principal?: string }

const SEAL_VERSION = "v1";

function b64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

function mac(key: Uint8Array, payload: string): Buffer {
  return createHmac("sha256", key).update(`${SEAL_VERSION}.${payload}`).digest();
}

/** A fresh random key for one process. */
export function newSealKey(): Uint8Array {
  return randomBytes(32);
}

/** A random single-use id. */
export function newNonce(): string {
  return b64url(randomBytes(18));
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** "v1.<payload>.<mac>", HMAC-SHA256 under `key`, base64url. */
export function seal(state: SealedState, key: Uint8Array): string {
  const payload = b64url(Buffer.from(JSON.stringify(state), "utf8"));
  return `${SEAL_VERSION}.${payload}.${b64url(mac(key, payload))}`;
}

/** Nonces already used, kept until their state would have expired anyway. */
export class NonceLog {
  private readonly used = new Map<string, number>();
  /** True the first time a nonce is offered before `exp`; false when it was used. */
  take(nonce: string, exp: number, now: number): boolean {
    for (const [seen, until] of this.used) if (until < now) this.used.delete(seen);
    if (this.used.has(nonce)) return false;
    this.used.set(nonce, exp);
    return true;
  }
}

function isState(value: unknown): value is SealedState {
  if (typeof value !== "object" || value === null) return false;
  const state = value as Record<string, unknown>;
  return typeof state.tool === "string" && typeof state.argsDigest === "string" && typeof state.exp === "number" && typeof state.nonce === "string" && (state.principal === undefined || typeof state.principal === "string");
}

/**
 * The state sealed in `text`, or undefined when it was forged, is malformed, has expired, or (with `used`) was used
 * before. `now` is in milliseconds since the epoch, as `exp` is.
 */
export function unseal(text: string, key: Uint8Array, now: number, used?: NonceLog): SealedState | undefined {
  if (typeof text !== "string" || text.length > 4096) return undefined;
  const parts = text.split(".");
  if (parts.length !== 3 || parts[0] !== SEAL_VERSION) return undefined;
  const payload = parts[1]!;
  // Node's base64url decoder skips characters outside the alphabet, so a seal with junk appended would decode to the
  // same MAC: only the exact canonical text verifies.
  if (!BASE64URL.test(payload) || !BASE64URL.test(parts[2]!)) return undefined;
  const given = Buffer.from(parts[2]!, "base64url");
  if (b64url(given) !== parts[2]) return undefined;
  const expected = mac(key, payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  let state: unknown;
  try {
    state = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (!isState(state) || state.exp <= now) return undefined;
  if (used && !used.take(state.nonce, state.exp, now)) return undefined;
  return state;
}
