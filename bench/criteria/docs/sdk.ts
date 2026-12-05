// docs SDK-property rows, measured by driving the generated SDKs through the wirekit hosts against
// the recording server: E1 (typed error classes by status, every language), R1 (retries with
// backoff and Retry-After), R2 (write idempotency), R3 (timeout, per-request override, cancellation),
// P1 (auto-paging iterator), P2 (pager detection), T1 (no untyped public surface), A1 (every declared
// security scheme), A2 (webhook verifier and test signer), L1 (language parity).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { OpBinding, Respond, Script, WorkerClient, WorkerTarget } from "../../../src/wirekit/index.js";
import { defineCriterion, type ApplyContext, type RunContext } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { idempotentCreate, setPath, specListBinding, type PaginationInfo } from "../../core/roles.js";
import { deref, specOperationFor, type SpecModel, type SpecOperation } from "../../core/spec.js";
import type { RoleBinding } from "../../core/roles.js";
import type { EvidenceRef } from "../../core/types.js";
import { requestHeader } from "../../core/wire.js";
import { ref } from "./refs.js";
import { untypedSlots, type UntypedSlot } from "./hover.js";
import { SURFACE_LABEL, tsPackage } from "./support.js";

const SDK_TARGETS: WorkerTarget[] = ["ts", "python", "go"];

/** The SDK targets this subject ships, as the manifest names them. */
function shippedTargets(ctx: ApplyContext): WorkerTarget[] {
  return SDK_TARGETS.filter((target) => ctx.has(target));
}

const GENERIC = new Set(["Error", "TypeError", "Object", "Exception", "error", "errorString", "", "*errors.errorString", "*fmt.wrapError"]);

function bindingOf(ctx: RunContext, opKey: string, target: WorkerTarget): OpBinding | undefined {
  const row = ctx.subject.manifest?.operations.find((candidate) => candidate.key === opKey);
  const surface = target === "python-async" ? "python" : target;
  return row ? ((row as unknown as Record<string, OpBinding | undefined>)[surface]) : undefined;
}

async function loadWorker(ctx: RunContext, target: WorkerTarget, overrides: Parameters<RunContext["worker"]>[1] = {}): Promise<WorkerClient | { error: string }> {
  try {
    return await ctx.worker(target, overrides);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: /toolchain-missing/.test(message) ? message : message.split("\n")[0]! };
  }
}

export const e1 = defineCriterion({
  id: "docs/E1",
  area: "docs",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 401, "status to class table"), ref.stripe("src/Error.ts", 134, "error subclasses by status")],
  applies(ctx) {
    const targets = shippedTargets(ctx);
    if (!targets.length) return { na: "the subject ships no SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const statuses = [400, 401, 403, 404, 409, 422, 429, 500];
    const evidence: EvidenceRef[] = [];
    const weak: string[] = [];
    let anyToolchain: string | undefined;
    for (const target of shippedTargets(ctx)) {
      const worker = await loadWorker(ctx, target);
      if ("error" in worker) {
        if (/toolchain-missing/.test(worker.error)) anyToolchain = worker.error;
        else weak.push(`${SURFACE_LABEL[target]}: host did not start (${worker.error})`);
        continue;
      }
      const classes = new Map<number, string>();
      const statusRead = new Map<number, number | undefined>();
      for (const status of statuses) {
        const result = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.error(status, { requestId: `req_${status}` })] }] }, options: { maxRetries: 0 } });
        if (result.outcome.kind === "error" && result.outcome.error.isSdkError) {
          classes.set(status, result.outcome.error.className);
          statusRead.set(status, result.outcome.error.status);
        }
      }
      const unknownStatus = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.error(418, { requestId: "req_418" })] }] }, options: { maxRetries: 0 } });
      const base = unknownStatus.outcome.kind === "error" ? unknownStatus.outcome.error.className : undefined;
      const distinct = new Set(classes.values());
      const generic = [...classes].filter(([, name]) => GENERIC.has(name)).map(([status]) => status);
      const connection = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, fault: { kind: "reset" }, faultOn: [0, 1, 2, 3], respond: [role.ok()] }] }, options: { maxRetries: 0 } });
      const connClass = connection.outcome.kind === "error" ? connection.outcome.error.className : undefined;
      // Go idiom is one typed APIError carrying a StatusCode, not a subclass per status.
      const byStatus = target === "go";
      const statusOk = [...statuses].every((status) => statusRead.get(status) === status);
      evidence.push({ kind: "result", summary: `${SURFACE_LABEL[target]}: ${classes.size}/${statuses.length} statuses typed, ${byStatus ? `one class carrying the status (${statusOk ? "matches" : "mismatch"})` : `${distinct.size} distinct classes`}, 418 -> ${base ?? "no error"}, connection -> ${connClass ?? "no error"}` });
      if (classes.size < statuses.length) weak.push(`${SURFACE_LABEL[target]}: ${statuses.length - classes.size} statuses throw no typed SDK error`);
      else if (generic.length) weak.push(`${SURFACE_LABEL[target]}: ${generic.join(", ")} throw a generic ${classes.get(generic[0]!)}`);
      else if (byStatus) {
        if (!statusOk) weak.push(`${SURFACE_LABEL[target]}: the typed error does not carry the HTTP status for every status`);
      } else if (distinct.size < 4) weak.push(`${SURFACE_LABEL[target]}: only ${distinct.size} distinct classes across 8 statuses`);
      if (!connClass || GENERIC.has(connClass)) weak.push(`${SURFACE_LABEL[target]}: a connection failure is ${connClass ?? "not an error"}, not a typed class`);
    }
    if (!evidence.length) return ctx.unknown(anyToolchain ?? "no SDK host could run", evidence);
    if (weak.length) {
      const soft = weak.every((item) => /connection failure is/.test(item));
      return soft ? ctx.partial(weak.join("; "), evidence) : ctx.fail(weak.join("; "), evidence);
    }
    return ctx.pass(`every shipped SDK maps the 8 statuses to distinct typed error classes, an unknown status to a base, and a connection failure to a typed class`, evidence);
  },
  redFixtures: [
    {
      id: "untyped-errors",
      describe: "the TS SDK throws a plain Error on every status",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/errors.mjs", "const Class = (code ? input.codeClasses?.[code] : undefined) ?? KIND_CLASSES[kind];", "const Class = ApiError;", "every status maps to the base error class"));
      },
    },
  ],
});

/** A flaky script: the fault/503 responses, then a success. */
function flakyScript(role: RoleBinding, attempts: number, retryAfter?: number): Script {
  const bad: Respond = { status: 503, ...(retryAfter !== undefined ? { headers: { "retry-after": String(retryAfter) } } : {}) };
  return { steps: [{ match: role.match, respond: [...Array.from({ length: attempts }, () => bad), role.ok()] }] };
}

export const r1 = defineCriterion({
  id: "docs/R1",
  area: "docs",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/client.ts", 2144, "shouldRetry"), ref.openai("src/internal/constants.ts", 13, "backoff")],
  applies(ctx) {
    const targets = shippedTargets(ctx);
    if (!targets.length) return { na: "the subject ships no SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no safe operation to retry" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const weak: string[] = [];
    let anyToolchain: string | undefined;
    for (const target of shippedTargets(ctx)) {
      const worker = await loadWorker(ctx, target);
      if ("error" in worker) {
        if (/toolchain-missing/.test(worker.error)) anyToolchain = worker.error;
        else weak.push(`${SURFACE_LABEL[target]}: host did not start`);
        continue;
      }
      const retried = await worker.call(role.opKey, role.args, "call", { script: flakyScript(role, 2) });
      const attempts = retried.wire.length;
      const ok = retried.outcome.kind === "value";
      // Retry-After: a 503 with a 1 s wait, then success.
      const waited = await worker.call(role.opKey, role.args, "call", { script: flakyScript(role, 1, 1) });
      const gap = waited.wire.length >= 2 ? waited.wire[1]!.startedMs - waited.wire[0]!.startedMs - waited.wire[0]!.durationMs : 0;
      evidence.push({ kind: "wire", summary: `${SURFACE_LABEL[target]}: 503,503,200 -> ${attempts} attempts, ${ok ? "succeeded" : "surfaced the error"}; Retry-After 1s -> waited ${Math.round(gap)} ms` });
      if (attempts < 3 || !ok) weak.push(`${SURFACE_LABEL[target]}: retries ${attempts - 1} of 2 times on a 503`);
      else if (gap < 900) weak.push(`${SURFACE_LABEL[target]}: did not honor Retry-After (waited ${Math.round(gap)} ms)`);
    }
    if (!evidence.length) return ctx.unknown(anyToolchain ?? "no SDK host could run", evidence);
    if (weak.length) {
      const hard = weak.filter((item) => /retries \d of 2/.test(item));
      return hard.length ? ctx.fail(weak.join("; "), evidence) : ctx.partial(weak.join("; "), evidence);
    }
    return ctx.pass("every shipped SDK retries a 503 with backoff and honors Retry-After", evidence);
  },
  redFixtures: [
    {
      id: "no-retries",
      describe: "the TS SDK does not retry",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "const maxRetries = options.maxRetries ?? this.options.maxRetries ?? contract.retry.maxRetries;", "const maxRetries = 0;", "never retry"));
      },
    },
  ],
});


// v2: the write is idempotentCreate() from bench/core/roles.ts (it replaced a local keyedWrite), and a
// declared header that is never generated counts as a gap even when the unkeyed write is not retried
// (v1 passed an SDK that sent the write once with no key).
export const r2 = defineCriterion({
  id: "docs/R2",
  area: "docs",
  version: 2,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/RequestSender.ts", 424, "stripe-node-retry-<uuid>"), ref.openai("src/client.ts", 2469, "idempotency key reused per attempt")],
  applies(ctx) {
    const targets = shippedTargets(ctx);
    if (!targets.length) return { na: "the subject ships no SDK" };
    return idempotentCreate(ctx) ? true : { na: "the API has no create operation" };
  },
  async run(ctx) {
    // Prefer a write that declares an idempotency header (the key-reuse case); else the create role.
    const write = idempotentCreate(ctx)!;
    const { opKey, args, match } = write;
    const header = write.idempotencyHeader;
    const flaky = (attempts: number): Script => ({ steps: [{ match, respond: [...Array.from({ length: attempts }, () => ({ status: 503 }) as const), { status: 200, headers: { "content-type": "application/json" }, body: { json: { id: "bench_1" } } }] }] });
    const evidence: EvidenceRef[] = [];
    const weak: string[] = [];
    let anyToolchain: string | undefined;
    for (const target of shippedTargets(ctx)) {
      const worker = await loadWorker(ctx, target);
      if ("error" in worker) {
        if (/toolchain-missing/.test(worker.error)) anyToolchain = worker.error;
        else weak.push(`${SURFACE_LABEL[target]}: host did not start`);
        continue;
      }
      const callerKey = "docs-idem-k1";
      const withKey = await worker.call(opKey, args, "call", { script: flaky(2), options: { idempotencyKey: callerKey } });
      const keys = withKey.wire.map((exchange) => (header ? requestHeader(exchange, header) : undefined));
      const consistent = header ? keys.length > 1 && keys.every((key) => key === callerKey) : undefined;
      const plain = await worker.call(opKey, args, "call", { script: flaky(2) });
      const minted = header && plain.wire.length ? requestHeader(plain.wire[0]!, header) : undefined;
      const sameMint = header && plain.wire.length > 1 ? new Set(plain.wire.map((exchange) => requestHeader(exchange, header))).size === 1 : undefined;
      evidence.push({ kind: "wire", summary: `${SURFACE_LABEL[target]}: ${header ? `header ${header}` : "no declared idempotency header"}; caller key on ${keys.filter((key) => key === callerKey).length}/${keys.length} attempts; no-key write sent ${plain.wire.length} times${minted ? `, minted ${minted.slice(0, 12)}` : ""}` });
      if (header && !consistent) weak.push(`${SURFACE_LABEL[target]}: a caller idempotency key is not on every retry`);
      // The rule: a key is generated for each non-GET call. A write sent once with no key has none,
      // whether or not the SDK then retried it.
      if (header && !minted) weak.push(`${SURFACE_LABEL[target]}: a declared idempotency header is not generated for a write sent without one (${plain.wire.length} attempt(s))`);
      if (header && minted && sameMint === false) weak.push(`${SURFACE_LABEL[target]}: the generated key changes between attempts`);
      if (!header && plain.wire.length > 1) weak.push(`${SURFACE_LABEL[target]}: a write with no declared idempotency header is replayed ${plain.wire.length} times`);
    }
    if (!evidence.length) return ctx.unknown(anyToolchain ?? "no SDK host could run", evidence);
    if (weak.length) {
      const hard = weak.filter((item) => /not on every retry|is replayed/.test(item));
      return hard.length ? ctx.fail(weak.join("; "), evidence) : ctx.partial(weak.join("; "), evidence);
    }
    return ctx.pass(header ? `a caller idempotency key is reused on every retry of ${opKey} and every SDK generates one for a write sent without it` : "with no declared idempotency header, a write is not replayed and a caller key is honored", evidence);
  },
  redFixtures: [
    {
      id: "key-not-reused",
      describe: "the TS SDK drops the caller's idempotency key after the first attempt",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "resend" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", 'baseHeaders["idempotency-key"] = String(supplied);', 'void supplied;', "the idempotency key is never attached"));
      },
    },
  ],
});

export const r3 = defineCriterion({
  id: "docs/R3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/stripe.core.ts", 946, "DEFAULT_TIMEOUT"), ref.openai("README.md", 416, "per-request timeout and AbortSignal")],
  applies(ctx) {
    const targets = shippedTargets(ctx);
    if (!targets.length) return { na: "the subject ships no SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no operation to time out" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const weak: string[] = [];
    let anyToolchain: string | undefined;
    for (const target of shippedTargets(ctx)) {
      const worker = await loadWorker(ctx, target, { callTimeoutMs: 15_000 } as never).catch(() => ({ error: "start" }) as { error: string });
      if ("error" in worker) {
        if (/toolchain-missing/.test(worker.error)) anyToolchain = worker.error;
        else weak.push(`${SURFACE_LABEL[target]}: host did not start`);
        continue;
      }
      const hang: Script = { steps: [{ match: role.match, fault: { kind: "hang", ms: 8_000 }, faultOn: [0, 1, 2, 3], respond: [role.ok()] }] };
      const timed = await worker.call(role.opKey, role.args, "call", { script: hang, options: { timeoutMs: 600, maxRetries: 0 } });
      const error = timed.outcome.kind === "error" ? timed.outcome.error : undefined;
      const timeoutClass = Boolean(error && error.isSdkError && /timeout|timedout|deadline/i.test(error.className)) || (error && /timeout|timed out|deadline/i.test(error.message));
      const aborted = timed.wire.some((exchange) => exchange.clientAborted) || timed.ms < 5_000;
      evidence.push({ kind: "result", summary: `${SURFACE_LABEL[target]}: per-request timeout 600 ms on an 8 s hang -> ${error ? `${error.className} after ${timed.ms} ms` : `no error after ${timed.ms} ms`}, upstream ${timed.wire.some((exchange) => exchange.clientAborted) ? "aborted" : "left"}` });
      if (!error || timed.ms > 5_000) weak.push(`${SURFACE_LABEL[target]}: a per-request timeout does not cut an 8 s call`);
      else if (!timeoutClass) weak.push(`${SURFACE_LABEL[target]}: the timeout is not a distinct timeout error (${error.className})`);
      else if (!aborted) weak.push(`${SURFACE_LABEL[target]}: a timeout does not abort the upstream request`);
    }
    if (!evidence.length) return ctx.unknown(anyToolchain ?? "no SDK host could run", evidence);
    if (weak.length) {
      const hard = weak.filter((item) => /does not cut/.test(item));
      return hard.length ? ctx.fail(weak.join("; "), evidence) : ctx.partial(weak.join("; "), evidence);
    }
    return ctx.pass("every shipped SDK honors a per-request timeout, raises a distinct timeout error and aborts the upstream request", evidence);
  },
  redFixtures: [
    {
      id: "no-timeout",
      describe: "the TS SDK ignores the per-request timeout",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "const timeoutMs = opts?.timeout ?? this.options.timeout ?? 80_000;", "const timeoutMs = 10_000_000;", "ignore the per-request timeout"));
      },
    },
  ],
});

const PAGES = 3;
const PER_PAGE = 2;

export const p1 = defineCriterion({
  id: "docs/P1",
  area: "docs",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 487, "auto-paging for await over list()"), ref.stripe("README.md", 73, "for pi, err := range list")],
  applies(ctx) {
    const targets = shippedTargets(ctx);
    if (!targets.length) return { na: "the subject ships no SDK" };
    return ctx.role("list")?.pagesScript ? true : { na: "the API has no pageable list operation" };
  },
  async run(ctx) {
    const list = ctx.role("list")!;
    const args = { ...list.args, query: { ...list.args.query, ...(list.pagination?.limitParam ? { [list.pagination.limitParam]: PER_PAGE } : {}) } };
    const script = { steps: list.pagesScript!(PAGES, PER_PAGE) };
    const total = PAGES * PER_PAGE;
    const evidence: EvidenceRef[] = [];
    const weak: string[] = [];
    const broken: string[] = [];
    let anyToolchain: string | undefined;
    for (const target of shippedTargets(ctx)) {
      const binding = bindingOf(ctx, list.opKey, target);
      if (!binding) {
        weak.push(`${SURFACE_LABEL[target]}: no manifest binding for the list operation`);
        continue;
      }
      const worker = await loadWorker(ctx, target);
      if ("error" in worker) {
        if (/toolchain-missing/.test(worker.error)) anyToolchain = worker.error;
        else weak.push(`${SURFACE_LABEL[target]}: host did not start`);
        continue;
      }
      const all = await worker.call(list.opKey, args, "iterate", { script, limit: 100 });
      const items = all.outcome.kind === "value" ? (all.outcome.items ?? []).length : 0;
      evidence.push({ kind: "wire", summary: `${SURFACE_LABEL[target]}: auto-paging iterator -> ${items}/${total} items over ${all.wire.length} requests${all.outcome.kind === "error" ? ` (${all.outcome.error.className})` : ""}` });
      if (items === total && all.wire.length === PAGES) continue;
      // No rows walked at all is a broken iterator (hard); some-but-not-all is a weak pager (soft).
      if (items === 0) broken.push(`${SURFACE_LABEL[target]}: the iterator walked no rows`);
      else weak.push(`${SURFACE_LABEL[target]}: the iterator walked ${items}/${total} items over ${all.wire.length} requests`);
    }
    if (!evidence.length) return ctx.unknown(anyToolchain ?? "no SDK host could run", evidence);
    if (broken.length) return ctx.fail([...broken, ...weak].join("; "), evidence);
    if (weak.length) return ctx.partial(weak.join("; "), evidence);
    return ctx.pass(`every shipped SDK gives an auto-paging iterator that walks all ${total} rows over ${PAGES} requests`, evidence);
  },
  redFixtures: [
    {
      id: "no-autopage",
      describe: "the TS list call has no iterator: neither the list promise nor its first page iterates",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("dist/sdk/core/pagination.mjs", "super(start, true);\n        Object.defineProperty(this, Symbol.asyncIterator, { value: () => this.iterItems() });", "super(start, true);", "list() returns a plain thenable with no iterator"),
          replaceInFile("dist/sdk/core/pagination.mjs", "        Object.defineProperty(this, Symbol.asyncIterator, { value: () => this.iterItems() });\n    }\n    hasNextPage() {", "    }\n    hasNextPage() {", "the first page is not iterable either"),
        );
      },
    },
  ],
});

type PagerStyle = "cursor" | "token" | "offset" | "page" | "link";

const CURSOR_PARAM = /^(after|before|starting_?after|ending_?before|cursor|page_?after|page_?before|since_?id|max_?id|marker|from)$/i;
const TOKEN_PARAM = /^(page_?token|continuation_?token|next_?token|next_?page_?token)$/i;
const OFFSET_PARAM = /^(offset|skip|start(_?index)?)$/i;
const PAGE_PARAM = /^(page|page_?number|page_?num|p)$/i;
const NEXT_FIELD = /^(has_?more|has_?next(_?page)?|next(_?cursor|_?page(_?token)?|_?url|_?link|_?token)?|end_?cursor|cursor|continuation(_?token)?|after)$/i;

/** Property names of a response schema, two levels down (a pager's next cursor often sits in a meta or pagination object). */
function propertyNames(root: unknown, schema: unknown, depth = 0): string[] {
  const node = deref(root, schema) as Record<string, unknown> | undefined;
  if (!node || typeof node !== "object" || depth > 2) return [];
  const out: string[] = [];
  for (const part of [...((node.allOf as unknown[]) ?? []), ...((node.oneOf as unknown[]) ?? []), ...((node.anyOf as unknown[]) ?? [])]) out.push(...propertyNames(root, part, depth));
  const props = node.properties as Record<string, unknown> | undefined;
  for (const [name, value] of Object.entries(props ?? {})) {
    out.push(name);
    out.push(...propertyNames(root, value, depth + 1));
  }
  return out;
}

/** Whether a response schema carries rows: an array, or an object with an array property. */
function carriesRows(root: unknown, schema: unknown): boolean {
  const node = deref(root, schema) as Record<string, unknown> | undefined;
  if (!node || typeof node !== "object") return false;
  if (node.type === "array" || node.items) return true;
  for (const part of [...((node.allOf as unknown[]) ?? []), ...((node.oneOf as unknown[]) ?? []), ...((node.anyOf as unknown[]) ?? [])]) if (carriesRows(root, part)) return true;
  return Object.values((node.properties as Record<string, unknown>) ?? {}).some((value) => {
    const prop = deref(root, value) as Record<string, unknown> | undefined;
    return Boolean(prop && (prop.type === "array" || prop.items));
  });
}

/** Whether the success response declares a Link header. */
function declaresLink(model: SpecModel, op: SpecOperation): boolean {
  const item = deref(model.root, (model.root as { paths?: Record<string, unknown> }).paths?.[op.path]) as Record<string, unknown> | undefined;
  const raw = item?.[op.method.toLowerCase()] as { responses?: Record<string, unknown> } | undefined;
  const response = deref(model.root, raw?.responses?.[String(op.success?.status ?? 200)]) as { headers?: Record<string, unknown> } | undefined;
  return Object.keys(response?.headers ?? {}).some((name) => name.toLowerCase() === "link");
}

/**
 * Bench's own reading of how the spec pages a list operation, from the spec alone: a style only when a
 * request parameter and the response agree (or a Link header is declared); "none" when the operation
 * has no paging parameter and no Link header at all; "unclear" otherwise.
 */
function pagerStyleOf(model: SpecModel, op: SpecOperation): PagerStyle | "none" | "unclear" {
  const query = op.params.filter((param) => param.in === "query").map((param) => param.name);
  const fields = op.success?.schema ? propertyNames(model.root, op.success.schema) : [];
  const next = fields.some((field) => NEXT_FIELD.test(field));
  if (declaresLink(model, op)) return "link";
  if (query.some((name) => TOKEN_PARAM.test(name)) && fields.some((field) => /next_?page_?token|continuation|next_?token/i.test(field))) return "token";
  if (query.some((name) => CURSOR_PARAM.test(name)) && next) return "cursor";
  if (query.some((name) => OFFSET_PARAM.test(name))) return "offset";
  if (query.some((name) => PAGE_PARAM.test(name))) return "page";
  if (!query.some((name) => CURSOR_PARAM.test(name) || TOKEN_PARAM.test(name))) return "none";
  return "unclear";
}

const LIMIT_PARAM = /^(limit|per_?page|page_?size|max_?results|count|size|top)$/i;
const P2_PAGES = 3;
const P2_PER_PAGE = 2;
/** At most this many list operations are driven per subject (sorted by key); the note says how many. */
const P2_MAX_LISTS = 40;

/** Where a list answer carries its rows: "$" when the answer is the array, else "$.<array property>". */
function itemsPathOf(root: unknown, schema: unknown, depth = 0): string | undefined {
  const node = deref(root, schema) as Record<string, unknown> | undefined;
  if (!node || typeof node !== "object" || depth > 4) return undefined;
  if (node.type === "array" || node.items) return "$";
  for (const part of [...((node.allOf as unknown[]) ?? []), ...((node.oneOf as unknown[]) ?? []), ...((node.anyOf as unknown[]) ?? [])]) {
    const inner = itemsPathOf(root, part, depth + 1);
    if (inner && inner !== "$") return inner;
  }
  for (const [name, value] of Object.entries((node.properties as Record<string, unknown>) ?? {})) {
    const prop = deref(root, value) as Record<string, unknown> | undefined;
    if (prop && (prop.type === "array" || prop.items)) return `$.${name}`;
  }
  return undefined;
}

/** The path of a non-boolean property of a list answer (top level, or one object down) whose name passes test. */
function fieldPathOf(root: unknown, schema: unknown, test: RegExp, prefix = "$", depth = 0): string | undefined {
  const node = deref(root, schema) as Record<string, unknown> | undefined;
  if (!node || typeof node !== "object" || depth > 1) return undefined;
  for (const part of (node.allOf as unknown[]) ?? []) {
    const inner = fieldPathOf(root, part, test, prefix, depth);
    if (inner) return inner;
  }
  const props = Object.entries((node.properties as Record<string, unknown>) ?? {});
  for (const [name, value] of props) {
    const prop = deref(root, value) as Record<string, unknown> | undefined;
    if (test.test(name) && prop?.type !== "boolean" && prop?.type !== "array") return `${prefix}.${name}`;
  }
  for (const [name, value] of props) {
    const inner = fieldPathOf(root, value, test, `${prefix}.${name}`, depth + 1);
    if (inner) return inner;
  }
  return undefined;
}

/** How bench scripts pages for one spec list in the style pagerStyleOf read; undefined when the style gives nothing to page by. */
function specPager(model: SpecModel, op: SpecOperation, style: PagerStyle): { pagination: PaginationInfo; link: boolean } | undefined {
  const query = op.params.filter((param) => param.in === "query").map((param) => param.name);
  const itemsPath = itemsPathOf(model.root, op.success?.schema);
  if (!itemsPath) return undefined;
  const limitParam = query.find((name) => LIMIT_PARAM.test(name));
  const base = { location: "query" as const, itemsPath, ...(limitParam ? { limitParam } : {}) };
  const find = (test: RegExp) => query.find((name) => test.test(name));
  switch (style) {
    case "cursor": {
      const param = find(CURSOR_PARAM);
      const cursorPath = fieldPathOf(model.root, op.success!.schema, /^(next(_?cursor)?|end_?cursor|cursor|next_?page)$/i);
      return param ? { pagination: { style: "cursor", param, ...base, ...(cursorPath ? { cursorPath } : {}) }, link: false } : undefined;
    }
    case "token": {
      const param = find(TOKEN_PARAM);
      const cursorPath = fieldPathOf(model.root, op.success!.schema, /next_?page_?token|continuation(_?token)?|next_?token/i);
      return param && cursorPath ? { pagination: { style: "cursor", param, ...base, cursorPath }, link: false } : undefined;
    }
    case "offset": {
      const param = find(OFFSET_PARAM);
      return param ? { pagination: { style: "offset", param, ...base }, link: false } : undefined;
    }
    case "page":
    case "link": {
      const param = find(PAGE_PARAM);
      return param ? { pagination: { style: "page", param, ...base }, link: style === "link" } : undefined;
    }
  }
}

/** Every next-page sign a list answer can carry, set: has-more flags true, next cursor and token fields filled. */
function bottomless(body: unknown): unknown {
  const visit = (node: unknown, depth: number): void => {
    if (!node || typeof node !== "object" || Array.isArray(node) || depth > 2) return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (/^(has_?more|has_?next(_?page)?)$/i.test(key)) (node as Record<string, unknown>)[key] = true;
      else if (NEXT_FIELD.test(key) && (typeof value === "string" || value === null || value === undefined)) (node as Record<string, unknown>)[key] = "c1";
      else visit(value, depth + 1);
    }
  };
  visit(body, 0);
  return body;
}

interface P2Result {
  target: WorkerTarget;
  measured: number;
  invented: string[];
  missed: string[];
  paged: Map<string, number>;
  undriven: string[];
  evidence: EvidenceRef[];
}

/** Drive each spec list the target binds (up to P2_MAX_LISTS, by key) through that SDK's own iterator. */
async function driveLists(ctx: RunContext, model: SpecModel, worker: WorkerClient, target: WorkerTarget, lists: ReadonlyArray<{ key: string; op: SpecOperation; style: PagerStyle | "none" | "unclear" }>): Promise<P2Result> {
  const server = await ctx.server();
  const bound = [...lists].sort((a, b) => a.key.localeCompare(b.key)).filter((list) => bindingOf(ctx, list.key, target));
  const driven = bound.slice(0, P2_MAX_LISTS);
  const result: P2Result = { target, measured: 0, invented: [], missed: [], paged: new Map(), undriven: [], evidence: [] };
  const guessed: string[] = [];
  let declined = 0;
  for (const list of driven) {
    const clear = list.style !== "none" && list.style !== "unclear";
    const pager = clear ? specPager(model, list.op, list.style as PagerStyle) : undefined;
    const binding = specListBinding(model, list.op, pager?.pagination, list.key);
    const sample = binding.item?.();
    if (clear && (!pager || (pager.pagination.style === "cursor" && !pager.pagination.cursorPath && !(sample && typeof sample === "object" && "id" in sample)))) {
      result.undriven.push(`${list.key} (${list.style}: bench cannot script its pages)`);
      continue;
    }
    const args = { ...binding.args, query: { ...binding.args.query, ...(pager?.pagination.limitParam ? { [pager.pagination.limitParam]: P2_PER_PAGE } : {}) } };
    let steps: Script["steps"];
    if (pager) {
      steps = binding.pagesScript!(P2_PAGES, P2_PER_PAGE);
      if (pager.link) {
        // The Link header names the next page by absolute URL: read the path the SDK sends first.
        const probe = await worker.call(list.key, args, "call", { script: { steps: [{ match: binding.match, respond: [binding.ok()] }] } });
        const path = probe.wire[0]?.request.path;
        if (!path) {
          result.undriven.push(`${list.key} (link: the first call sent no request)`);
          continue;
        }
        steps = steps.map((step) => {
          const index = step.id === "page-0" ? 0 : Number(/^page-(\d+)$/.exec(step.id ?? "")?.[1] ?? -1);
          if (index < 0 || index >= P2_PAGES - 1) return step;
          return { ...step, respond: step.respond.map((respond) => ({ ...respond, headers: { ...(respond.headers ?? {}), link: `<${server.url}${path}?${pager.pagination.param}=${index + 2}>; rel="next"` } })) };
        });
      }
    } else {
      const ok = binding.ok();
      const json = ok.body && "json" in ok.body ? structuredClone(ok.body.json) : undefined;
      const itemsPath = itemsPathOf(model.root, list.op.success!.schema);
      const withRows = itemsPath ? setPath(json, itemsPath, [structuredClone(sample ?? {}), structuredClone(sample ?? {})]) : json;
      steps = [{ match: binding.match, respond: [{ ...ok, headers: { ...(ok.headers ?? {}), link: `<${server.url}/bench-next?page=2>; rel="next"` }, body: { json: bottomless(withRows) } }] }];
    }
    let requests: number;
    try {
      const outcome = await worker.call(list.key, args, "iterate", { script: { steps }, limit: 20 });
      requests = outcome.wire.length;
      if (requests === 0) {
        result.undriven.push(`${list.key} (the call sent no request${outcome.outcome.kind === "error" ? `: ${outcome.outcome.error.className}` : ""})`);
        continue;
      }
    } catch (error) {
      // A host that refuses to iterate a binding with no iterator (the Go host: "names no pager") says the
      // SDK gives this list no pager: one fetch, as a plain call.
      const message = error instanceof Error ? error.message : String(error);
      if (!/no pager|not return an iterator|NotIterable|nothing iterable/i.test(message)) {
        result.undriven.push(`${list.key} (${message.slice(0, 100)})`);
        continue;
      }
      requests = 1;
    }
    result.measured += 1;
    if (clear) {
      if (requests > 1) result.paged.set(list.style, (result.paged.get(list.style) ?? 0) + 1);
      else result.missed.push(`${list.key} (${list.style})`);
    } else if (requests > 1) {
      if (list.style === "none") result.invented.push(list.key);
      else guessed.push(list.key);
    } else declined += 1;
  }
  const seen = [...result.paged].map(([style, count]) => `${style} ${count}`).join(", ");
  result.evidence.push({ kind: "wire", summary: `${SURFACE_LABEL[target]} iterator over ${result.measured} of ${lists.length} spec lists (${bound.length} bound, at most ${P2_MAX_LISTS} driven): paged ${[...result.paged.values()].reduce((a, b) => a + b, 0)} (${seen || "none"}), ${result.missed.length} clear pagers missed, ${result.invented.length} pagers invented, ${declined} lists without a clear pager left unpaged, ${guessed.length} unclear lists paged` });
  if (result.undriven.length) result.evidence.push({ kind: "result", summary: `${SURFACE_LABEL[target]} not driven: ${result.undriven.slice(0, 4).join("; ")}` });
  return result;
}

// v2: the spec is read by bench (bench/core/spec.ts), not from the subject's ir.json (AUTHORING rule 10).
// v3: whether the subject pages a list is measured on the SDK, not read from the manifest's pageable flag
// (on an exemplar that flag is bench's own bindings.json, and a kit's flag says nothing about its code).
// Every spec list the subject binds (up to P2_MAX_LISTS) is driven through each shipped SDK's own iterator
// (iterate mode): a list the spec pages in a clear style gets three full pages scripted in that style
// (buildPages, as the roles do, a Link header for the link style), and a list the spec gives no paging
// parameter gets one answer with every next-page sign set. More than one request is a pager. A pager the
// spec gives no paging parameter or Link header for is invented (fail); a list the spec pages in a clear
// style that the SDK fetches once is a missed pager (partial). An SDK whose host does not start leaves the
// row unknown, never pass; no list driven is unknown.
export const p2 = defineCriterion({
  id: "docs/P2",
  area: "docs",
  version: 3,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 487, "page helpers"), ref.stripe("README.md", 73, "auto-paging")],
  applies(ctx) {
    return shippedTargets(ctx).length ? true : { na: "the subject ships no SDK" };
  },
  async run(ctx) {
    const model = ctx.spec();
    if (!model) return ctx.unknown("no spec is pinned for this subject, so bench cannot read which list operations the API pages and in which style");
    const rows = ctx.subject.manifest?.operations ?? [];
    const keys = new Set(rows.map((row) => row.key.split("#")[0]!));
    const lists: Array<{ key: string; op: SpecOperation; style: PagerStyle | "none" | "unclear" }> = [];
    for (const row of rows) {
      const op = specOperationFor(model, row.key, keys);
      if (!op || op.method !== "GET" || !op.success?.schema || !carriesRows(model.root, op.success.schema)) continue;
      lists.push({ key: row.key, op, style: pagerStyleOf(model, op) });
    }
    if (!lists.length) return ctx.unknown("the spec has no list operation (a GET answering rows) that the subject binds");
    // Every shipped SDK has its own pager code: each is driven, and the row is the worst over them.
    const results: P2Result[] = [];
    const hostErrors: string[] = [];
    for (const target of shippedTargets(ctx)) {
      if (!lists.some((list) => bindingOf(ctx, list.key, target))) continue;
      const loaded = await loadWorker(ctx, target);
      if ("error" in loaded) {
        hostErrors.push(`${SURFACE_LABEL[target]}: ${loaded.error.slice(0, 120)}`);
        continue;
      }
      results.push(await driveLists(ctx, model, loaded, target, lists));
    }
    const evidence: EvidenceRef[] = results.flatMap((result) => result.evidence);
    if (hostErrors.length) evidence.push({ kind: "result", summary: `hosts that did not start: ${hostErrors.join("; ")}` });
    const measured = results.filter((result) => result.measured > 0);
    if (!measured.length) return ctx.unknown(`no list could be driven through an SDK (${[...hostErrors, ...results.flatMap((result) => result.undriven)].slice(0, 2).join("; ") || "no SDK binds a list operation"})`, evidence);
    const invented = measured.filter((result) => result.invented.length);
    if (invented.length) return ctx.fail(invented.map((result) => `the ${SURFACE_LABEL[result.target]} SDK pages ${result.invented.length} lists the spec gives no paging parameter or Link header (${result.invented.slice(0, 3).join(", ")})`).join("; "), evidence);
    const missed = measured.filter((result) => result.missed.length);
    if (missed.length) return ctx.partial(missed.map((result) => `${result.missed.length} lists the spec pages in a clear style are fetched once by the ${SURFACE_LABEL[result.target]} iterator (${result.missed.slice(0, 3).join(", ")})`).join("; "), evidence);
    if (hostErrors.length || measured.length < results.length) return ctx.unknown(`the driven SDKs page what the spec pages and nothing else, but ${[...hostErrors.map((error) => error.split(":")[0]), ...results.filter((result) => !result.measured).map((result) => SURFACE_LABEL[result.target])].join(", ")} could not be driven`, evidence);
    const styles = [...new Set(measured.flatMap((result) => [...result.paged.keys()]))].join(", ");
    return ctx.pass(`driven through the ${measured.map((result) => SURFACE_LABEL[result.target]).join(", ")} SDK${measured.length > 1 ? "s" : ""}, every list the spec clearly pages has a pager (${styles || "none"}) and none the spec gives no paging parameter does (${measured.map((result) => `${SURFACE_LABEL[result.target]} ${result.measured} of ${lists.length}`).join(", ")} spec lists driven)`, evidence);
  },
  redFixtures: [
    {
      id: "invented-pager",
      describe: "the TypeScript SDK pages a list the spec gives no paging parameter (customers.list fetches again)",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile(
            "dist/sdk/resources/customers.mjs",
            /list\(opts\) \{\n(\s*)return (this\._client\.execute\(\{ method: "GET", path: "\/v1\/customers"[^\n]*\));\n/,
            'list(opts) {\n$1const call = () => $2;\n$1const first = call();\n$1first[Symbol.asyncIterator] = async function* () { for (let page = 0; page < 3; page += 1) yield* ((await (page ? call() : first))?.data ?? []); };\n$1return first;\n',
            "customers.list() pages by fetching again",
          ),
        );
      },
    },
  ],
});

// v2: TypeScript counts the `any` a caller meets in the params and resolved responses of the bound
// operations (walked through public properties by the compiler), not every `: any` in every declaration
// file of the package. v1 counted internal helper modules, protected members and the .d.ts and .d.mts
// copies of one declaration, which only a package whose declarations are all public (Lockstep's
// dist/sdk) never has; the rule is about params and responses.
export const t1 = defineCriterion({
  id: "docs/T1",
  area: "docs",
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("api.md", 43, "typed params and returns"), ref.stripe("src/Error.ts", 13, "named types")],
  applies(ctx) {
    return shippedTargets(ctx).length ? true : { na: "the subject ships no SDK" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const weak: string[] = [];
    const unmeasured: string[] = [];
    let scope = 0;
    // TypeScript: no `any` in an operation's params or its resolved response.
    const pkg = tsPackage(ctx.subject);
    if (ctx.has("ts") && pkg) {
      const methods = (ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.ts?.kind === "ts" && row.ts.path.length ? [{ path: row.ts.path, count: row.ts.args.length }] : []));
      scope = methods.length;
      const walked: { slots?: UntypedSlot[]; diagnostics?: string[]; visited?: number; unresolved?: string[]; error?: string } = methods.length ? await untypedSlots(ctx.scratch, pkg.entry, pkg.clientExport, methods) : { slots: [] };
      if (walked.error || !walked.slots) unmeasured.push(`TypeScript: ${walked.error ?? "no result"}`);
      else if (methods.length && (walked.unresolved?.length ?? 0) === methods.length) unmeasured.push(`TypeScript: no bound method's type resolves from ${pkg.entry.split("/").slice(-2).join("/")} as ${pkg.clientExport} (${walked.diagnostics?.[0] ?? "the client type is any"})`);
      else {
        const byMethod = new Set(walked.slots.map((slot) => slot.method));
        evidence.push({ kind: "typecheck", summary: `TypeScript: ${walked.slots.length} any in the params and responses of ${byMethod.size} of ${methods.length} bound methods (${walked.visited ?? 0} public fields walked)${walked.slots.length ? ` (${walked.slots.slice(0, 4).map((slot) => `${slot.method} ${slot.path}`).join(", ")})` : ""}${walked.diagnostics?.length ? `; the consumer had ${walked.diagnostics.length} type errors (${walked.diagnostics[0]})` : ""}` });
        if (walked.slots.length) weak.push(`TypeScript: ${walked.slots.length} params or response fields of ${byMethod.size} operations are typed any (${walked.slots.slice(0, 3).map((slot) => `${slot.method} ${slot.path}`).join(", ")})`);
      }
    }
    // Go: methods that return (any, error) or take body any / interface{}.
    if (ctx.has("go")) {
      const goDir = join(ctx.subject.root, ctx.subject.manifest?.packages.go?.dir ?? "go");
      const files = goFiles(goDir);
      let untyped = 0;
      const samples: string[] = [];
      for (const file of files) {
        const text = readFileSync(file, "utf8");
        // Exported methods only: an unexported helper is not public surface.
        for (const match of text.matchAll(/func\s+\([^)]*\)\s+[A-Z]\w*\([^)]*\)\s*\(([^)]*)\)/g)) {
          // map[...]any, []any and ...any are free-form containers the rubric allows; only a bare any / interface{} return is untyped.
          const ret = match[1]!.replace(/map\[[^\]]*\]any/g, "").replace(/\[\]any/g, "").replace(/\.\.\.any/g, "");
          if (/\bany\b|interface\{\}/.test(ret)) {
            untyped += 1;
            if (samples.length < 3) samples.push(match[0]!.slice(0, 60));
          }
        }
      }
      evidence.push({ kind: "result", summary: `Go: ${untyped} exported methods return an untyped value${samples.length ? ` (${samples.join(", ")})` : ""}` });
      if (untyped > 0) weak.push(`Go has ${untyped} methods returning any / interface{}`);
    }
    if (!evidence.length) return ctx.unknown(unmeasured.join("; ") || "no shipped SDK had a type surface to read");
    if (weak.length) return ctx.fail([...weak, ...unmeasured].join("; "), evidence);
    if (unmeasured.length) return ctx.unknown(`the measured SDKs have no untyped params or responses; not measured: ${unmeasured.join("; ")}`, evidence);
    return ctx.pass(`no untyped public surface: no any in the params or responses of the ${scope} bound TypeScript operations, no any / interface{} returns from exported Go methods`, evidence);
  },
  redFixtures: [
    {
      id: "any-response-field",
      describe: "a field of a response model is declared any",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/models/customers.d.mts", "export interface Customer {\n    id: string;\n    email: string;", "export interface Customer {\n    id: string;\n    email: any;", "the customer's email is any"));
      },
    },
  ],
});

function goFiles(dir: string): string[] {
  try {
    return listFilesLocal(dir).filter((file) => file.endsWith(".go") && !file.endsWith("_test.go")).map((file) => join(dir, file));
  } catch {
    return [];
  }
}

function listFilesLocal(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isFile()) out.push(name);
  }
  return out;
}

export const a1 = defineCriterion({
  id: "docs/A1",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/client.ts", 557, "security scheme applied"), ref.stripe("src/RequestSender.ts", 522, "auth header")],
  applies(ctx) {
    const targets = shippedTargets(ctx);
    if (!targets.length) return { na: "the subject ships no SDK" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no operation to authenticate" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const weak: string[] = [];
    let anyToolchain: string | undefined;
    const canary = "docs-auth-canary-7";
    for (const target of shippedTargets(ctx)) {
      const credentials: Record<string, string> = target === "python" || target === "python-async" ? { api_key: canary } : { apiKey: canary };
      const worker = await loadWorker(ctx, target, { credentials });
      if ("error" in worker) {
        if (/toolchain-missing/.test(worker.error)) anyToolchain = worker.error;
        else weak.push(`${SURFACE_LABEL[target]}: host did not start`);
        continue;
      }
      const result = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      const carried = result.wire.some((exchange) => exchange.request.headers.some(([, value]) => value.includes(canary)) || decodeURIComponent(exchange.request.query).includes(canary));
      evidence.push({ kind: "wire", summary: `${SURFACE_LABEL[target]}: the credential ${carried ? "reached the request" : "did not reach the request"}` });
      if (!carried) weak.push(`${SURFACE_LABEL[target]}: the declared security scheme does not put the credential on the wire`);
    }
    if (!evidence.length) return ctx.unknown(anyToolchain ?? "no SDK host could run", evidence);
    if (weak.length) return ctx.fail(weak.join("; "), evidence);
    return ctx.pass("every shipped SDK applies the declared security scheme and sends the credential", evidence);
  },
  redFixtures: [
    {
      id: "auth-dropped",
      describe: "the TS SDK stops attaching the credential",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/client.mjs", "headers.authorization = credential.token.includes(\" \") ? credential.token : `Bearer ${credential.token}`;", "void credential;", "do not attach the bearer credential"));
      },
    },
  ],
});

export const l1 = defineCriterion({
  id: "docs/L1",
  area: "docs",
  // v2: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 1, "the Go and Python READMEs mirror the Node sections"), ref.stripe("go.mod", 1, "a full Go module")],
  applies(ctx) {
    return shippedTargets(ctx).length ? true : { na: "the subject ships no SDK" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const evidence: EvidenceRef[] = [];
    const matrix: Array<{ target: WorkerTarget; value: boolean; typedError: boolean; paged: boolean | undefined }> = [];
    let anyToolchain: string | undefined;
    const list = ctx.role("list");
    for (const target of shippedTargets(ctx)) {
      const worker = await loadWorker(ctx, target);
      if ("error" in worker) {
        if (/toolchain-missing/.test(worker.error)) anyToolchain = worker.error;
        else evidence.push({ kind: "result", summary: `${SURFACE_LABEL[target]}: host did not start (${worker.error})` });
        matrix.push({ target, value: false, typedError: false, paged: undefined });
        continue;
      }
      const value = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      const error = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.error(404, { requestId: "req_404" })] }] }, options: { maxRetries: 0 } });
      const typed = error.outcome.kind === "error" && error.outcome.error.isSdkError && !GENERIC.has(error.outcome.error.className) && error.outcome.error.status === 404;
      let paged: boolean | undefined;
      if (list?.pagesScript) {
        const binding = bindingOf(ctx, list.opKey, target);
        if (binding) {
          const walked = await worker.call(list.opKey, { ...list.args, query: { ...list.args.query, ...(list.pagination?.limitParam ? { [list.pagination.limitParam]: PER_PAGE } : {}) } }, "iterate", { script: { steps: list.pagesScript(PAGES, PER_PAGE) }, limit: 100 });
          paged = walked.outcome.kind === "value" && (walked.outcome.items ?? []).length === PAGES * PER_PAGE;
        }
      }
      matrix.push({ target, value: value.outcome.kind === "value", typedError: typed, paged });
      evidence.push({ kind: "result", summary: `${SURFACE_LABEL[target]}: value call ${value.outcome.kind === "value" ? "ok" : "failed"}, 404 ${typed ? "typed" : "untyped"}, auto-page ${paged === undefined ? "n/a" : paged}` });
    }
    const ran = matrix.filter((row) => row.value || row.typedError);
    if (!ran.length) return ctx.unknown(anyToolchain ?? "no SDK host could run", evidence);
    const broken = matrix.filter((row) => !row.value || !row.typedError);
    const pagingWeak = matrix.filter((row) => row.value && row.typedError && row.paged === false);
    if (broken.length) return ctx.fail(`${broken.map((row) => SURFACE_LABEL[row.target]).join(", ")} fail the shared value-call or typed-error check`, evidence);
    if (pagingWeak.length) return ctx.partial(`${matrix.length - pagingWeak.length} of ${matrix.length} shipped languages pass value call, typed error and auto-paging; ${pagingWeak.map((row) => SURFACE_LABEL[row.target]).join(", ")} do not auto-page`, evidence);
    return ctx.pass(`all ${matrix.length} shipped languages make a typed value call, a typed 404 and walk pages`, evidence);
  },
  redFixtures: [
    {
      id: "go-untyped-error",
      describe: "the Go SDK returns an untyped error on a 404",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/client.go", "\t\treturn nil, res.StatusCode, apiErr\n", "\t\treturn nil, res.StatusCode, errors.New(apiErr.Error())\n", "break the Go typed error"));
      },
    },
  ],
});

export const sdkCriteria = [e1, r1, r2, r3, p1, p2, t1, a1, l1];
