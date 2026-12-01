/**
 * The recording proxy: one session per subject, each on its own kernel RecordingServer, all
 * sharing one Target, one Ledger and one BudgetState.
 *
 * Per request (DESIGN 4.3): a script step of the open call wins (the kernel answers it and the
 * responder below never runs). Otherwise, for a live target: `admit`; a refusal is answered 599
 * with x-lockstep-refused and never leaves; an admitted request gets its credential placeholder
 * swapped for the real value (DESIGN 4.7), its tags, a send slot, and goes out through the
 * target, which sends it through PolicyFetch. For the stand-in and a replay the target answers.
 *
 * What is recorded is what the subject sent: the placeholder, never the secret. The secret is
 * read from `runtime.creds` for one request, put only where the contract says a credential goes,
 * and taken back out of anything the API echoes before the answer is recorded.
 *
 * The kernel responder gets the request and nothing else, so the session keeps its own arrival
 * count and its own attempt count per call.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Exchange, WireRequest } from "../wirekit/exchange.js";
import type { Respond, Script } from "../wirekit/script.js";
import { RESPONDER_STEP, startRecordingServer } from "../wirekit/server.js";
import { formDecode } from "../contract/params.js";
import { placementsOf } from "../contract/security.js";
import type { Contract, WirePlacement } from "../contract/types.js";
import { addresses } from "./ledger.js";
import { upstreamUrl } from "./live.js";
import { PLACEHOLDER_PREFIX, PLACEHOLDER_SOURCE, REFUSED_HEADER, admit, refusedReason, refusedRespond, sendDelayMs } from "./policy.js";
import type { Admission, CallTag, CredentialRef, EvidenceRecord, PlaceholderMap, ProxyDeps, ProxyRefusal, ProxySession, Refusal, ResponderInfo, SafetyPolicy, SubjectId } from "./types.js";

export { PLACEHOLDER_PREFIX, PLACEHOLDER_SOURCE };

/** A request that would wait longer than this for its send slot is refused "rate" instead: the subject's own timeout would fire first. */
export const MAX_RATE_WAIT_MS = 10_000;
/** How long `end` waits for requests of the call that are still running (a live answer may take 30 s after a 10 s slot wait). */
const END_WAIT_MS = 45_000;

const REFUSALS: ReadonlySet<string> = new Set<Refusal>(["read-only", "host-not-allowed", "denied-operation", "side-effect-get", "budget", "rate", "not-own-resource", "unrouted"]);
const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
const NO_SCRIPT: Script = { steps: [] };

/**
 * One fresh placeholder per credential the target needs (DESIGN 4.7): "lsph_" and 32 random hex
 * digits. The placements are where the contract's scheme of that name puts a credential; a scheme
 * the contract does not declare, or one with no place on the wire, gets none and is never swapped.
 */
export function makePlaceholders(credentials: readonly CredentialRef[], contract: Contract): Map<string, { credential: string; placements: readonly WirePlacement[] }> {
  const out = new Map<string, { credential: string; placements: readonly WirePlacement[] }>();
  for (const ref of credentials) {
    const found = [...contract.graph.auth.schemes].find(([id]) => id === ref.scheme);
    const placements = found ? placementsOf({ schemes: [{ id: found[0], decl: found[1], scopes: [] }] }) : [];
    out.set(`${PLACEHOLDER_PREFIX}${randomBytes(16).toString("hex")}`, { credential: ref.env, placements });
  }
  return out;
}

function basicDecoded(value: string): { prefix: string; text: string } | undefined {
  const match = /^(\s*basic\s+)([A-Za-z0-9+/_-]+={0,2})\s*$/i.exec(value);
  if (!match) return undefined;
  return { prefix: match[1]!, text: Buffer.from(match[2]!, "base64").toString("utf8") };
}

const swapIn = (text: string, placeholder: string, secret: string): string => text.split(placeholder).join(secret);

export interface SwapResult {
  /** The request as it goes upstream. */
  request: WireRequest;
  /** "header:authorization", "query:api_key", "cookie:sid": where a placeholder was replaced. */
  swapped: string[];
  /** Where a placeholder sits that the contract does not name. Left as it is. */
  unplaced: string[];
  /** Each secret that was put into the request, with its placeholder, so an echo can be undone. */
  secrets: Array<[secret: string, placeholder: string]>;
}

/**
 * Replaces each placeholder with its credential, only at the placements the contract names:
 * a bearer header after "Bearer ", a basic header inside the decoded pair, a named header, a
 * named query key, a named cookie. Anywhere else (the body, the path, another header or key) the
 * placeholder stays and the place is listed in `unplaced`.
 * `secretOf` is called only when a placement holds the placeholder; what it throws is the caller's.
 */
export function swapPlaceholders(request: WireRequest, placeholders: PlaceholderMap, secretOf: (credential: string) => string): SwapResult {
  const headers: Array<[string, string]> = request.headers.map(([name, value]) => [name, value]);
  let query = request.query;
  const swapped = new Set<string>();
  const secrets: Array<[string, string]> = [];

  for (const [placeholder, { credential, placements }] of placeholders) {
    let secret: string | undefined;
    const real = (): string => {
      if (secret === undefined) {
        secret = secretOf(credential);
        secrets.push([secret, placeholder]);
      }
      return secret;
    };
    for (const placement of placements) {
      const wanted = placement.name.toLowerCase();
      if (placement.in === "header") {
        for (const row of headers) {
          if (row[0].toLowerCase() !== wanted) continue;
          if (placement.scheme === "bearer") {
            const match = /^(\s*bearer\s+)(.*)$/i.exec(row[1]);
            if (!match || !match[2]!.includes(placeholder)) continue;
            row[1] = `${match[1]}${swapIn(match[2]!, placeholder, real())}`;
          } else if (placement.scheme === "basic") {
            const basic = basicDecoded(row[1]);
            if (!basic || !basic.text.includes(placeholder)) continue;
            row[1] = `${basic.prefix}${Buffer.from(swapIn(basic.text, placeholder, real()), "utf8").toString("base64")}`;
          } else {
            if (!row[1].includes(placeholder)) continue;
            row[1] = swapIn(row[1], placeholder, real());
          }
          swapped.add(`header:${wanted}`);
        }
      } else if (placement.in === "query") {
        query = query
          .split("&")
          .map((pair) => {
            const cut = pair.indexOf("=");
            if (cut < 0 || formDecode(pair.slice(0, cut)) !== placement.name) return pair;
            const value = formDecode(pair.slice(cut + 1));
            if (!value.includes(placeholder)) return pair;
            swapped.add(`query:${placement.name}`);
            return `${pair.slice(0, cut)}=${encodeURIComponent(swapIn(value, placeholder, real()))}`;
          })
          .join("&");
      } else {
        for (const row of headers) {
          if (row[0].toLowerCase() !== "cookie") continue;
          row[1] = row[1]
            .split(/;\s*/)
            .map((pair) => {
              const cut = pair.indexOf("=");
              if (cut < 0 || pair.slice(0, cut).trim() !== placement.name || !pair.slice(cut + 1).includes(placeholder)) return pair;
              swapped.add(`cookie:${placement.name}`);
              return `${pair.slice(0, cut)}=${swapIn(pair.slice(cut + 1), placeholder, real())}`;
            })
            .join("; ");
        }
      }
    }
  }

  // Whatever still holds a placeholder is a place the contract does not name.
  const unplaced = new Set<string>();
  const body = request.bodyBase64 ? Buffer.from(request.bodyBase64, "base64").toString("utf8") : "";
  for (const placeholder of placeholders.keys()) {
    if (request.path.includes(placeholder) || formDecode(request.path).includes(placeholder)) unplaced.add("path");
    for (const pair of query.split("&")) {
      if (!pair) continue;
      const cut = pair.indexOf("=");
      const name = formDecode(cut < 0 ? pair : pair.slice(0, cut));
      if (formDecode(pair).includes(placeholder)) unplaced.add(`query:${name}`);
    }
    for (const [rawName, value] of headers) {
      const name = rawName.toLowerCase();
      if (name === "cookie") {
        for (const pair of value.split(/;\s*/)) if (pair.includes(placeholder)) unplaced.add(`cookie:${(pair.split("=", 1)[0] ?? "").trim()}`);
      } else if (value.includes(placeholder) || basicDecoded(value)?.text.includes(placeholder)) {
        unplaced.add(`header:${name}`);
      }
    }
    if (body.includes(placeholder)) unplaced.add("body");
  }

  return { request: { ...request, headers, query }, swapped: [...swapped].sort(), unplaced: [...unplaced].sort(), secrets };
}

/** Letters, digits and a few marks; anything else becomes "_" so the value is a safe header token. */
function tagText(text: string): string {
  return text.replace(/[^A-Za-z0-9._:@/+-]/g, "_").slice(0, 96);
}

/** Adds x-lockstep-run and the user-agent suffix that names the run and the subject (decision D7). Returns the names it wrote. */
function tagRequest(headers: Array<[string, string]>, policy: SafetyPolicy, subject: SubjectId, version: string): string[] {
  const names: string[] = [];
  const run = tagText(policy.runTag);
  for (let index = headers.length - 1; index >= 0; index -= 1) if (headers[index]![0].toLowerCase() === "x-lockstep-run") headers.splice(index, 1);
  if (run) {
    headers.push(["x-lockstep-run", run]);
    names.push("header:x-lockstep-run");
  }
  const suffix = `lockstep-check/${tagText(version)} (${run ? `run ${run}; ` : ""}subject ${tagText(subject)})`;
  const agents = headers.filter(([name]) => name.toLowerCase() === "user-agent");
  const own = agents.map(([, value]) => value).join(" ").trim();
  for (let index = headers.length - 1; index >= 0; index -= 1) if (headers[index]![0].toLowerCase() === "user-agent") headers.splice(index, 1);
  headers.push(["user-agent", own ? `${own} ${suffix}` : suffix]);
  names.push("header:user-agent");
  return names;
}

/** Takes every secret this request carried back out of the answer, so an API that echoes its input does not put the secret on record. */
function withoutSecrets(answer: Respond, secrets: ReadonlyArray<[string, string]>, redact: (text: string) => string, contains: (text: string) => boolean): Respond {
  const usable = secrets.filter(([secret]) => secret.length >= 4);
  const clean = (text: string): string => {
    let out = text;
    for (const [secret, placeholder] of usable) out = swapIn(out, secret, placeholder);
    return contains(out) ? redact(out) : out;
  };
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(answer.headers ?? {})) headers[name] = Array.isArray(value) ? value.map(clean) : clean(value);
  let body = answer.body;
  if (body && "base64" in body) {
    const bytes = Buffer.from(body.base64, "base64");
    // latin1 keeps every byte, so a binary body with no secret in it comes back unchanged.
    let text = bytes.toString("latin1");
    let touched = false;
    for (const [secret, placeholder] of usable) {
      const wire = Buffer.from(secret, "utf8").toString("latin1");
      if (text.includes(wire)) {
        text = swapIn(text, wire, placeholder);
        touched = true;
      }
    }
    let out = touched ? Buffer.from(text, "latin1") : bytes;
    if (contains(out.toString("utf8"))) {
      out = Buffer.from(redact(out.toString("utf8")), "utf8");
      touched = true;
    }
    if (touched) body = { base64: out.toString("base64") };
  }
  return { ...answer, headers, ...(body ? { body } : {}) };
}

function jsonOf(answer: Respond): unknown {
  if (!answer.body || !("base64" in answer.body)) return undefined;
  try {
    return JSON.parse(Buffer.from(answer.body.base64, "base64").toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function idOf(value: unknown): string | undefined {
  const read = (item: unknown): string | undefined => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
    const id = (item as Record<string, unknown>).id;
    return typeof id === "string" && id ? id : typeof id === "number" && Number.isFinite(id) ? String(id) : undefined;
  };
  return read(value) ?? (typeof value === "object" && value !== null ? read((value as Record<string, unknown>).data) : undefined);
}

function headerOf(answer: Respond, name: string): string | undefined {
  for (const [key, value] of Object.entries(answer.headers ?? {})) if (key.toLowerCase() === name) return Array.isArray(value) ? value[0] : value;
  return undefined;
}

interface Call {
  callId: string;
  tag: CallTag;
  attempts: Map<string, number>;
}

interface Note {
  admitted: boolean;
  refusal?: Refusal;
  rewritten?: string[];
  unplaced?: string[];
}

const digestOf = (request: WireRequest): string => createHash("sha256").update(JSON.stringify(request)).digest("hex");

/**
 * Starts the session's own RecordingServer with the session's responder. Async because the kernel
 * takes its responder as a start option only.
 */
export async function startProxy(deps: ProxyDeps): Promise<ProxySession> {
  const { target, contract, subject, ledger, budget, runtime } = deps;
  const live = target.spec.kind === "live" ? target.spec : undefined;
  const policy: SafetyPolicy | undefined = live ? deps.policy ?? live.policy : deps.policy;
  const sessionBase = (contract.basePaths[0] ?? "").replace(/\/+$/, "");
  let liveHost = "";
  let liveBasePath = "";
  if (live) {
    try {
      const base = new URL(live.baseUrl);
      liveHost = base.host;
      liveBasePath = base.pathname.replace(/\/+$/, "");
    } catch {
      // The live target refuses every request of a base URL that is not a URL; `admit` sees an empty host.
    }
  }

  let open: Call | undefined;
  let arrivals = 0;
  let closed = false;
  /** Set when the ledger could not be written: nothing but reads is sent after that. */
  let halted: string | undefined;
  const looseAttempts = new Map<string, number>();
  const notes = new Map<string, Note[]>();
  /** What `end` adds to a recorded sequence number: the count of exchanges of the calls before this one. */
  let seqBase = 0;
  const refused: ProxyRefusal[] = [];
  const timers = new Map<NodeJS.Timeout, () => void>();

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        resolve();
      }, ms);
      timers.set(timer, resolve);
    });

  const stripBase = (path: string, base: string): string => {
    if (!base) return path;
    if (path === base) return "/";
    return path.startsWith(`${base}/`) ? path.slice(base.length) : path;
  };

  const refuseWith = (callId: string, request: WireRequest, note: Note, admission: Extract<Admission, { allow: false }>): Respond => {
    note.admitted = false;
    note.refusal = admission.reason;
    refused.push({ callId, request: { method: request.method, path: request.path }, admission });
    return refusedRespond(admission.reason, admission.detail);
  };

  /** A 2xx on a create whose answer or Location carries an id: one ledger line, with the delete the contract has for it. */
  const recordCreated = (call: Call, answer: Respond, key: string, template: string, matchedPath: string, seq: number, kind: string): void => {
    const location = headerOf(answer, "location");
    if (kind !== "create" && answer.status !== 201 && location === undefined) return;
    const bodyId = idOf(jsonOf(answer));
    const candidates: string[] = [];
    let locationId: string | undefined;
    if (location !== undefined) {
      try {
        const path = stripBase(new URL(location, "http://lockstep.invalid").pathname, liveBasePath);
        candidates.push(path);
        const last = path.split("/").filter(Boolean).pop();
        if (last) locationId = formDecode(last.replace(/\+/g, "%2B"));
      } catch {
        // A Location that is not a URL names nothing.
      }
    }
    if (bodyId !== undefined) candidates.push(`${matchedPath.replace(/\/+$/, "")}/${encodeURIComponent(bodyId)}`);
    const id = bodyId ?? locationId;
    if (id === undefined) return;
    let remove: { operationKey: string; path: Record<string, string> } | undefined;
    for (const candidate of candidates) {
      const match = contract.route("DELETE", candidate);
      if (match.kind === "match") {
        remove = { operationKey: match.value, path: { ...match.params } };
        break;
      }
    }
    const literal = template.split("/").filter((segment) => segment && !segment.includes("{"));
    ledger.record({
      subject,
      flow: call.tag.flow?.id ?? call.callId,
      created: key,
      resource: literal[literal.length - 1] ?? template,
      id,
      ...(remove ? { remove } : {}),
      createdSeq: seq,
    });
  };

  const viaLive = async (request: WireRequest, info: ResponderInfo, note: Note): Promise<Respond> => {
    const spec = live!;
    const rules = policy!;
    const method = request.method.toUpperCase();
    // The call open on arrival owns the request, whatever is open by the time the API has answered.
    const call = open;
    if (!call) {
      // Every request to a live API belongs to a call, so it is in that call's evidence. Nothing is sent outside one.
      note.admitted = false;
      return refusedRespond("no-open-call", `${method} ${request.path} arrived outside any call and was not sent`);
    }
    const nowMs = runtime.now().getTime();
    const admission = admit(rules, contract, { method, path: request.path, host: liveHost }, ledger, budget, nowMs);
    if (!admission.allow) return refuseWith(call.callId, request, note, admission);
    const match = contract.route(method, request.path);
    const operation = match.kind === "match" ? contract.operation(match.value) : undefined;
    if (match.kind !== "match" || !operation) return refuseWith(call.callId, request, note, { allow: false, reason: "unrouted", detail: `${method} ${request.path} is not an operation of the contract` });
    if (halted !== undefined && !READ_METHODS.has(method)) {
      note.admitted = false;
      return refusedRespond("ledger", halted);
    }
    const accept = request.headers.filter(([name]) => name.toLowerCase() === "accept").map(([, value]) => value.split(";")[0]!.trim().toLowerCase());
    if (operation.node.stream || (accept.length > 0 && accept.every((value) => value === "text/event-stream"))) {
      note.admitted = false;
      return refusedRespond("streaming-live", `${match.value} answers with an event stream, which is not forwarded from a live target`);
    }

    const path = stripBase(request.path, sessionBase);
    let url: string;
    try {
      url = upstreamUrl(spec.baseUrl, path, "");
    } catch (error) {
      note.admitted = false;
      return refusedRespond("network", error instanceof Error ? error.message : String(error));
    }
    let swap: SwapResult;
    try {
      swap = swapPlaceholders({ ...request, path }, deps.placeholder ?? new Map(), (credential) => runtime.creds.authorize(credential, url, "raw"));
    } catch (error) {
      note.admitted = false;
      return refusedRespond("credential", runtime.creds.redact(error instanceof Error ? error.message : String(error)));
    }
    const upstream = swap.request;
    const rewritten = [...swap.swapped];
    if (rules.tagRequests) rewritten.push(...tagRequest(upstream.headers, rules, subject, runtime.version));
    if (rewritten.length) note.rewritten = rewritten.sort();
    if (swap.unplaced.length) note.unplaced = swap.unplaced;

    // The send slot is taken and the request counted in this turn, before the wait, so two requests admitted together cannot share one.
    const wait = sendDelayMs(rules, budget, nowMs);
    if (!(wait <= MAX_RATE_WAIT_MS) || nowMs + wait - budget.startedMs > rules.budget.maxWallMs) {
      return refuseWith(call.callId, request, note, { allow: false, reason: "rate", detail: `the next send slot at ${rules.budget.maxRps} per second is ${Math.round(wait)} ms away` });
    }
    budget.sent += 1;
    budget.lastSentMs = nowMs + wait;
    if (wait > 0) await sleep(wait);
    if (closed) return refusedRespond("network", "the session closed before the request was sent");

    const answer = await target.respond(upstream, { ...info, subject });
    if ("fault" in answer) return refusedRespond("fault", `the target asked for a ${answer.fault.kind} fault, which a responder cannot produce`);
    const sent = answer.status !== 599 || headerOf(answer, REFUSED_HEADER) === undefined;
    if (sent && answer.status >= 200 && answer.status < 300 && !READ_METHODS.has(method)) {
      try {
        if (method === "DELETE") {
          for (const entry of ledger.pending()) if (addresses(entry, method, match.path)) ledger.markRemoved(entry, answer.status, info.seq);
        } else {
          recordCreated(call, answer, match.value, match.template, match.path, info.seq, operation.node.kind.value);
        }
      } catch (error) {
        // The request is out and the ledger does not know it. The answer still goes back; no further write does.
        halted = `the ledger could not be written (${error instanceof Error ? error.message : String(error)}), so no further write is sent`;
      }
    }
    return withoutSecrets(answer, swap.secrets, (text) => runtime.creds.redact(text), (text) => runtime.creds.contains(text));
  };

  const responder = async (request: WireRequest): Promise<Respond> => {
    const routeKey = `${request.method} ${request.path}`;
    const counters = open ? open.attempts : looseAttempts;
    const attempt = counters.get(routeKey) ?? 0;
    counters.set(routeKey, attempt + 1);
    const info: ResponderInfo = { seq: arrivals++, ...(open ? { window: open.callId } : {}), attempt };
    const note: Note = { admitted: true };
    // Only a request inside a call comes back from `end`, so only those keep a note.
    if (open) {
      const digest = digestOf(request);
      const held = notes.get(digest);
      if (held) held.push(note);
      else notes.set(digest, [note]);
    }
    try {
      if (live) return await viaLive(request, info, note);
      const answer = await target.respond(request, { ...info, subject });
      if ("fault" in answer) return refusedRespond("fault", `the target asked for a ${answer.fault.kind} fault, which a responder cannot produce`);
      return answer;
    } catch (error) {
      // Fail closed: an error in here must not turn into the kernel's 500, which a judge would read as the API's answer.
      return refusedRespond("network", runtime.creds.redact(`the proxy failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  };

  const server = await startRecordingServer({ responder });

  const recordOf = (exchange: Exchange, callId: string, tag: CallTag): EvidenceRecord => {
    const base = { exchange, subject, callId, ...(tag.caseId !== undefined ? { caseId: tag.caseId } : {}), ...(tag.flow ? { flow: { ...tag.flow } } : {}) };
    if (exchange.stepIndex !== RESPONDER_STEP) return { ...base, admitted: true };
    const digest = digestOf(exchange.request);
    const held = notes.get(digest);
    const note = held?.shift();
    if (held && held.length === 0) notes.delete(digest);
    // The 599 the proxy wrote says by itself whether the request was let through, also when no note was found.
    const reason = refusedReason(exchange);
    const refusal = note?.refusal ?? (reason !== undefined && REFUSALS.has(reason) ? (reason as Refusal) : undefined);
    const admitted = note ? note.admitted && refusal === undefined : reason === undefined;
    return {
      ...base,
      admitted,
      ...(refusal ? { refusal } : {}),
      ...(note?.rewritten ? { rewritten: note.rewritten } : {}),
      ...(note?.unplaced ? { unplaced: note.unplaced } : {}),
    };
  };

  return {
    baseUrl: `${server.url}${sessionBase}`,
    subject,
    begin(callId, script, tag) {
      if (open) throw new Error(`session ${subject}: begin(${callId}) while ${open.callId} is open`);
      server.load(script ?? NO_SCRIPT);
      server.openWindow(callId);
      open = { callId, tag: tag ?? {}, attempts: new Map() };
    },
    async end() {
      if (!open) throw new Error(`session ${subject}: end() with no open call`);
      const { callId, tag } = open;
      const exchanges = await server.closeWindow({ maxWaitMs: END_WAIT_MS });
      open = undefined;
      const records = exchanges.map((exchange) => recordOf({ ...exchange, seq: exchange.seq + seqBase }, callId, tag));
      // The recording server keeps every exchange it has seen, bodies included, until it is reset.
      // A run makes thousands of calls per session, so the window's exchanges are handed on and
      // dropped here; the sequence numbers go on counting, so one is never used twice in a session.
      seqBase += server.exchanges().reduce((next, exchange) => Math.max(next, exchange.seq + 1), 0);
      server.reset();
      return records;
    },
    refusals: () => refused.map((item) => ({ ...item })),
    async close() {
      closed = true;
      for (const [timer, wake] of timers) {
        clearTimeout(timer);
        wake();
      }
      timers.clear();
      await server.close();
    },
  };
}
