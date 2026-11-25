/**
 * Admission: the only place a request to a live target is allowed or refused.
 *
 * `admit` is pure. It reads the policy, the contract, the request line, the ledger's ownership
 * answer and the budget counters, and nothing else: no clock, no network, no environment. The
 * proxy calls it for every request before anything leaves; PolicyFetch is the second gate behind
 * it, so a write needs both.
 *
 * Deny by default: a request the contract does not describe is refused, a method other than GET
 * or HEAD is refused unless the policy opens it, and a field of the policy that cannot be read as
 * a limit refuses instead of counting as "no limit".
 */
import type { Exchange } from "../wirekit/exchange.js";
import type { Respond } from "../wirekit/script.js";
import { REFUSED_HEADER, REFUSED_STATUS } from "../contract/marks.js";
import type { Contract } from "../contract/types.js";
import type { Admission, AdmitRequest, BudgetState, Ledger, Refusal, SafetyPolicy } from "./types.js";

/** read-only, 500 requests, 2 per second, 10 minutes, deletes never, tagged, shapes and hashes only. The run sets `runTag`. */
export const READ_ONLY_POLICY: SafetyPolicy = Object.freeze({
  mode: "read-only",
  hostAllow: Object.freeze([]),
  allowOps: Object.freeze([]),
  denyOps: Object.freeze([]),
  deletes: "never",
  budget: Object.freeze({ maxRequests: 500, maxRps: 2, maxWallMs: 10 * 60 * 1000 }),
  runTag: "",
  tagRequests: true,
  keepValues: false,
});

/** A credential placeholder (DESIGN 4.7): this prefix and 32 hex digits, random per run. The subject holds it; only the proxy holds the secret. */
export const PLACEHOLDER_PREFIX = "lsph_";
/** RegExp source of a placeholder. */
export const PLACEHOLDER_SOURCE = "lsph_[0-9a-f]{32}";

/** The status and the header of every answer the proxy gives in place of the target. Never judged as a subject or API fault. */
export { REFUSED_HEADER, REFUSED_STATUS };

/**
 * Reasons the proxy or a target writes into REFUSED_HEADER besides a `Refusal`:
 * network (PolicyFetch refused or the socket failed), credential (the store would not release
 * the secret for this origin), streaming-live (SSE on a live target is not forwarded), replay-miss,
 * no-open-call (a request to a live target outside any call window), fault (a target asked for
 * a wire fault the responder cannot produce) and ledger (the ledger could not be written, so no
 * further write is sent).
 */
export type NotSent = "network" | "credential" | "streaming-live" | "replay-miss" | "no-open-call" | "fault" | "ledger";

/** The 599 answer. `detail` must already be free of secrets. */
export function refusedRespond(reason: Refusal | NotSent, detail: string, extra: Record<string, string> = {}): Respond {
  return { status: REFUSED_STATUS, headers: { [REFUSED_HEADER]: reason, ...extra }, body: { json: { refused: reason, detail, ...extra } } };
}

/** The reason of a 599 the proxy wrote, or undefined for an answer that came from the target. */
export function refusedReason(exchange: Pick<Exchange, "response">): string | undefined {
  if (exchange.response?.status !== REFUSED_STATUS) return undefined;
  return exchange.response.headers.find(([name]) => name.toLowerCase() === REFUSED_HEADER)?.[1];
}

const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

function refuse(reason: Refusal, detail: string): Admission {
  return { allow: false, reason, detail };
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** "." or ".." as a path segment, also percent-encoded: a URL parser would walk out of the path the contract routed. */
function hasDotSegment(path: string): boolean {
  return path.split("/").some((segment) => {
    const plain = segment.replace(/%2e/gi, ".");
    return plain === "." || plain === "..";
  });
}

/** A host of the write list names the request host with or without its port, without case. */
export function hostListed(list: readonly string[], host: string): boolean {
  const full = host.trim().toLowerCase();
  if (!full) return false;
  const bare = full.startsWith("[") ? full.slice(0, full.indexOf("]") + 1) : full.replace(/:\d+$/, "");
  const names = new Set([full, bare, bare.replace(/^\[|\]$/g, "")]);
  return list.some((entry) => names.has(entry.trim().toLowerCase()));
}

/**
 * Pure. DESIGN 4.3, in its order:
 * budget, route, deny list, read, side-effect GET, read-only, write host, own resource.
 * The rate (`budget.maxRps`) is not a refusal here: the caller waits `sendDelayMs` first.
 */
export function admit(policy: SafetyPolicy, contract: Contract, request: AdmitRequest, ledger: Pick<Ledger, "owns">, spent: BudgetState, nowMs: number): Admission {
  const { maxRequests, maxRps, maxWallMs } = policy.budget;
  if (!positive(maxRequests) || !positive(maxRps) || !positive(maxWallMs)) return refuse("budget", "the budget has a limit that is not a positive number, so nothing is sent");
  if (spent.sent >= maxRequests) return refuse("budget", `the run has sent its ${maxRequests} requests`);
  if (nowMs - spent.startedMs > maxWallMs) return refuse("budget", `the run is past its ${maxWallMs} ms`);

  const method = request.method.toUpperCase();
  if (!request.path.startsWith("/") || request.path.includes("\\") || hasDotSegment(request.path)) {
    return refuse("unrouted", `${method} ${request.path} is not a plain absolute path`);
  }
  const match = contract.route(method, request.path);
  if (match.kind !== "match") return refuse("unrouted", `${method} ${request.path} is not an operation of the contract`);
  const key = match.value;
  if (policy.denyOps.includes(key)) return refuse("denied-operation", `${key} is on the deny list`);
  const operation = contract.operation(key);
  if (!operation) return refuse("unrouted", `${key} cannot be read from the contract`);

  if (READ_METHODS.has(method)) {
    // The route may answer HEAD with the GET operation; the operation itself must be a read too.
    const declared = operation.node.route.method.toUpperCase();
    if (!READ_METHODS.has(declared)) return refuse("unrouted", `${method} ${request.path} routed to ${key}, which is not a read`);
    if (operation.safety === "safe" || policy.allowOps.includes(key)) return { allow: true };
    return refuse("side-effect-get", `${key} is a ${method} with a side effect`);
  }
  if (policy.mode !== "sandbox-writes") return refuse("read-only", `${key} is a write and this run is read-only`);
  if (!hostListed(policy.hostAllow, request.host)) return refuse("host-not-allowed", `${request.host} is not a host this run may write to`);
  if (operation.safety === "destructive") {
    if (policy.deletes === "own-resources" && ledger.owns(method, match.path)) return { allow: true };
    return refuse("not-own-resource", `${method} ${request.path} does not address a resource this run created`);
  }
  return { allow: true };
}

/**
 * Pure. How long an admitted request waits so that sends stay `1000 / maxRps` ms apart.
 * The caller adds this to `nowMs`, stores it as `lastSentMs` and counts the request in the same
 * turn, before it sleeps, so two requests admitted together get two different slots.
 */
export function sendDelayMs(policy: SafetyPolicy, spent: BudgetState, nowMs: number): number {
  if (!positive(policy.budget.maxRps)) return Number.POSITIVE_INFINITY;
  if (spent.lastSentMs <= 0) return 0;
  return Math.max(0, spent.lastSentMs + 1000 / policy.budget.maxRps - nowMs);
}
