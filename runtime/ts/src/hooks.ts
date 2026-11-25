import type { ApiError } from "./errors.ts";

// Lifecycle hooks around one call (design 4.12). R.1 fixes the module and its types; stage C.1 calls
// them from the transport in this order: beforeRequest, afterResponse, onRetry per retry, onError.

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
