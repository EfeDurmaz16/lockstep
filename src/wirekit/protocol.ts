/**
 * The NDJSON protocol between a runner (WorkerClient) and a long-lived host that
 * loads one SDK and calls it on request. One JSON object per line, UTF-8, "\n"
 * terminated. The runner never pipelines: one request, one reply with the same id.
 *
 * Rules every host keeps:
 * - Nothing but protocol lines on stdout. Anything else there is a host-crash.
 * - A host never retries, never sleeps, never catches an SDK error to change it.
 * - An SDK exception is outcome.kind "error" with isSdkError true. A host failure
 *   before the SDK was called is a result with isSdkError false, never a protocol error.
 * - The wire is not in the reply. The recording server holds it.
 * - mode "raw" answers value { status, headers: [name, value][] (names lower case), body?: the
 *   response text when the SDK hands the response over unread, data?: the decoded value when the
 *   SDK gives one too }.
 */

export const PROTOCOL_VERSION = 1;
export type HostLanguage = "ts" | "python" | "go" | "cli" | "mcp";
export type CallMode = "call" | "iterate" | "stream" | "raw";

/** Language-neutral intent of one call. Hosts turn it into the SDK's own argument shape. */
export interface CallArgs {
  path: Record<string, unknown>;
  query: Record<string, unknown>;
  headers: Record<string, string>;
  cookies: Record<string, unknown>;
  body?: unknown;
}

export interface CallOptions {
  idempotencyKey?: string;
  maxRetries?: number;
  /** The SDK's own per-request timeout option, when it has one. */
  timeoutMs?: number;
  /** Per-request extra headers through the SDK's own option. */
  headers?: Record<string, string>;
}

/**
 * CallOptions as a call request carries them: a header set to null removes a header the client would send
 * (a default header), and `query` adds pairs to this one request. A vector's own `call.options` keep the
 * CallOptions shape of runtime/vectors/schema.json; these two are the proposed extensions the runner forwards.
 */
export interface WireCallOptions extends Omit<CallOptions, "headers"> {
  headers?: Record<string, string | null>;
  query?: Record<string, string>;
}

/**
 * How a call is made beyond its arguments (proposed vector fields, design-pr6 v-a):
 * - via "client" (default) calls the loaded client; "derived" calls the client the host derived at load with
 *   the SDK's own withOptions (`client.derive`); "alias" calls the operation's deprecated old name.
 *   A runtime host finds the old name in the descriptor's renamedFrom itself.
 * - abortAfterMs cancels the call through the SDK's own cancellation (AbortSignal, context, task cancel).
 * - concurrent runs that many copies of the call at once; the outcome carries every copy's request id.
 */
export interface CallControl {
  via?: "client" | "derived" | "alias";
  /** With via "alias" on a kit: the old name as an accessor path ("accounts.listGadgets" split on dots). */
  alias?: string[];
  abortAfterMs?: number;
  concurrent?: number;
}

export type ArgSlot =
  | { slot: "path"; name: string }
  | { slot: "body" }
  | { slot: "query" }
  | { slot: "headers" }
  | { slot: "cookies" }
  /**
   * One object holding the query, header and cookie fields (and the body), keyed by the SDK's own names: the
   * wire name of each field is renamed through `fields`; a wire name not listed keeps its spelling. body
   * "fields" spreads the body's top-level fields into the object; "value" puts the whole body under `name`.
   * Without `body` the body is not part of the object. Two locations that land on one name are refused
   * (ArgShapeError). The rule is paramsObject in src/wirekit/params.ts.
   */
  | { slot: "params"; fields: ParamsField[]; body?: { mode: "fields" } | { mode: "value"; name: string } };

export interface KwField {
  wire: string;
  name: string;
}

/** A params-slot rename. `in` limits it to one location, for a wire name more than one location uses (Spotify's `ids`). */
export interface ParamsField extends KwField {
  in?: "query" | "headers" | "cookies" | "body";
}

/** How one operation is reached on one surface. The manifest fills it for Lockstep kits; a bindings file for exemplars. */
export type OpBinding =
  /** client.customers.list(...slots) */
  | { kind: "ts"; path: string[]; args: ArgSlot[] }
  | {
      kind: "python";
      path: string[];
      asyncPath?: string[];
      kwargs: {
        path: KwField[];
        query: KwField[];
        headers: KwField[];
        cookies: KwField[];
        body?: { mode: "fields"; fields: KwField[] } | { mode: "value"; name: string };
      };
      /**
       * The SDK's auto-pagination method for mode "iterate", when the list method itself does not
       * iterate across pages (a Lockstep Python kit's `paginate`). queryArg names the one keyword that
       * takes the whole query as a dict keyed by wire name; without it the query goes through kwargs.query.
       */
      pager?: { path: string[]; asyncPath?: string[]; queryArg?: string };
    }
  | {
      kind: "go";
      service: string;
      method: string;
      pathArgs: Array<{ wire: string; scalar: "string" | "int64" | "float64" | "bool" }>;
      body?: { type: string; optional: boolean; encoding: "json" | "form" | "multipart" };
      params?: { type: string; byValue: boolean };
      pager?: string;
    }
  /**
   * callFlag: the flag that prints one call's value as the API sent it (`--raw` on a kit from PR 7 on). Absent on an
   * older kit, whose CLI prints one call's value under `--json` and refuses `--raw` as an unknown flag.
   */
  | { kind: "cli"; argv: string[]; positionals: string[]; flags: Record<string, string>; bodyFlag?: string; callFlag?: string }
  | { kind: "mcp"; mode: "tool"; tool: string }
  | { kind: "mcp"; mode: "code"; call: string[] }
  /** The adapter module resolves the operation itself. */
  | { kind: "adapter" };

export interface TypedError {
  /** The SDK's own class or type name; "Error" when untyped. */
  className: string;
  /** False when the host itself failed to make the call. */
  isSdkError: boolean;
  message: string;
  status?: number;
  code?: string;
  requestId?: string;
  retryable?: boolean;
  bodyBase64?: string;
  /** The SDK's own error kind (ErrorKind) when it classifies errors itself (a Go kit's KindOf). */
  kind?: string;
  /** "construct" when the client constructor raised it (a missing credential), "call" (default) otherwise. */
  at?: "construct" | "call";
}

/**
 * What every outcome may carry besides the value or error: the request id the SDK hands back on a result,
 * the request ids of each copy of a concurrent call, and the warnings the SDK logged during the call.
 */
export interface OutcomeExtra {
  requestId?: string;
  requestIds?: string[];
  warnings?: string[];
}

export type Outcome =
  | ({ kind: "value"; value: unknown; items?: unknown[]; pages?: number; chunks?: unknown[] } & OutcomeExtra)
  | ({ kind: "error"; error: TypedError } & OutcomeExtra);

export interface ClientSpec {
  export?: string;
  module?: string;
  asyncExport?: string;
  options?: Record<string, unknown>;
  /** Options of the second client the host derives with the SDK's withOptions, for calls with via "derived". */
  derive?: Record<string, unknown>;
}

/** Runner to host, one JSON object per line on stdin. */
export type HostRequest =
  | { v: 1; id: number; type: "hello" }
  | {
      v: 1;
      id: number;
      type: "load";
      language: HostLanguage;
      /** ts: module path; python: import root dir; go: module dir; cli: executable; mcp: executable. */
      entry: string;
      /** Module (ts, python) that exports invoke(). */
      adapter?: string;
      /** The recording server. */
      baseUrl: string;
      /** Passed to the client constructor; {} means "let the SDK read its environment". */
      credentials: Record<string, string>;
      /** Set (string) or unset (null) before constructing the client, relative to the host's start environment. */
      env?: Record<string, string | null>;
      client?: ClientSpec;
      /** Keyed by OperationKey. */
      bindings: Record<string, OpBinding>;
    }
  | ({
      v: 1;
      id: number;
      type: "call";
      callId: string;
      opKey: string;
      args: CallArgs;
      mode: CallMode;
      /** Python only; default "sync". */
      variant?: "sync" | "async";
      /** iterate: stop after this many items; stream: after this many chunks. */
      limit?: number;
      options?: WireCallOptions;
    } & CallControl)
  | { v: 1; id: number; type: "close" };

export type ProtocolErrorCode = "bad-message" | "not-loaded" | "unknown-op" | "unsupported-mode" | "load-failed" | "host-crash";

/** Host to runner, one JSON object per line on stdout; stderr is free text for diagnostics. */
export type HostReply =
  | {
      v: 1;
      id: number;
      type: "ready";
      language: HostLanguage;
      runtime: string;
      host: string;
      modes: CallMode[];
      /**
       * The host writes `STDERR_MARK` + "<reply id>" as its own stderr line before each reply, so the runner can
       * hand a reply over only once the stderr the call produced has arrived (stdout and stderr are two pipes).
       */
      stderrMarks?: boolean;
    }
  /** missing: opKeys whose binding did not resolve. */
  | { v: 1; id: number; type: "loaded"; operations: number; missing: string[] }
  | { v: 1; id: number; type: "result"; callId: string; outcome: Outcome; ms: number }
  | { v: 1; id: number; type: "closed" }
  | { v: 1; id: number; type: "error"; code: ProtocolErrorCode; message: string };

const LANGUAGES: readonly HostLanguage[] = ["ts", "python", "go", "cli", "mcp"];
const MODES: readonly CallMode[] = ["call", "iterate", "stream", "raw"];
const ERROR_CODES: readonly ProtocolErrorCode[] = ["bad-message", "not-loaded", "unknown-op", "unsupported-mode", "load-failed", "host-crash"];

/** One line, "\n" terminated. */
export function encodeMessage(message: HostRequest | HostReply): string {
  return `${JSON.stringify(message)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function envelope(line: string): { ok: true; message: Record<string, unknown> } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false, error: "not JSON" };
  }
  if (!isRecord(parsed)) return { ok: false, error: "not a JSON object" };
  if (parsed.v !== PROTOCOL_VERSION) return { ok: false, error: `v must be ${PROTOCOL_VERSION}` };
  if (typeof parsed.id !== "number" || !Number.isInteger(parsed.id)) return { ok: false, error: "id must be an integer" };
  if (typeof parsed.type !== "string") return { ok: false, error: "type must be a string" };
  return { ok: true, message: parsed };
}

function isCallArgs(value: unknown): boolean {
  return isRecord(value) && isRecord(value.path) && isRecord(value.query) && isStringRecord(value.headers) && isRecord(value.cookies);
}

export function decodeRequest(line: string): HostRequest | { error: string } {
  const head = envelope(line);
  if (!head.ok) return { error: head.error };
  const message = head.message;
  switch (message.type) {
    case "hello":
    case "close":
      return message as unknown as HostRequest;
    case "load": {
      if (!LANGUAGES.includes(message.language as HostLanguage)) return { error: "load.language is not a host language" };
      if (typeof message.entry !== "string" || !message.entry) return { error: "load.entry must be a non-empty string" };
      if (message.adapter !== undefined && typeof message.adapter !== "string") return { error: "load.adapter must be a string" };
      if (typeof message.baseUrl !== "string") return { error: "load.baseUrl must be a string" };
      if (!isStringRecord(message.credentials)) return { error: "load.credentials must map names to strings" };
      if (message.env !== undefined && !(isRecord(message.env) && Object.values(message.env).every((item) => item === null || typeof item === "string"))) {
        return { error: "load.env must map names to a string or null" };
      }
      if (message.client !== undefined && !isRecord(message.client)) return { error: "load.client must be an object" };
      if (!isRecord(message.bindings) || !Object.values(message.bindings).every((item) => isRecord(item) && typeof item.kind === "string")) {
        return { error: "load.bindings must map operation keys to bindings" };
      }
      return message as unknown as HostRequest;
    }
    case "call": {
      if (typeof message.callId !== "string") return { error: "call.callId must be a string" };
      if (typeof message.opKey !== "string") return { error: "call.opKey must be a string" };
      if (!isCallArgs(message.args)) return { error: "call.args must hold path, query, headers and cookies objects" };
      if (!MODES.includes(message.mode as CallMode)) return { error: "call.mode is not a call mode" };
      if (message.variant !== undefined && message.variant !== "sync" && message.variant !== "async") return { error: "call.variant must be sync or async" };
      if (message.limit !== undefined && (typeof message.limit !== "number" || !Number.isInteger(message.limit) || message.limit < 0)) {
        return { error: "call.limit must be a non-negative integer" };
      }
      if (message.options !== undefined && !isRecord(message.options)) return { error: "call.options must be an object" };
      if (message.via !== undefined && message.via !== "client" && message.via !== "derived" && message.via !== "alias") return { error: "call.via must be client, derived or alias" };
      if (message.abortAfterMs !== undefined && (typeof message.abortAfterMs !== "number" || !(message.abortAfterMs >= 0))) return { error: "call.abortAfterMs must be a non-negative number" };
      if (message.concurrent !== undefined && (typeof message.concurrent !== "number" || !Number.isInteger(message.concurrent) || message.concurrent < 1)) {
        return { error: "call.concurrent must be a positive integer" };
      }
      return message as unknown as HostRequest;
    }
    default:
      return { error: `unknown request type ${String(message.type)}` };
  }
}

function isOutcome(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === "value") return "value" in value;
  if (value.kind === "error") {
    const error = value.error;
    return isRecord(error) && typeof error.className === "string" && typeof error.isSdkError === "boolean" && typeof error.message === "string";
  }
  return false;
}

/** The prefix of a host's stderr mark line (see the ready reply's stderrMarks). Never shown in stderr(). */
export const STDERR_MARK = "\u001fwirekit-mark:";

export function decodeReply(line: string): HostReply | { error: string } {
  const head = envelope(line);
  if (!head.ok) return { error: head.error };
  const message = head.message;
  switch (message.type) {
    case "ready":
      if (!LANGUAGES.includes(message.language as HostLanguage)) return { error: "ready.language is not a host language" };
      if (typeof message.runtime !== "string" || typeof message.host !== "string") return { error: "ready.runtime and ready.host must be strings" };
      if (!Array.isArray(message.modes) || !message.modes.every((mode) => MODES.includes(mode as CallMode))) return { error: "ready.modes must list call modes" };
      if (message.stderrMarks !== undefined && typeof message.stderrMarks !== "boolean") return { error: "ready.stderrMarks must be a boolean" };
      return message as unknown as HostReply;
    case "loaded":
      if (typeof message.operations !== "number") return { error: "loaded.operations must be a number" };
      if (!Array.isArray(message.missing) || !message.missing.every((item) => typeof item === "string")) return { error: "loaded.missing must be a string array" };
      return message as unknown as HostReply;
    case "result":
      if (typeof message.callId !== "string") return { error: "result.callId must be a string" };
      if (typeof message.ms !== "number") return { error: "result.ms must be a number" };
      if (!isOutcome(message.outcome)) return { error: "result.outcome is not an outcome" };
      return message as unknown as HostReply;
    case "closed":
      return message as unknown as HostReply;
    case "error":
      if (!ERROR_CODES.includes(message.code as ProtocolErrorCode)) return { error: "error.code is not a protocol error code" };
      if (typeof message.message !== "string") return { error: "error.message must be a string" };
      return message as unknown as HostReply;
    default:
      return { error: `unknown reply type ${String(message.type)}` };
  }
}

/** A protocol error, a host crash, a missing toolchain or a start failure, as WorkerClient reports it. */
export class WirekitError extends Error {
  readonly code: ProtocolErrorCode | "toolchain-missing" | "start-failed";
  constructor(code: WirekitError["code"], message: string) {
    super(message);
    this.name = "WirekitError";
    this.code = code;
  }
}
