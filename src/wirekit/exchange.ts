/**
 * One request and the response the recording server gave it, exactly as they
 * crossed the socket. Bodies are base64 so binary survives JSON.
 */
import type { Fault } from "./script.js";

export interface WireRequest {
  method: string;
  /** Without query, as the client sent it (not decoded). */
  path: string;
  /** Raw, without the leading "?"; "" when absent. */
  query: string;
  /** Names lower case, wire order, repeats kept. */
  headers: Array<[name: string, value: string]>;
  /** "" when no body. When the body passed maxBodyBytes this holds the first maxBodyBytes only. */
  bodyBase64: string;
  /** Every body byte received, also when bodyBase64 was cut. */
  bodyBytes: number;
  httpVersion: string;
}

export interface WireResponse {
  status: number;
  /** The headers the server set. Node's automatic Date, Connection, Keep-Alive and Transfer-Encoding are not listed. */
  headers: Array<[name: string, value: string]>;
  /** What was actually written (after a truncate fault: the truncated bytes). */
  bodyBase64: string;
  bodyBytes: number;
}

export interface Exchange {
  /** Order of arrival on this server, from 0, across windows. */
  seq: number;
  /** The callId open when the request arrived. */
  window?: string;
  /** 0 for the first request this step matched in this window, then 1, 2, ... */
  attempt: number;
  /** -1 when no step answered: the fallback, or the 413 for a body over the limit. -2 (RESPONDER_STEP) when the server's responder answered. */
  stepIndex: number;
  stepId?: string;
  request: WireRequest;
  /** Absent when a fault sent nothing. */
  response?: WireResponse;
  fault?: Fault["kind"];
  /** The client closed the socket before the response ended. */
  clientAborted: boolean;
  /** ms since server start, monotonic clock. */
  startedMs: number;
  durationMs: number;
}

/** Every value of a header, case-insensitive, in wire order. */
export function headers(message: WireRequest | WireResponse, name: string): string[] {
  const lower = name.toLowerCase();
  return message.headers.filter(([key]) => key.toLowerCase() === lower).map(([, value]) => value);
}

/** The header's values joined with ", " (as fetch's Headers.get does); undefined when absent. */
export function header(message: WireRequest | WireResponse, name: string): string | undefined {
  const values = headers(message, name);
  return values.length ? values.join(", ") : undefined;
}

export function bodyText(message: WireRequest | WireResponse): string {
  return message.bodyBase64 ? Buffer.from(message.bodyBase64, "base64").toString("utf8") : "";
}

/** The body parsed as JSON; ok false for an empty or unparseable body. */
export function bodyJson(message: WireRequest | WireResponse): { ok: true; value: unknown } | { ok: false } {
  const text = bodyText(message);
  if (!text.trim()) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}
