/**
 * Which protocol features a client gets (design-pr7 4.7, 5.7): `title`, `outputSchema` and `structuredContent` only
 * from 2025-06-18 on, `resultType` only on 2026-07-28. A client that negotiated an older revision gets a tool list
 * and results it can read, never a field its revision does not name.
 *
 * Input requests (the approval form of design-pr7 5.8 path A) need the client to have declared elicitation: on
 * 2026-07-28 in the request's own envelope, on earlier revisions in initialize.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { isPlainObject as isRecord } from "../core/shapes.js";

export type ProtocolVersion = "2025-03-26" | "2025-06-18" | "2025-11-25" | "2026-07-28";
/** The revisions this server speaks, newest first. */
export const PROTOCOL_VERSIONS: readonly ProtocolVersion[] = Object.freeze(["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"]);
/** The revision with per-request envelopes and input-required results. */
export const MODERN_REVISION = "2026-07-28";
const TITLED_FROM = "2025-06-18";

export interface EraFeatures {
  /** The revision the request was served under, as the client named it. */
  version: string;
  title: boolean;
  outputSchema: boolean;
  structuredContent: boolean;
  resultType: boolean;
  /** The client declared form elicitation. */
  elicitation: boolean;
  /** The server may answer with an input-required result the client can fulfil (form elicitation). */
  inputRequired: boolean;
}

/** True when the client capabilities declare form elicitation (an empty `elicitation` object means form). */
export function declaresElicitation(capabilities: unknown): boolean {
  if (!isRecord(capabilities) || !isRecord(capabilities.elicitation)) return false;
  const elicitation = capabilities.elicitation;
  return Object.keys(elicitation).length === 0 || isRecord(elicitation.form);
}

/**
 * The features of one request. Revisions compare as dates; a revision older than 2025-03-26 or an unknown string
 * gets the oldest feature set, which is the safe one (no field a client may reject).
 */
export function eraFeatures(version: string | undefined, clientCapabilities: unknown): EraFeatures {
  const named = typeof version === "string" && /^\d{4}-\d{2}-\d{2}$/.test(version) ? version : "2025-03-26";
  const titled = named >= TITLED_FROM;
  const modern = named >= MODERN_REVISION;
  const elicitation = titled && declaresElicitation(clientCapabilities);
  return {
    version: named,
    title: titled,
    outputSchema: titled,
    structuredContent: titled,
    resultType: modern,
    elicitation,
    inputRequired: elicitation,
  };
}

/** A tool as the client's revision may see it: no `title` or `outputSchema` before 2025-06-18. */
export function toolForEra<T extends { title?: string; outputSchema?: unknown }>(tool: T, era: EraFeatures): T {
  if (era.title && era.outputSchema) return tool;
  const { title: _title, outputSchema: _output, ...rest } = tool;
  void _title;
  void _output;
  return rest as T;
}

/** A tool result as the client's revision may see it: no `structuredContent` before 2025-06-18, no `resultType` before 2026-07-28. */
export function resultForEra<T extends { structuredContent?: unknown; resultType?: unknown }>(result: T, era: EraFeatures): T {
  let out = result;
  if (!era.structuredContent && "structuredContent" in out) {
    const { structuredContent: _structured, ...rest } = out;
    void _structured;
    out = rest as T;
  }
  if (!era.resultType && "resultType" in out) {
    const { resultType: _kind, ...rest } = out;
    void _kind;
    out = rest as T;
  }
  return out;
}
