/**
 * The safety rule (design-pr7 5.3): the one gate between every front and the network. Default deny for money and
 * destructive operations. On the CLI consent is the --yes flag (and the typed name for a destructive call on a whole
 * collection); in MCP it is only an approval for exactly these arguments, which a tool argument can never carry.
 * Read-only mode refuses everything that is not a read.
 *
 * Fail closed: on the MCP surface `yes` and `typed` are ignored, on the CLI an approval is ignored, so a front that
 * copies the wrong field cannot grant consent.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { createHash } from "node:crypto";
import type { ResolvedTarget } from "./credentials.js";
import { makeFailure } from "./errors.js";
import type { Failure } from "./result.js";
import type { ConfirmLevel, OperationRow, SafetyClass } from "./row.js";
import { shownUrl, untrusted } from "./sanitize.js";
import type { SdkCallInput } from "./sdk-bridge.js";
import { canonicalJson } from "./shapes.js";

/** What the caller has already agreed to for this one invocation. */
export interface Consent {
  /** Which front asks: decides which of the fields below count. */
  surface: "cli" | "mcp";
  /** CLI: --yes was passed. MCP: never counts. */
  yes: boolean;
  /** CLI: the typed confirmation text. */
  typed?: string;
  /** MCP: a verified approval for exactly this call (design-pr7 5.8). */
  approval?: { id: string; argsDigest: string };
  /** Operator switches read at start: read-only mode, selectors allowed without approval. */
  readOnly: boolean;
  preApproved(row: OperationRow): boolean;
  /** A human can be asked on this surface right now. */
  interactive: boolean;
}

export interface ApprovalRequest {
  class: Exclude<SafetyClass, "read" | "write">;
  reason: string;
  confirm: ConfirmLevel;
  /** "POST /payments/{id}/refunds on https://checkout-test.adyen.com (not production)" */
  summary: string;
  /** sha256 of the canonical validated input. */
  argsDigest: string;
  /** Typed confirmation: the text to type. */
  expect?: string;
}
export type Decision = { allow: true } | { allow: false; failure: Failure; request?: ApprovalRequest };

/**
 * Whether a call of this row needs consent (design-pr7 decision D3): its confirm level is not none, or it moves money
 * or destroys something, even when a broken table says none. The one predicate every front and document reads.
 */
export function isGated(row: Pick<OperationRow, "safety">): boolean {
  return row.safety.confirm !== "none" || row.safety.class === "money" || row.safety.class === "destructive";
}

/** The consent a call of this row needs: none, --yes (or an approval in MCP), or --yes and the typed text. */
export function consentLevel(row: Pick<OperationRow, "safety">): ConfirmLevel {
  if (!isGated(row)) return "none";
  return row.safety.confirm === "typed" ? "typed" : "yes";
}

/** The text a destructive call on a whole collection asks to be typed: the last literal segment of its route. */
export function typedExpectation(row: Pick<OperationRow, "path">): string {
  const segments = row.path.split("/").filter((segment) => segment !== "" && !/^\{[^}]*\}$/.test(segment));
  return segments.at(-1) ?? row.path;
}

/** sha256 (hex) of the operation key and the canonical validated input. Binds an approval to exactly one call. */
export function argsDigest(row: Pick<OperationRow, "key">, input: SdkCallInput): string {
  const canonical = canonicalJson({ op: row.key, path: input.path, query: input.query, headers: input.headers, cookies: input.cookies, body: input.body });
  return createHash("sha256").update(canonical).digest("hex");
}

function approvalRequest(row: OperationRow, input: SdkCallInput, target: ResolvedTarget): ApprovalRequest {
  const klass = row.safety.class === "money" ? "money" : "destructive";
  return {
    class: klass,
    reason: untrusted(row.safety.reason, "model", { maxChars: 300 }),
    confirm: row.safety.confirm,
    summary: untrusted(`${row.method.toUpperCase()} ${row.path} on ${shownUrl(target.baseUrl)} (${target.production ? "production" : "not production"})`, "model", { maxChars: 400 }),
    argsDigest: argsDigest(row, input),
    ...(row.safety.confirm === "typed" ? { expect: typedExpectation(row) } : {}),
  };
}

export function gate(row: OperationRow, input: SdkCallInput, target: ResolvedTarget, consent: Consent): Decision {
  if (consent.readOnly && row.safety.class !== "read") {
    return { allow: false, failure: makeFailure("unsupported", `${row.key} is not a read, and this session is in read-only mode`, { detail: { class: row.safety.class } }) };
  }
  // Fail closed on a row that says read or write but is gated anyway: the confirm level is what counts, and money and
  // destructive always need consent even when a broken table says none (isGated).
  if (!isGated(row)) return { allow: true };
  if (consent.preApproved(row)) return { allow: true };
  const request = approvalRequest(row, input, target);
  const what = row.safety.class === "money" ? "moves money" : "deletes or ends something that cannot be restored";
  if (consent.surface === "mcp") {
    if (consent.approval && consent.approval.argsDigest === request.argsDigest) return { allow: true };
    const mismatch = consent.approval !== undefined;
    return {
      allow: false,
      request,
      failure: makeFailure("approval_required", mismatch
        ? `The approval given was for other arguments. ${row.key} ${what}; a human must approve this exact call.`
        : `${row.key} ${what}; a human must approve this call before it is sent.`, {
        next: [{ text: "ask the user to approve this call, then call the tool again with the same arguments" }],
        detail: { class: request.class, argsDigest: request.argsDigest },
      }),
    };
  }
  const level = consentLevel(row);
  if (consent.yes && (level !== "typed" || consent.typed === request.expect)) return { allow: true };
  const needs = level === "typed" ? `--yes=${request.expect} (or --yes and type ${request.expect} at the prompt)` : "--yes";
  const wrongTyped = consent.typed !== undefined && level === "typed" && consent.typed !== request.expect;
  return {
    allow: false,
    request,
    failure: makeFailure("confirmation_required", wrongTyped
      ? `The confirmation text does not match: type ${request.expect} to confirm. Nothing was sent.`
      : `${row.key} ${what}. ${consent.interactive ? "Confirm to send it." : `Pass ${needs} to send it.`} Nothing was sent.`, {
      next: [{ op: row.key, args: input, text: level === "typed" ? `run the same command with --yes=${request.expect}` : "run the same command with --yes" }],
      detail: { class: request.class, confirm: level, ...(request.expect ? { expect: request.expect } : {}) },
    }),
  };
}
