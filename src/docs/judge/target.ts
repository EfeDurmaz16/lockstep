// The one file under src/docs that imports PR 5 modules (src/judge, src/contract, src/targets, src/cases,
// src/subjects, src/engine). Design PR 9 sections 3.7 and 11.
//
// openDocsTarget (stage E2) puts PR 5's recording proxy in front of a stand-in or a live API, so every
// request a docs block makes is recorded as an Exchange and judged by PR 5's judge. A live target is
// read-only three times over: send() refuses any method but GET and HEAD before anything is built, the proxy
// admits only reads of operations the contract declares (READ_ONLY_POLICY), and PolicyFetch runs in
// read-only mode on both hops. openDocsContract and judgeWireRequest (stage T0) judge a request a block
// describes without sending it; the spec judge (E1) uses them.
import { randomBytes } from "node:crypto";
import type { BuiltMap, CaseInput } from "../../cases/types.js";
import { contractOf, openContract } from "../../contract/doc.js";
import { placementsOf } from "../../contract/security.js";
import type { Contract, ContractOperation, WirePlacement } from "../../contract/types.js";
import type { Finding, Tool } from "../../findings/types.js";
import type { ApiGraph } from "../../graph/types.js";
import { judge, type JudgeContext } from "../../judge/index.js";
import type { OperationKey } from "../../match/key.js";
import type { RuntimeContext } from "../../runtime/context.js";
import { isLoopbackHost } from "../../runtime/credentials.js";
import type { FetchResult } from "../../runtime/net.js";
import type { JsonValue } from "../../source/json.js";
import type { SubjectSpec } from "../../subjects/types.js";
import { READ_ONLY_POLICY, refusedReason } from "../../targets/policy.js";
import type { BudgetState, Ledger, LedgerEntry, PlaceholderMap, ProxySession, SafetyPolicy, Target } from "../../targets/types.js";
import type { Exchange, WireRequest } from "../../wirekit/exchange.js";
import { docValueToJson, type DocValue, type Hole, type WireCall } from "../types.js";

export interface DocsTarget {
  kind: "standin" | "live";
  /** Where a redirected request goes: the recording proxy, plus the contract's first base path. */
  baseUrl: string;
  /** Hosts whose requests are redirected to baseUrl. */
  apiHosts: readonly string[];
  /** True for live. */
  readOnly: boolean;
  /** True when a credential is configured, so a request can carry one. */
  credentialed: boolean;
  /**
   * Sends one lowered request through the recording proxy. Refuses a method the policy forbids and returns
   * "refused". `holes` (added to design 3.7) are the block's holes, so a hole written in the path is filled
   * through `fill` too. `credential` names a credential in ctx.creds to use instead of the target's.
   */
  send(call: WireCall, options: SendOptions): Promise<Exchange | { refused: string }>;
  /**
   * Added to design 3.7, for learnNotFound: one GET of a path the contract need not declare, sent straight
   * through PolicyFetch in read-only mode (the proxy admits only declared operations). Live only.
   */
  probe(path: string, options: { credential: boolean }): Promise<Exchange | { refused: string }>;
  /** Marks a point in the recording; since() returns the exchanges recorded after it. Used around a run of snippet code. */
  mark(): number;
  since(mark: number): Exchange[];
  /**
   * Added to design 3.7: runs `work` (a snippet's child process) with a proxy window open, so every request it
   * sends to baseUrl is recorded; read them with mark() before and since() after. One window at a time.
   */
  capture<T>(work: () => Promise<T>): Promise<T>;
  /** Contract findings for one exchange, from PR 5's judge. Request-side only when the exchange has no response. */
  judge(exchange: Exchange): Finding[];
  close(): Promise<void>;
}

export interface SendOptions {
  fill: (hole: number) => JsonValue | undefined;
  holes?: readonly Hole[];
  credential?: string;
  dropCredentials?: boolean;
}

export interface OpenDocsTargetOptions {
  graphs: readonly ApiGraph[];
  apiHosts: readonly string[];
  mode: "standin" | { live: string };
  /** The name of a credential in ctx.creds (for example LOCKSTEP_TOKEN). Never the value. */
  credential?: string;
  /**
   * Added to design 3.7: the spec as a path or URL, or its contract already opened. An ApiGraph does not keep the
   * document the contract reads, so one of the two is needed for the proxy and the judge. Without either, a live
   * target sends straight through PolicyFetch (the design 11 fallback), judge() returns nothing and capture() is refused.
   */
  spec?: string;
  contract?: Contract;
  /** Requests per second to a live target. Default: READ_ONLY_POLICY's, or LOOPBACK_RPS for a loopback base URL (PR 5's rule). */
  rps?: number;
  /** Seed of the stand-in. Default 1. */
  seed?: number;
}

/** The subject id the docs requests are recorded under. */
const DOCS_TARGET_SUBJECT = "docs";
const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
/** Header names that carry a credential however they are spelled in an example; never forwarded from a page. */
const CREDENTIAL_HEADER = /^(authorization|proxy-authorization|cookie)$|key|token|secret|signature|password|session|auth|credential/i;
/** Query keys that look like a credential (MEASURED v1 docs-check execute.ts:52); dropped unless the operation declares them. */
const CREDENTIAL_NAME = /key|token|secret|signature|password|passwd|session|auth|credential/i;
/** Headers any request may carry. Anything else must be a header parameter the operation declares. */
const PLAIN_HEADERS: ReadonlySet<string> = new Set(["accept", "content-type", "accept-language"]);
/** A path segment that still names a parameter after the holes were filled: {id}, :id, <id>. */
const TEMPLATE_SEGMENT = /^(\{[^}]*\}|:[A-Za-z_]\w*|<[^>]+>)$/;

/** The 599 reason when the proxy answered in the API's place and nothing was sent; undefined for a real answer. */
export function notSentReason(exchange: Pick<Exchange, "response">): string | undefined {
  return refusedReason(exchange);
}

/** A JSON value as one query, header or form value. */
function scalarText(value: JsonValue): string {
  return typeof value === "string" ? value : value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * The request a WireCall describes, with every hole filled, before any header policy: the path (holes and
 * template segments filled), the raw query, every header the block writes, and the body. `missing` names the
 * first value no fill gave: a partly filled request is never built. Shared by the spec judge and send().
 */
export function wireRequestOf(call: WireCall, options: { fill: (hole: number) => JsonValue | undefined; holes?: readonly Hole[] }): { request: WireRequest } | { missing: string } {
  const fill = options.fill;
  if (call.bodyUnread) return { missing: `the request body is not in the docs (${call.bodyUnread})` };
  let path = call.path.split("?")[0]!.split("#")[0]!;
  if (!path.startsWith("/")) path = `/${path}`;
  (options.holes ?? []).forEach((hole, index) => {
    if (!hole.raw || !path.includes(hole.raw)) return;
    const value = fill(index);
    path = path.split(hole.raw).join(value === undefined ? `\u0000${index}` : encodeURIComponent(scalarText(value)));
  });
  const unfilled = /\u0000(\d+)/.exec(path);
  if (unfilled) return { missing: `the path hole ${options.holes![Number(unfilled[1])]!.raw} has no value` };
  const template = path.split("/").find((segment) => TEMPLATE_SEGMENT.test(segment));
  if (template) return { missing: `the path parameter ${template} has no value` };

  const text = (value: DocValue, where: string): string | { missing: string } => {
    const json = docValueToJson(value, fill);
    return json === undefined ? { missing: `${where} has a hole with no value` } : scalarText(json);
  };
  const query: string[] = [];
  for (const [name, value] of call.query) {
    const got = text(value, `the query value ${name}`);
    if (typeof got !== "string") return got;
    query.push(`${encodeURIComponent(name)}=${encodeURIComponent(got)}`);
  }
  const headers: Array<[string, string]> = [];
  for (const [name, value] of call.headers) {
    const got = text(value, `the header ${name}`);
    if (typeof got !== "string") return got;
    headers.push([name.toLowerCase(), got]);
  }
  let body: { encoding: BodyEncoding; json: JsonValue } | undefined;
  if (call.body) {
    const json = docValueToJson(call.body.value, fill);
    if (json === undefined) return { missing: "the body has a hole with no value" };
    body = { encoding: call.body.encoding, json };
  }
  return { request: assembleWireRequest({ method: call.method, path, query, headers, ...(body ? { body } : {}) }) };
}

type BodyEncoding = NonNullable<WireCall["body"]>["encoding"];

/**
 * The one place a docs request becomes a WireRequest: query pairs already encoded, header names lower case, the body
 * written in its encoding (json, form, or text) with a content type when none is set. Used by wireRequestOf and by
 * the spec judge, which fills holes from the schema instead of from --set.
 */
export function assembleWireRequest(parts: { method: string; path: string; query: readonly string[]; headers: Array<[string, string]>; body?: { encoding: BodyEncoding; json: JsonValue } }): WireRequest {
  const headers = parts.headers;
  let body = "";
  if (parts.body) {
    const { encoding, json } = parts.body;
    if (encoding === "json") body = JSON.stringify(json);
    else if (encoding === "form" && json && typeof json === "object" && !Array.isArray(json)) body = new URLSearchParams(Object.entries(json).map(([key, item]): [string, string] => [key, scalarText(item)])).toString();
    else body = scalarText(json);
    const type = encoding === "json" ? "application/json" : encoding === "form" ? "application/x-www-form-urlencoded" : undefined;
    if (type && !headers.some(([name]) => name === "content-type")) headers.push(["content-type", type]);
  }
  const bytes = Buffer.from(body, "utf8");
  return { method: parts.method.toUpperCase(), path: parts.path, query: parts.query.join("&"), headers, bodyBase64: bytes.length ? bytes.toString("base64") : "", bodyBytes: bytes.length, httpVersion: "1.1" };
}

/** A ledger kept in memory: a docs run writes only to the stand-in, and a live docs run never writes. */
function memoryLedger(): Ledger {
  const entries: LedgerEntry[] = [];
  return {
    record: (entry) => void entries.push(entry),
    owns: () => false,
    pending: () => entries.filter((entry) => !entry.removed),
    markRemoved: (entry, status, seq) => void (entry.removed = { status, seq }),
  };
}

/** Where the contract puts a credential for one operation: the first alternative that names a scheme. */
function placementsFor(operation: ContractOperation | undefined, contract: Contract): readonly WirePlacement[] {
  const alternatives = operation ? operation.security : [];
  const first = alternatives.find((alternative) => alternative.schemes.length > 0);
  if (first) return placementsOf(first);
  // An operation the contract does not know: the API's default scheme, when there is one.
  const scheme = [...contract.graph.auth.schemes][0];
  return scheme ? placementsOf({ schemes: [{ id: scheme[0], decl: scheme[1], scopes: [] }] }) : [];
}

/** Puts the placeholder where the placement says. The proxy swaps it for the secret on the way out. */
function placeCredential(request: WireRequest, placement: WirePlacement, token: string): WireRequest {
  if (placement.in === "query") return { ...request, query: [request.query, `${encodeURIComponent(placement.name)}=${encodeURIComponent(token)}`].filter(Boolean).join("&") };
  if (placement.in === "cookie") return { ...request, headers: [...request.headers, ["cookie", `${placement.name}=${token}`]] };
  const value = placement.scheme === "bearer" ? `Bearer ${token}` : placement.scheme === "basic" ? `Basic ${Buffer.from(`${token}:`, "utf8").toString("base64")}` : token;
  return { ...request, headers: [...request.headers, [placement.name.toLowerCase(), value]] };
}

function judgeContext(contract: Contract, options: { tool?: Tool; operation?: string; redact?: (text: string) => string; live?: boolean; callId?: string }): JudgeContext {
  return {
    contract,
    tool: options.tool ?? "docs-check",
    subject: DOCS_SUBJECT,
    call: { callId: options.callId ?? "docs:static", operationKey: options.operation ?? "", input: emptyInput(), mode: "call" },
    built: NOTHING_BUILT,
    target: options.live ? { kind: "live", deterministic: false, responseBlame: "api" } : { kind: "stand-in", deterministic: true, responseBlame: "standin" },
    redact: options.redact ?? ((text) => text),
  };
}

/** An Exchange built from what PolicyFetch returned, for the direct sends (probes, and a live target with no contract). */
function exchangeOf(request: WireRequest, result: FetchResult, startedMs: number, durationMs: number): Exchange {
  const body = Buffer.from(result.body.buffer, result.body.byteOffset, result.body.byteLength);
  return {
    seq: 0,
    attempt: 0,
    stepIndex: -1,
    request,
    response: { status: result.status, headers: Object.entries(result.headers), bodyBase64: body.length ? body.toString("base64") : "", bodyBytes: body.length },
    clientAborted: false,
    startedMs,
    durationMs,
  };
}

export async function openDocsTarget(ctx: RuntimeContext, options: OpenDocsTargetOptions): Promise<DocsTarget> {
  // The target modules load when a target opens: the spec judge imports this file for its contract helpers, and a
  // static docs-check never sends anything (fix-review, the speed rule).
  const [{ forwardHeaders, liveTarget }, { makePlaceholders, startProxy }, { standInTarget }] = await Promise.all([
    import("../../targets/live.js"),
    import("../../targets/proxy.js"),
    import("../../targets/standin.js"),
  ]);
  const live = typeof options.mode === "object" ? options.mode.live : undefined;
  const contract = options.contract ?? (options.spec !== undefined ? openContract(options.spec) : undefined);
  if (!live && !contract) throw new Error("a stand-in docs target needs the spec (options.spec or options.contract)");
  let liveBase: URL | undefined;
  if (live !== undefined) {
    liveBase = new URL(live);
    if (liveBase.protocol !== "http:" && liveBase.protocol !== "https:") throw new Error(`--base-url ${live}: ${liveBase.protocol} is not http or https`);
    if (liveBase.username || liveBase.password || liveBase.search || liveBase.hash) throw new Error(`--base-url ${live}: a base URL carries no user name, password, query or fragment`);
  }
  const credentialName = options.credential !== undefined && ctx.creds.get(options.credential) ? options.credential : undefined;
  const token = `lsph_${randomBytes(16).toString("hex")}`;

  let session: ProxySession | undefined;
  let target: Target | undefined;
  if (contract) {
    let placeholder: PlaceholderMap = new Map();
    let policy: SafetyPolicy | undefined;
    if (liveBase) {
      // engine/plan.js is imported here, not at the top: it pulls the kit generator in, which a static docs-check
      // never needs (about 250 modules on the v1 fixture).
      const rps = options.rps ?? (isLoopbackHost(liveBase.hostname) ? (await import("../../engine/plan.js")).LOOPBACK_RPS : READ_ONLY_POLICY.budget.maxRps);
      policy = { ...READ_ONLY_POLICY, runTag: `lockstep-docs-${token.slice(5, 13)}`, budget: { ...READ_ONLY_POLICY.budget, maxRps: rps } };
      const refs = credentialName ? [...contract.graph.auth.schemes.keys()].map((scheme) => ({ scheme, env: credentialName })) : [];
      target = liveTarget({ kind: "live", baseUrl: live!, policy, credentials: refs }, ctx);
      if (credentialName) {
        // As engine/run.ts placeholdersOf: one secret, so one placeholder for every scheme's placements.
        const made = makePlaceholders(refs, contract);
        placeholder = new Map([[token, { credential: credentialName, placements: [...made.values()].flatMap((entry) => entry.placements) }]]);
      }
    } else {
      target = standInTarget(contract, { seed: options.seed ?? 1, pageSize: 2 });
    }
    const budget: BudgetState = { sent: 0, startedMs: ctx.now().getTime(), lastSentMs: 0 };
    session = await startProxy({ target, contract, subject: DOCS_TARGET_SUBJECT, ...(policy ? { policy } : {}), ledger: memoryLedger(), budget, runtime: ctx, placeholder });
  }

  const recorded: Exchange[] = [];
  const keep = (exchange: Exchange): Exchange => {
    const kept = { ...exchange, seq: recorded.length };
    recorded.push(kept);
    return kept;
  };
  let queue: Promise<unknown> = Promise.resolve();
  let windows = 0;
  let closed = false;
  /** One proxy window at a time: begin() throws while another is open. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  const windowed = <T>(work: () => Promise<T>): Promise<{ value: T; exchanges: Exchange[] }> =>
    serial(async () => {
      if (!session) throw new Error("no recording proxy: the target has no contract");
      const open = session;
      open.begin(`docs:${windows++}`);
      const settle = async (): Promise<Exchange[]> => (await open.end()).map((record) => keep(record.exchange));
      let value: T;
      try {
        value = await work();
      } catch (error) {
        await settle();
        throw error;
      }
      return { value, exchanges: await settle() };
    });

  const proxyUrl = session ? new URL(session.baseUrl) : undefined;
  const sessionBase = contract ? (contract.basePaths[0] ?? "").replace(/\/+$/, "") : "";
  const credentialHeaderOf = (): { header?: string } | undefined => {
    if (!contract) return {};
    const placement = placementsFor(undefined, contract)[0];
    if (!placement) return {};
    if (placement.in !== "header") return undefined;
    return placement.scheme === "bearer" ? {} : { header: placement.name };
  };

  /** The headers and query an example may send: plain headers and declared parameters, never the example's own credentials. */
  const sanitize = (request: WireRequest, operation: ContractOperation | undefined): WireRequest => {
    const declaredHeaders = new Set((operation?.params ?? []).filter((param) => param.decl.in === "header").map((param) => param.decl.wire.toLowerCase()));
    const declaredQuery = new Set((operation?.params ?? []).filter((param) => param.decl.in === "query").map((param) => param.decl.wire));
    const authNames = new Set(contract ? placementsFor(operation, contract).map((placement) => placement.name.toLowerCase()) : []);
    const headers = request.headers.filter(([name]) => !authNames.has(name) && (PLAIN_HEADERS.has(name) || (declaredHeaders.has(name) && !CREDENTIAL_HEADER.test(name))));
    const query = request.query
      .split("&")
      .filter(Boolean)
      .filter((pair) => {
        const name = decodeURIComponent(pair.split("=", 1)[0] ?? "");
        return !authNames.has(name.toLowerCase()) && (declaredQuery.has(name) || !CREDENTIAL_NAME.test(name));
      })
      .join("&");
    return { ...request, headers, query };
  };

  /** A direct read through PolicyFetch: GET or HEAD only, to the live host only, no redirect followed. */
  const direct = async (request: WireRequest, withCredential: boolean): Promise<Exchange | { refused: string }> => {
    if (!liveBase) return { refused: "a direct request goes to a live target only" };
    if (!READ_METHODS.has(request.method)) return { refused: `${request.method} is not sent to a live API (read-only: GET and HEAD)` };
    const prefix = liveBase.pathname.replace(/\/+$/, "");
    const path = prefix && (request.path === prefix || request.path.startsWith(`${prefix}/`)) ? request.path : `${prefix}${request.path}`;
    const url = `${liveBase.origin}${path}${request.query ? `?${request.query}` : ""}`;
    const credential = withCredential && credentialName ? credentialHeaderOf() : undefined;
    const started = Date.now();
    try {
      const result = await ctx.http(url, {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        ...(credential ? { credential: credentialName!, ...(credential.header ? { credentialHeader: credential.header } : {}) } : {}),
        policy: { mode: "read-only", redirects: "none", allowHosts: [liveBase.host], timeoutMs: 30_000 },
      });
      // The recorded request names the credential's place, never its value.
      const shown: WireRequest = credential ? { ...request, headers: [...request.headers, [credential.header?.toLowerCase() ?? "authorization", credential.header ? "[credential]" : "Bearer [credential]"]] } : request;
      return keep(exchangeOf(shown, result, started, Date.now() - started));
    } catch (error) {
      return { refused: ctx.creds.redact(error instanceof Error ? error.message : String(error)) };
    }
  };

  return {
    kind: liveBase ? "live" : "standin",
    baseUrl: session ? session.baseUrl : liveBase!.href.replace(/\/+$/, ""),
    apiHosts: [...options.apiHosts],
    readOnly: Boolean(liveBase),
    credentialed: Boolean(credentialName) || !liveBase,
    async send(call, sendOptions) {
      if (closed) return { refused: "the docs target is closed" };
      const method = call.method.toUpperCase();
      // First, before any value is built: a live target is sent reads only.
      if (liveBase && !READ_METHODS.has(method)) return { refused: `${method} is not sent to a live API (read-only: GET and HEAD)` };
      const built = wireRequestOf(call, { fill: sendOptions.fill, ...(sendOptions.holes ? { holes: sendOptions.holes } : {}) });
      if ("missing" in built) return { refused: `not sent: ${built.missing}` };
      const match = contract?.route(method, built.request.path);
      const operation = contract && match?.kind === "match" ? contract.operation(match.value) : undefined;
      let request = sanitize(built.request, operation);
      const name = sendOptions.credential ?? credentialName;
      const withCredential = sendOptions.dropCredentials !== true && (name !== undefined || !liveBase);
      if (!session) return direct(request, withCredential);
      if (withCredential && contract) {
        // A stand-in accepts any value in the right place; a live API gets the secret, swapped in by the proxy.
        for (const placement of placementsFor(operation, contract)) request = placeCredential(request, placement, token);
      }
      const path = sessionBase && !(request.path === sessionBase || request.path.startsWith(`${sessionBase}/`)) ? `${sessionBase}${request.path}` : request.path;
      const url = `${proxyUrl!.origin}${path}${request.query ? `?${request.query}` : ""}`;
      const headers: Record<string, string> = forwardHeaders(request.headers);
      const body = request.bodyBytes > 0 ? new Uint8Array(Buffer.from(request.bodyBase64, "base64")) : undefined;
      const { exchanges } = await windowed(async () => {
        try {
          await ctx.http(url, {
            method,
            headers,
            ...(body ? { body } : {}),
            // The proxy is on loopback; a write reaches it only for a stand-in, never for a live target.
            policy: { mode: liveBase ? "read-only" : "read-write", writeHosts: liveBase ? [] : [proxyUrl!.host], redirects: "none", allowHosts: [proxyUrl!.host], timeoutMs: 60_000 },
          });
        } catch {
          // The exchange, or its absence, is the answer.
        }
      });
      const exchange = exchanges[exchanges.length - 1];
      return exchange ?? { refused: "the request did not reach the recording proxy" };
    },
    probe(path, probeOptions) {
      if (closed) return Promise.resolve({ refused: "the docs target is closed" });
      const request: WireRequest = { method: "GET", path, query: "", headers: [["accept", "application/json"]], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" };
      return serial(() => direct(request, probeOptions.credential));
    },
    mark: () => recorded.length,
    since: (mark) => recorded.slice(mark),
    async capture(work) {
      if (!session) throw new Error("capture needs the spec: the target has no recording proxy");
      return (await windowed(work)).value;
    },
    judge(exchange) {
      if (!contract) return [];
      const match = contract.route(exchange.request.method, exchange.request.path);
      return judge(exchange, contract, judgeContext(contract, { operation: match.kind === "match" ? match.value : "", live: Boolean(liveBase), callId: `docs:${exchange.seq}`, redact: (text) => ctx.creds.redact(text) }));
    },
    async close() {
      if (closed) return;
      closed = true;
      await queue;
      await session?.close();
      await target?.close();
    },
  };
}

/**
 * The PR 5 contract of one spec file, for judgeWireRequest. A path or a URL as openContract reads it; throws
 * ContractRefused for GraphQL and for a document PR 3 refuses. An ApiGraph alone cannot become a contract:
 * the contract answers schema questions from the raw document, which the graph does not keep.
 */
export function openDocsContract(spec: string): Contract {
  return openContract(spec);
}

/** openDocsContract over a document the run already parsed: the same contract, without reading the spec again. */
export function docsContractOf(opened: { doc: Parameters<typeof contractOf>[0]; graph: Parameters<typeof contractOf>[1]; index: Parameters<typeof contractOf>[2] }): Contract {
  return contractOf(opened.doc, opened.graph, opened.index);
}

/** The docs subject as PR 5's judge sees it: blamed as docs, every field sent as given. Mirrors subjects/docs.ts. */
const DOCS_SUBJECT: SubjectSpec = Object.freeze({
  id: "docs",
  target: "docs",
  source: "committed",
  root: "",
  findingSubject: "docs",
  blame: "docs",
  capabilities: { pager: "unknown", responseMap: "identity", bodyComplete: true, modes: ["call"] },
  idempotency: "never",
}) as SubjectSpec;

const NOTHING_BUILT: BuiltMap = Object.freeze({ invented: [], fromExample: [], fromPool: [] });

function emptyInput(): CaseInput {
  return { path: {}, query: {}, headers: {}, cookies: {} };
}

export interface JudgeWireOptions {
  /** The operation the block is bound to; absent: the route decides, as for a v1 fence. */
  operation?: OperationKey;
  /** Removes secrets from excerpts. Default: the text unchanged (a docs request holds placeholders, not secrets). */
  redact?: (text: string) => string;
  /** Default "docs-check". */
  tool?: Tool;
}

/**
 * Request-side findings for one request a docs block describes, from PR 5's judge on an exchange with no
 * response: route, method, security, headers, query and body against the contract, nothing about a
 * response. `request.path` holds no query (the query goes in `request.query`, raw, without "?"), as on the
 * wire. Nothing is sent. The findings carry PR 5 codes and kinds; pr5-kinds.ts maps them to the docs kinds.
 * Their blame and subject are PR 5's for a docs subject; the docs judges decide blame again (design decision 5).
 */
export function judgeWireRequest(contract: Contract, request: WireRequest, options: JudgeWireOptions = {}): Finding[] {
  const exchange: Exchange = { seq: 0, attempt: 0, stepIndex: -1, request, clientAborted: false, startedMs: 0, durationMs: 0 };
  const ctx = judgeContext(contract, { ...(options.tool ? { tool: options.tool } : {}), ...(options.operation ? { operation: options.operation } : {}), ...(options.redact ? { redact: options.redact } : {}) });
  return judge(exchange, contract, ctx);
}
