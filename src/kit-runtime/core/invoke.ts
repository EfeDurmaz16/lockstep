/**
 * invoke() (design-pr7 4.5, 5.2): the only function that reaches the network, and the only caller of SdkBridge.
 *
 * The step order is the safety argument: the input is validated, the gate decides, the credential is checked and
 * the idempotency key is settled before the bridge is touched, so a refused call provably sends nothing. Whether a
 * failed call sent anything is what the bridge reports, never a guess. A state-changing call that may have reached
 * the API and got no answer is outcome_unknown, with the key echoed and the read that can check it.
 *
 * Never throws for an API, validation, safety or network problem: every failure is a CommandResult.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { ResolvedTarget } from "./credentials.js";
import type { Deadline } from "./deadline.js";
import { FailureError, failureFor, isUnsafe, makeFailure, nextSteps, targetSecrets } from "./errors.js";
import { collect, DEFAULT_MAX_ALL, type PagingRequest } from "./paging.js";
import type { CommandResult, DriftNote, Failure, PlannedRequest, ResultMeta } from "./result.js";
import type { IdentityRow, OperationRow, TableSource } from "./row.js";
import { gate, type Consent } from "./safety.js";
import { redact } from "./sanitize.js";
import type { AttemptInfo, SdkBridge, SdkCallInput, SdkCallOptions, SdkFailure, SdkPage, SdkResponseMeta } from "./sdk-bridge.js";
import { isPlainObject, validateValue } from "./shapes.js";
import { driftOf, envelopeDrift, stripUndocumented, typesOf, validateInput, validateOutput, type RawArgs } from "./validate.js";
import { warningsFor, type WarningLog } from "./warnings.js";

export interface InvokeContext {
  table: TableSource;
  sdk: SdkBridge;
  target: ResolvedTarget;
  consent: Consent;
  deadline: Deadline;
  surface: "cli" | "mcp";
  mode: "call" | "collect" | "stream";
  paging?: PagingRequest;
  dryRun: boolean;
  /** The caller's own key. */
  idempotencyKey?: string;
  maxRetries?: number;
  /** MCP strips undocumented fields; the CLI keeps the body as the API sent it. */
  strip: boolean;
  /** Injected so tests are deterministic. */
  newId(): string;
  /** The old spelling the caller used, when it reached this row through an alias. */
  alias?: string;
  /** Where once-per-process warnings are remembered; PROCESS_WARNINGS when absent. */
  warnings?: WarningLog;
}

/** Retries an operation gets when the caller names none and a retry is safe. */
export const DEFAULT_MAX_RETRIES = 2;

/** Whether the target holds a credential for one of the row's auth alternatives. */
export function credentialFor(row: OperationRow, target: ResolvedTarget, identity: IdentityRow): boolean {
  if (!row.auth.required) return true;
  const auth = row.sdk.descriptor.auth;
  if (auth === "none") return true;
  const has = (scheme: string): boolean => (Object.hasOwn(identity.extraCredentialEnv, scheme) ? target.extra[scheme] !== undefined : target.credential !== undefined);
  if (Array.isArray(auth) && auth.length) return auth.some((alternative) => alternative.every(has));
  return target.credential !== undefined || Object.keys(target.extra).length > 0;
}

function idempotencyHeader(row: OperationRow): string {
  return row.idempotency.header ?? row.sdk.descriptor.idempotency?.header ?? "idempotency-key";
}

/** The key the call carries: the caller's, else the one sent as the row's idempotency input, else a minted one when the row says so. */
function keyOf(row: OperationRow, input: SdkCallInput, ctx: InvokeContext): string | undefined {
  if (ctx.idempotencyKey !== undefined && ctx.idempotencyKey !== "") return ctx.idempotencyKey;
  const header = idempotencyHeader(row).toLowerCase();
  for (const [name, value] of Object.entries(input.headers)) if (name.toLowerCase() === header && value) return value;
  if (row.idempotency.mint === "when-declared" && row.idempotency.header) return ctx.newId();
  return undefined;
}

function queryText(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) params.append(name, String(item));
    else if (isPlainObject(value)) for (const [key, item] of Object.entries(value)) params.append(`${name}[${key}]`, String(item));
    else params.append(name, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** What would be sent, with every secret redacted. The credential itself is placed by the SDK and not shown. */
function planned(row: OperationRow, input: SdkCallInput, ctx: InvokeContext, key: string | undefined): PlannedRequest {
  const secrets = targetSecrets(ctx.target);
  const path = row.path.replace(/\{([^}]+)\}/g, (_whole, name: string) => encodeURIComponent(String(input.path[name] ?? `{${name}}`)));
  const query = { ...input.query, ...(row.dispatch?.query ?? {}) };
  const headers: Record<string, string> = { "user-agent": ctx.table.identity.userAgent[ctx.surface] };
  for (const [name, value] of Object.entries({ ...input.headers, ...(row.dispatch?.headers ?? {}) })) headers[name.toLowerCase()] = redact(value, secrets);
  if (key !== undefined) headers[idempotencyHeader(row).toLowerCase()] = key;
  const body = input.body === undefined ? undefined : JSON.parse(redact(JSON.stringify(input.body), secrets)) as unknown;
  return { method: row.method.toUpperCase(), url: redact(`${ctx.target.baseUrl.replace(/\/+$/, "")}${path}${queryText(query)}`, secrets), headers, ...(body !== undefined ? { body } : {}) };
}

function first(fields: readonly { message: string }[]): string {
  return fields.length === 1 ? fields[0]!.message : `${fields[0]!.message} (and ${fields.length - 1} more)`;
}

/**
 * One page as a call's answer. `meta.page` names the next page when a later call can ask for it: the value the SDK's
 * page step sets on one of the row's inputs (string or number), or null on the last page. A next page reached only by
 * a URL (a Link header, a next URL) has no input to take it, so no page is named.
 */
function onePage(row: OperationRow, page: SdkPage, meta: ResultMeta): { value: unknown; meta: SdkResponseMeta } {
  const fetched = page.items.length;
  if (!page.hasNext) {
    meta.page = { next: null, fetched, complete: true };
  } else if (page.next?.kind === "set" && (typeof page.next.value === "string" || (typeof page.next.value === "number" && Number.isFinite(page.next.value)))) {
    const slot = page.next;
    const target = row.inputs.find((spec) => spec.in === slot.in && spec.wire === slot.name);
    if (target) meta.page = { next: slot.value as string | number, fetched, complete: false, input: target.id };
  }
  return { value: page.body, meta: page.meta };
}

/** The only function that reaches the network. Never throws for an API, validation, safety or network problem. */
export async function invoke(row: OperationRow, raw: RawArgs, ctx: InvokeContext): Promise<CommandResult> {
  const meta: ResultMeta = { attempts: 0, waitedMs: 0, warnings: [] };
  let reached = false;
  const identity = ctx.table.identity;
  // An old spelling's warning names the operation as this surface spells it.
  const aliasFacts = ctx.alias !== undefined ? { alias: ctx.alias, surface: ctx.surface } : {};
  const fail = (failure: Failure): CommandResult => {
    meta.warnings.push(...warningsFor(row, aliasFacts, ctx.warnings));
    return { ok: false, failure, meta };
  };
  try {
    if (row.response.kind === "sse" && ctx.mode !== "stream") {
      return fail(makeFailure("unsupported", `${row.key} answers with an event stream; read it in stream mode`));
    }
    // 1. Validation.
    const types = await typesOf(ctx.table, row);
    const valid = validateInput(row, raw, types, ctx.surface);
    if (!valid.ok) return fail(makeFailure("validation", `The input is not valid: ${first(valid.fields)}. Nothing was sent.`, { fields: valid.fields }));
    const input = valid.input;
    // 2. The gate.
    const decision = gate(row, input, ctx.target, ctx.consent);
    if (!decision.allow) {
      const failure = decision.request ? { ...decision.failure, detail: { ...decision.failure.detail, request: decision.request } } : decision.failure;
      return fail(failure);
    }
    // 3. The credential.
    if (!credentialFor(row, ctx.target, identity)) {
      return fail(makeFailure("auth_missing", `No credential for ${row.key}: set ${identity.credentialEnv} or store one with ${identity.bins.cli} auth login. Nothing was sent.`, {
        next: await nextSteps(row, "auth_missing", input, ctx.table),
      }));
    }
    // 4. The key and the retries.
    const key = keyOf(row, input, ctx);
    const retries = row.retry.class === "safe" || row.retry.class === "idempotent" || key !== undefined ? (ctx.maxRetries ?? DEFAULT_MAX_RETRIES) : 0;
    if (key !== undefined) meta.idempotencyKey = key;
    // 5. A dry run sends nothing.
    if (ctx.dryRun) {
      meta.planned = planned(row, input, ctx, key);
      meta.warnings.push(...warningsFor(row, { ...aliasFacts, production: ctx.target.production }, ctx.warnings));
      return { ok: true, data: null, meta };
    }
    // 6. Through the bridge only.
    let rateLimitedMs = 0;
    const onAttempt = (info: AttemptInfo): void => {
      if (info.status === 429 && info.waitMs) rateLimitedMs += info.waitMs;
    };
    const options = (): SdkCallOptions => ({
      signal: ctx.deadline.signal,
      totalTimeoutMs: ctx.deadline.remainingMs(),
      maxRetries: retries,
      ...(key !== undefined ? { idempotencyKey: key } : {}),
      baseUrl: ctx.target.baseUrl,
      ...(ctx.target.credential ? { credential: { env: ctx.target.credential.env, value: ctx.target.credential.value } } : {}),
      ...(Object.keys(ctx.target.extra).length ? { extraCredentials: { ...ctx.target.extra } } : {}),
      userAgent: identity.userAgent[ctx.surface],
      onAttempt,
    });
    const failed = async (error: unknown, extra: { fetched?: number; pages?: number; resume?: string | null } = {}): Promise<CommandResult> => {
      let sdk: SdkFailure | undefined;
      try {
        sdk = ctx.sdk.classify(error);
      } catch {
        sdk = undefined;
      }
      if (!sdk) {
        const message = `${row.key} failed with an error the SDK does not name: ${redact(error instanceof Error ? error.message : String(error), targetSecrets(ctx.target))}`;
        // A state-changing call that may have gone out is still an unknown outcome, whatever failed.
        if (!reached || !isUnsafe(row)) return fail(makeFailure("internal", message, { sent: reached ? "maybe" : "none", ...(key !== undefined ? { idempotencyKey: key } : {}) }));
        sdk = { kind: "api", message, retryable: false, sent: "maybe", attempts: 0 };
      }
      if (sdk.kind === "aborted" && ctx.deadline.reason === "timeout") sdk = { ...sdk, kind: "timeout" };
      if (extra.pages) sdk = { ...sdk, sent: "yes" };
      const failure = failureFor(row, sdk, { identity, target: ctx.target, input, ...(key !== undefined ? { idempotencyKey: key } : {}) });
      failure.next = await nextSteps(row, failure.reason, input, ctx.table);
      if (extra.fetched !== undefined) failure.detail = { ...failure.detail, fetched: extra.fetched, ...(extra.resume ? { next: extra.resume } : {}) };
      meta.attempts += sdk.attempts;
      if (sdk.status !== undefined) meta.status = sdk.status;
      if (failure.requestId !== undefined) meta.requestId = failure.requestId;
      return fail(failure);
    };

    if (ctx.mode === "stream") {
      reached = true;
      let iterator: AsyncIterator<unknown>;
      let head: IteratorResult<unknown>;
      try {
        iterator = ctx.sdk.stream(row.key, input, options())[Symbol.asyncIterator]();
        head = await iterator.next();
      } catch (error) {
        return await failed(error);
      }
      meta.attempts = Math.max(1, meta.attempts);
      meta.warnings.push(...warningsFor(row, { ...aliasFacts, production: ctx.target.production }, ctx.warnings));
      const classify = async (error: unknown): Promise<never> => {
        const result = await failed(error);
        throw new FailureError(result.ok ? makeFailure("internal", "the stream failed") : result.failure);
      };
      const events: AsyncIterable<unknown> = {
        [Symbol.asyncIterator]: () => {
          let pending: IteratorResult<unknown> | undefined = head;
          return {
            next: async () => {
              if (pending) {
                const out = pending;
                pending = undefined;
                return out;
              }
              try {
                return await iterator.next();
              } catch (error) {
                return classify(error);
              }
            },
            return: async (value?: unknown) => {
              await iterator.return?.(value);
              return { done: true, value: undefined };
            },
          };
        },
      };
      return { ok: true, data: events, meta };
    }

    if (ctx.mode === "collect" && row.page) {
      reached = true;
      // The envelope of every page is checked too: a 200 whose items field is missing or not an array is drift, not an
      // empty list. One note per path and expectation, at most ten, however many pages broke the same way.
      const envelope: DriftNote[] = [];
      const seen = new Set<string>();
      const onPage = (body: unknown): void => {
        for (const note of envelopeDrift(row, body, types)) {
          const key = `${note.instancePath}\u0000${note.expected}`;
          if (envelope.length < 10 && !seen.has(key)) {
            seen.add(key);
            envelope.push(note);
          }
        }
      };
      const outcome = await collect(row, input, ctx.paging ?? { maxAll: DEFAULT_MAX_ALL }, { sdk: ctx.sdk, options, deadline: ctx.deadline, onPage });
      meta.attempts += outcome.attempts;
      meta.waitedMs += outcome.waitedMs;
      if (!outcome.ok) {
        if ("failure" in outcome) {
          if (outcome.attempts === 0) reached = false;
          return fail(outcome.failure);
        }
        return await failed(outcome.error, { fetched: outcome.fetched, pages: outcome.pages, resume: outcome.resume });
      }
      const { collected } = outcome;
      const item = row.response.item;
      const drift: DriftNote[] = [...envelope];
      if (item) collected.data.forEach((value, index) => drift.push(...driftOf(validateValue(value, item, types, { direction: "response", maxViolations: 10 }), `/${index}`)));
      const data = ctx.strip && item && !drift.length ? collected.data.map((value) => stripUndocumented(value, item, types)) : collected.data;
      if (outcome.meta) {
        meta.status = outcome.meta.status;
        if (outcome.meta.requestId !== undefined) meta.requestId = outcome.meta.requestId;
      }
      meta.page = { next: collected.next, fetched: collected.fetched, complete: collected.complete };
      if (drift.length) meta.drift = drift;
      meta.warnings.push(...warningsFor(row, {
        ...(outcome.meta ? { headers: outcome.meta.headers } : {}),
        ...aliasFacts,
        rateLimitedMs,
        ...(outcome.truncated ? { truncated: { kept: collected.fetched, limit: ctx.paging?.maxAll ?? DEFAULT_MAX_ALL } } : {}),
      }, ctx.warnings));
      return { ok: true, data, meta };
    }

    reached = true;
    let value: unknown;
    try {
      // One page of a list goes through the SDK's page step, so the result names the next page as the API's own value
      // for the list's input. It is the list's first request as the SDK sends it: call()'s, except that a page list
      // with a declared next page also sends its start page (firstRequest in runtime/ts/src/pagination.ts).
      const answer = row.page ? onePage(row, await ctx.sdk.page(row.key, input, options()), meta) : await ctx.sdk.call(row.key, input, options());
      value = answer.value;
      meta.status = answer.meta.status;
      if (answer.meta.requestId !== undefined) meta.requestId = answer.meta.requestId;
      meta.attempts = answer.meta.attempts;
      meta.waitedMs = answer.meta.waitedMs;
      meta.warnings.push(...warningsFor(row, { headers: answer.meta.headers, ...aliasFacts, rateLimitedMs, production: ctx.target.production }, ctx.warnings));
    } catch (error) {
      return await failed(error);
    }
    // 8. Drift is checked on what came back; undocumented fields are stripped only from a value that holds.
    const drift = validateOutput(row, value, types);
    if (drift.length) meta.drift = drift;
    const use = row.response.type;
    const data = ctx.strip && use && !drift.length ? stripUndocumented(value, use, types) : value;
    return { ok: true, data, meta };
  } catch (error) {
    return { ok: false, failure: makeFailure("internal", `internal error in the kit runtime: ${redact(error instanceof Error ? error.message : String(error), targetSecrets(ctx.target))}`, { sent: reached ? "maybe" : "none" }), meta };
  }
}
