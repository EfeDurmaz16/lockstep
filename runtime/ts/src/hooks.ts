import type { ApiError } from "./errors.ts";

// Lifecycle hooks around one call (design 4.12), called in this order: beforeRequest before each attempt is
// sent (it may return a replacement Request), afterResponse when an attempt gets a response (it may return
// a replacement Response), onRetry before each retry sleeps, onError once when the call fails. A hook that
// throws fails the call with that error; hooks never change the retry decision.

export interface HookContext {
  readonly operationId: string;
  readonly method: string;
  readonly path: string;
  readonly attempt: number;
}

export interface Hooks {
  beforeRequest?(ctx: HookContext, request: Request): Request | void | Promise<Request | void>;
  afterResponse?(ctx: HookContext, response: Response): Response | void | Promise<Response | void>;
  onRetry?(ctx: HookContext, info: { attempt: number; delayMs: number; reason: string }): void;
  onError?(ctx: HookContext, error: ApiError): void;
}
