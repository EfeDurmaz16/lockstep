// Shared setup for the stand-in tests. Test only. Real sockets: the stand-in answers through the
// real proxy (startProxy) on a kernel recording server, and the test is the client.
import { wireRequestOf } from "../../../src/cases/values.js";
import type { CaseInput } from "../../../src/cases/types.js";
import { placementsOf } from "../../../src/contract/security.js";
import type { Contract, ContractOperation } from "../../../src/contract/types.js";
import type { OperationKey } from "../../../src/match/key.js";
import { closeLedger, openLedger } from "../../../src/targets/ledger.js";
import { startProxy } from "../../../src/targets/proxy.js";
import type { StandInTarget } from "../../../src/targets/standin.js";
import type { EvidenceRecord, ProxySession } from "../../../src/targets/types.js";
import type { WireRequest } from "../../../src/wirekit/exchange.js";
import type { Script } from "../../../src/wirekit/script.js";
import { budget, tempDir, testRuntime } from "../targets/harness.js";

export const TOKEN = "standin-test-token";

export interface Rig {
  session: ProxySession;
  close(): Promise<void>;
}

export async function rig(contract: Contract, target: StandInTarget, subject = "control"): Promise<Rig> {
  const temp = tempDir("standin");
  const ledger = openLedger(temp.dir);
  const session = await startProxy({ target, contract, subject, ledger, budget: budget(), runtime: testRuntime(temp.dir) });
  return {
    session,
    async close() {
      await session.close();
      closeLedger(ledger);
      temp.remove();
    },
  };
}

/** The credential of the operation's first security alternative, put where the contract says. */
export function withCredential(operation: ContractOperation, request: WireRequest): WireRequest {
  const headers = request.headers.map(([name, value]): [string, string] => [name, value]);
  let query = request.query;
  for (const place of placementsOf(operation.security[0] ?? { schemes: [] })) {
    if (place.in === "header") headers.push([place.name.toLowerCase(), place.scheme === "bearer" ? `Bearer ${TOKEN}` : place.scheme === "basic" ? `Basic ${Buffer.from(`user:${TOKEN}`).toString("base64")}` : TOKEN]);
    else if (place.in === "query") query = `${query ? `${query}&` : ""}${encodeURIComponent(place.name)}=${TOKEN}`;
    else headers.push(["cookie", `${place.name}=${TOKEN}`]);
  }
  return { ...request, headers, query };
}

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
}

let calls = 0;

/** One HTTP request over a socket, inside its own call window. */
export async function http(made: Rig, method: string, path: string, init: { body?: unknown; headers?: Record<string, string>; script?: Script; raw?: string; auth?: boolean } = {}): Promise<{ reply: Reply; records: EvidenceRecord[] }> {
  made.session.begin(`call-${(calls += 1)}`, init.script);
  let reply: Reply;
  try {
    const headers: Record<string, string> = { ...(init.auth === false ? {} : { authorization: `Bearer ${TOKEN}` }), ...(init.body !== undefined || init.raw !== undefined ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) };
    const response = await fetch(`${made.session.baseUrl}${path}`, { method, headers, ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}), redirect: "manual" });
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    reply = { status: response.status, headers: response.headers, text, json };
  } finally {
    // The window is closed whatever the request did, so the next call can open one.
    var records = await made.session.end();
  }
  return { reply, records };
}

/** Sends the request a client following the document sends for `input`, with the credential in place. */
export async function sendInput(made: Rig, contract: Contract, key: string, input: CaseInput): Promise<{ reply: Reply; records: EvidenceRecord[] }> {
  const operation = contract.operation(key as OperationKey)!;
  const request = withCredential(operation, wireRequestOf(operation, input));
  made.session.begin(`call-${(calls += 1)}`);
  let reply: Reply;
  try {
    const base = made.session.baseUrl;
    const headers = new Headers();
    for (const [name, value] of request.headers) headers.append(name, value);
    const body = request.bodyBase64 ? Buffer.from(request.bodyBase64, "base64") : undefined;
    const response = await fetch(`${base}${request.path}${request.query ? `?${request.query}` : ""}`, { method: request.method, headers, ...(body && request.method !== "GET" && request.method !== "HEAD" ? { body } : {}), redirect: "manual" });
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    reply = { status: response.status, headers: response.headers, text, json };
  } finally {
    var records = await made.session.end();
  }
  return { reply, records };
}
