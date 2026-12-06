/**
 * The one seam between the kit runtime and the kit's own TypeScript SDK (design-pr7 4.4). Only core/invoke.ts
 * calls an SdkBridge; the generic implementation over the PR 6 client (core/ts-bridge.ts) passes the operation's
 * descriptor (OperationRow.sdk.descriptor) to the client's call(), list() and stream().
 *
 * Types only. Runs inside the customer's process: no import from the rest of src.
 */
import type { OpKey } from "./row.js";

/** Same shape as wirekit's CallArgs (src/wirekit/protocol.ts). A type test in the repo asserts they are mutually assignable. */
export interface SdkCallInput {
  path: Record<string, unknown>;
  query: Record<string, unknown>;
  headers: Record<string, string>;
  cookies: Record<string, unknown>;
  body?: unknown;
}
export interface AttemptInfo { attempt: number; status?: number; waitMs?: number; reason?: "status" | "network" | "timeout" }
export interface SdkCallOptions {
  signal: AbortSignal;
  /** Budget for the whole call including retries and waits. */
  totalTimeoutMs: number;
  maxRetries?: number;
  idempotencyKey?: string;
  baseUrl: string;
  credential?: { env: string; value: string };
  extraCredentials?: Record<string, string>;
  userAgent: string;
  onAttempt?(info: AttemptInfo): void;
}
export interface SdkResponseMeta { status: number; headers: Record<string, string>; requestId?: string; attempts: number; waitedMs: number }
/**
 * The next request as the SDK's page step made it: the value it sets on one input of the list (a cursor, a page
 * number, an offset), or a whole URL (a Link header, a next URL, a cursor that is a link).
 */
export type SdkNext = { kind: "set"; in: "query" | "body" | "header"; name: string; value: unknown } | { kind: "url"; url: string };
/** `next` is the edit `token` stands for, when the bridge can read it. */
export interface SdkPage { items: unknown[]; body: unknown; meta: SdkResponseMeta; hasNext: boolean; token?: string; next?: SdkNext }
export interface SdkFailure {
  status?: number;
  code?: string;
  message: string;
  requestId?: string;
  retryable: boolean;
  body?: unknown;
  headers?: Record<string, string>;
  kind: "api" | "network" | "timeout" | "aborted" | "config";
  /** Whether any byte of a request reached the socket. */
  sent: "none" | "maybe" | "yes";
  attempts: number;
}
export interface SdkBridge {
  call(key: OpKey, input: SdkCallInput, options: SdkCallOptions): Promise<{ value: unknown; meta: SdkResponseMeta }>;
  /** One page. `token` resumes; `pageSize` is the wire size. */
  page(key: OpKey, input: SdkCallInput, options: SdkCallOptions & { token?: string; pageSize?: number }): Promise<SdkPage>;
  stream(key: OpKey, input: SdkCallInput, options: SdkCallOptions): AsyncIterable<unknown>;
  /** Undefined when the error is not one of the SDK's own. */
  classify(error: unknown): SdkFailure | undefined;
}
