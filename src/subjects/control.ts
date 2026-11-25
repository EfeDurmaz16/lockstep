/**
 * The control subject (DESIGN 3.5): the request the contract itself describes, sent as bytes.
 *
 * What goes on the wire is written by `expectedRequest` and `wireRequestOf` of src/cases, which
 * call `encodeParam` and `encodeBody` of src/contract and nothing else. This file adds only what
 * a contract does not carry in a parameter: the user agent, an Accept header, and the credential
 * at the place the operation's security names. It sends with node:http on a socket of its own, so
 * the path and the query leave exactly as they were encoded (a URL parser would rewrite them), it
 * never retries and it never follows a redirect.
 *
 * The control holds what every subject holds: the run's placeholder, or a fake token. Never the
 * secret; the proxy swaps the placeholder on the way out (DESIGN 4.7).
 *
 * When the control and a subject disagree, the fault is Lockstep's or the document's, which is
 * why `blame` is "lockstep".
 */
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { expectedRequest } from "../cases/serialize.js";
import { SENDABLE, chosenMedia, wireRequestOf } from "../cases/values.js";
import { queryText } from "../contract/params.js";
import { placementsOf } from "../contract/security.js";
import type { ContractOperation } from "../contract/types.js";
import type { OperationKey } from "../match/key.js";
import type { Outcome } from "../wirekit/protocol.js";
import { FAKE_CREDENTIAL, clip } from "./text.js";
import type { NotProvable, Subject, SubjectCall, SubjectDeps, SubjectResult, SubjectSpec, Unbound } from "./types.js";

export const CONTROL_ID = "control";
/** How long one request may take when the call sets no timeout. */
export const CONTROL_TIMEOUT_MS = 30_000;
/** The header an idempotency key goes in when the operation declares none. */
const IDEMPOTENCY_HEADER = "idempotency-key";

export function controlUserAgent(version: string): string {
  return `lockstep-control/${version}`;
}

const notProvable = (reason: NotProvable, detail: string): SubjectResult => ({ kind: "not-provable", reason, detail });

/** Why the control cannot send an operation at all; undefined when it can. */
function unboundOf(operation: ContractOperation | undefined, key: string): Unbound | undefined {
  if (!operation) return { reason: "no-binding", detail: `${key} cannot be read from the contract` };
  if (operation.body?.required && !chosenMedia(operation)) {
    const types = operation.body.media.map((media) => media.mediaType).join(", ") || "none";
    return { reason: "unsupported-media", detail: `${key} requires a body and declares only media types the encoder cannot build (${types})` };
  }
  return undefined;
}

type HeaderRows = Array<[name: string, value: string]>;

function setHeader(rows: HeaderRows, name: string, value: string): void {
  const lower = name.toLowerCase();
  const at = rows.findIndex(([known]) => known === lower);
  if (at >= 0) rows[at] = [lower, value];
  else rows.push([lower, value]);
}

/** The credential where the operation's first security alternative puts it. Returns the query with a query credential added. */
function placeCredential(operation: ContractOperation, credential: string, rows: HeaderRows, query: string): string {
  const alternative = operation.security[0];
  if (!alternative) return query;
  let out = query;
  for (const place of placementsOf(alternative)) {
    if (place.in === "header") {
      const value = place.scheme === "bearer" ? `Bearer ${credential}` : place.scheme === "basic" ? `Basic ${Buffer.from(`${credential}:`, "utf8").toString("base64")}` : credential;
      setHeader(rows, place.name, value);
    } else if (place.in === "query") {
      out = `${out ? `${out}&` : ""}${queryText([[encodeURIComponent(place.name), encodeURIComponent(credential)]])}`;
    } else {
      const pair = `${place.name}=${credential}`;
      const held = rows.find(([name]) => name === "cookie");
      if (held) held[1] = `${held[1]}; ${pair}`;
      else rows.push(["cookie", pair]);
    }
  }
  return out;
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** One request on its own socket. No retry, no redirect: the first answer, whatever its status, is the answer. */
function sendOnce(base: URL, method: string, pathAndQuery: string, rows: HeaderRows, body: Buffer | undefined, timeoutMs: number): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of rows) headers[name] = value;
    if (body) headers["content-length"] = String(body.length);
    const request = httpRequest({
      protocol: "http:",
      hostname: base.hostname.replace(/^\[|\]$/g, ""),
      port: base.port || undefined,
      // Written as given: node:http does not parse or re-encode it.
      path: pathAndQuery,
      method,
      headers,
      agent: false,
    });
    const timer = setTimeout(() => request.destroy(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
    const fail = (error: Error): void => {
      clearTimeout(timer);
      reject(error);
    };
    request.once("error", fail);
    request.once("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("error", fail);
      response.once("end", () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) });
      });
    });
    if (body) request.end(body);
    else request.end();
  });
}

/** The body as a value: JSON when it parses as JSON, else the text; null for no body. */
function decoded(answer: Answer): unknown {
  if (answer.body.length === 0) return null;
  const text = answer.body.toString("utf8");
  const type = String(answer.headers["content-type"] ?? "").toLowerCase();
  if (type === "" || type.includes("json")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // not JSON after all: the text is the value
    }
  }
  return text;
}

function outcomeOf(answer: Answer): Outcome {
  if (answer.status < 400) return { kind: "value", value: decoded(answer) };
  const requestId = answer.headers["x-request-id"];
  return {
    kind: "error",
    error: {
      className: "HttpError",
      isSdkError: true,
      message: `the API answered ${answer.status}`,
      status: answer.status,
      ...(typeof requestId === "string" ? { requestId } : {}),
      ...(answer.body.length ? { bodyBase64: answer.body.toString("base64") } : {}),
    },
  };
}

/**
 * Sends `expectedRequest(operation, input)` with node:http to the session URL. User agent
 * "lockstep-control/<version>". Never retries, never follows a redirect.
 *
 * `bound()` is every operation of the contract except one that requires a body in media types the
 * encoder cannot build ("unsupported-media"). The only mode is "call": the control sends one
 * request per call, so a page walk is a flow of calls, not one iterate call.
 */
export function controlSubject(deps: SubjectDeps): Subject {
  const { contract, session, runtime } = deps;
  const credential = deps.credential ?? FAKE_CREDENTIAL;
  const spec: SubjectSpec = {
    id: CONTROL_ID,
    target: "control",
    source: "engine",
    root: "",
    findingSubject: "control",
    blame: "lockstep",
    version: runtime.version,
    capabilities: { pager: "first-page", responseMap: "identity", bodyComplete: true, modes: ["call"] },
    idempotency: "never",
  };
  let closed = false;
  let sets: { bound: Set<string>; unbound: Map<string, Unbound> } | undefined;
  const read = (): { bound: Set<string>; unbound: Map<string, Unbound> } => {
    if (sets) return sets;
    const bound = new Set<string>();
    const unbound = new Map<string, Unbound>();
    for (const key of contract.keys()) {
      const why = unboundOf(contract.operation(key), key);
      if (why) unbound.set(key, why);
      else bound.add(key);
    }
    sets = { bound, unbound };
    return sets;
  };
  /** Calls are sent one at a time: the session has one open window. */
  let queue: Promise<unknown> = Promise.resolve();

  const run = async (call: SubjectCall): Promise<SubjectResult> => {
    if (closed) return notProvable("load-failed", "the control subject is closed");
    const operation = contract.operation(call.operationKey as OperationKey);
    const why = unboundOf(operation, call.operationKey);
    if (!operation || why) return notProvable(why?.reason ?? "no-binding", why?.detail ?? `${call.operationKey} cannot be read from the contract`);
    if (call.mode !== "call") return notProvable("unsupported-mode", `the control sends one request per call and has no ${call.mode} mode`);
    const media = call.input.body === undefined ? undefined : chosenMedia(operation, call.input.mediaType);
    if (call.input.body !== undefined && (!media || !SENDABLE.has(media.kind))) {
      const asked = call.input.mediaType ?? (operation.body?.media.map((entry) => entry.mediaType).join(", ") || "none declared");
      return notProvable("unsupported-media", `${call.operationKey}: the encoder cannot build a request body of type ${asked}`);
    }

    let method: string;
    let pathAndQuery: string;
    let body: Buffer | undefined;
    const rows: HeaderRows = [];
    let base: URL;
    try {
      base = new URL(session.baseUrl);
      // A session is a recording server on loopback; the control speaks to nothing else.
      if (base.protocol !== "http:") return notProvable("load-failed", `the control sends to the session's http URL, not to ${base.protocol}//${base.host}`);
      const basePath = base.pathname.replace(/\/+$/, "");
      const expected = expectedRequest(operation, call.input, basePath);
      const wire = wireRequestOf(operation, call.input);
      method = expected.method;
      rows.push(["user-agent", controlUserAgent(runtime.version)]);
      rows.push(["accept", operation.node.success?.mediaType ?? "*/*"]);
      // Declared header parameters, cookies and the content type of the body, as the encoder wrote them.
      for (const [name, value] of wire.headers) setHeader(rows, name, value);
      // Constants the operation always carries.
      for (const [name, value] of Object.entries(operation.node.dispatch?.headers ?? {})) if (!rows.some(([known]) => known === name.toLowerCase())) rows.push([name.toLowerCase(), value]);
      if (call.options?.idempotencyKey !== undefined) setHeader(rows, operation.node.retry.idempotencyHeader?.value ?? IDEMPOTENCY_HEADER, call.options.idempotencyKey);
      for (const [name, value] of Object.entries(call.options?.headers ?? {})) setHeader(rows, name, value);
      let query = queryText(expected.query);
      if (call.auth !== false) query = placeCredential(operation, credential, rows, query);
      pathAndQuery = `${expected.path}${query ? `?${query}` : ""}`;
      if (wire.bodyBytes > 0 || wire.headers.some(([name]) => name === "content-type")) body = Buffer.from(wire.bodyBase64, "base64");
    } catch (error) {
      return notProvable("no-input", `${call.operationKey}: the input cannot be written as a request (${clip(error instanceof Error ? error.message : String(error), 400)})`);
    }

    session.begin(call.callId, call.script);
    const started = performance.now();
    let outcome: Outcome;
    try {
      outcome = outcomeOf(await sendOnce(base, method, pathAndQuery, rows, body, call.options?.timeoutMs ?? CONTROL_TIMEOUT_MS));
    } catch (error) {
      // No answer: a reset, a timeout, a refused connection. What was recorded is still evidence.
      outcome = { kind: "error", error: { className: "NetworkError", isSdkError: false, message: clip(error instanceof Error ? error.message : String(error), 400) } };
    }
    const ms = Math.round(performance.now() - started);
    const records = await session.end();
    return { kind: "ran", outcome, records, ms };
  };

  return {
    spec,
    bound: () => read().bound,
    unbound: () => read().unbound,
    invoke(call: SubjectCall): Promise<SubjectResult> {
      const next = queue.then(() => run(call), () => run(call));
      queue = next.catch(() => undefined);
      return next;
    },
    async close(): Promise<void> {
      closed = true;
      await queue;
    },
  };
}
