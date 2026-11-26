// Shared by test/judge-attempts, judge-decode and judge-types-ts. Test only.
// A real recording server (real sockets), the Pay contract, and builders for the judge context.
import { openContract } from "../../../../src/contract/doc.js";
import type { Contract, ContractOperation } from "../../../../src/contract/types.js";
import type { CaseInput, Matcher, WireCase } from "../../../../src/cases/types.js";
import type { JudgeContext } from "../../../../src/judge/types.js";
import type { SubjectCall, SubjectSpec } from "../../../../src/subjects/types.js";
import type { EvidenceRecord } from "../../../../src/targets/types.js";
import type { Exchange } from "../../../../src/wirekit/exchange.js";
import type { CallMode, CallOptions } from "../../../../src/wirekit/protocol.js";
import type { Script } from "../../../../src/wirekit/script.js";
import { startRecordingServer, type RecordingServer } from "../../../../src/wirekit/server.js";

export const PAY = "test/fixtures/judge/call/pay.yaml";
export const contract: Contract = openContract(PAY);
export const op = (key: string): ContractOperation => {
  const found = contract.operation(key as ContractOperation["key"]);
  if (!found) throw new Error(`no operation ${key}`);
  return found;
};

const EMPTY_INPUT: CaseInput = { path: {}, query: {}, headers: {}, cookies: {} };

export function subject(parts: Partial<SubjectSpec> & { responseMap?: SubjectSpec["capabilities"]["responseMap"] } = {}): SubjectSpec {
  const { responseMap, ...rest } = parts;
  return {
    id: "ts", target: "ts", source: "generated", root: "", findingSubject: "sdk:typescript", blame: "sdk",
    capabilities: { pager: "walks", responseMap: responseMap ?? "identity", bodyComplete: true, modes: ["call", "iterate"] },
    idempotency: "never",
    ...rest,
  };
}

export interface ContextParts {
  operationKey: string;
  subject?: SubjectSpec;
  mode?: CallMode;
  options?: CallOptions;
  limit?: number;
  /** undefined: a flow step, no case. */
  maxAttempts?: number;
  decoded?: Matcher;
  mustNotThrow?: boolean;
  target?: JudgeContext["target"]["kind"];
}

export function context(parts: ContextParts): JudgeContext {
  const call: SubjectCall = {
    callId: "c1", operationKey: parts.operationKey, input: EMPTY_INPUT, mode: parts.mode ?? "call",
    ...(parts.options ? { options: parts.options } : {}),
    ...(parts.limit !== undefined ? { limit: parts.limit } : {}),
  };
  const built = { invented: [], fromExample: [], fromPool: [] };
  const wireCase: WireCase | undefined = parts.maxAttempts === undefined && parts.decoded === undefined && parts.mustNotThrow === undefined ? undefined : {
    id: `${parts.operationKey}#example`, operationKey: parts.operationKey, specPointer: "#", source: "example", tags: [], mode: call.mode,
    input: EMPTY_INPUT, built,
    expect: {
      request: { method: parts.operationKey.split(" ")[0]!, path: "/", query: [], require: [], forbid: [], headers: {}, maxAttempts: parts.maxAttempts ?? 1 },
      decoded: parts.decoded ?? { kind: "wire-projection" },
      ...(parts.mustNotThrow ? { mustNotThrow: true } : {}),
    },
    respond: { steps: [] }, writes: "none", seed: 1,
  };
  const kind = parts.target ?? "stand-in";
  return {
    contract, tool: "check", subject: parts.subject ?? subject(), call, built,
    ...(wireCase ? { case: wireCase } : {}),
    target: { kind, deterministic: kind !== "live", responseBlame: kind === "live" ? "api" : "standin" },
    redact: (text) => text.replaceAll("sk_secret", "[redacted]"),
  };
}

export interface Recorder {
  server: RecordingServer;
  /** Loads the script, opens a window, runs the sender against the server's URL, returns what was recorded. */
  record(script: Script, send: (baseUrl: string) => Promise<unknown>): Promise<EvidenceRecord[]>;
}

export async function recorder(): Promise<Recorder> {
  const server = await startRecordingServer();
  let n = 0;
  return {
    server,
    async record(script, send) {
      n += 1;
      const callId = `c${n}`;
      server.load(script);
      server.openWindow(callId);
      try {
        await send(server.url);
      } finally {
        // closeWindow below
      }
      const exchanges = await server.closeWindow({ maxWaitMs: 5_000 });
      return exchanges.map((exchange): EvidenceRecord => ({ exchange, subject: "ts", callId, admitted: true }));
    },
  };
}

/** A hand-built exchange for the pure decode tables. `text` wins over `json` (for digits JSON.stringify would round). */
export function exchange(parts: { method?: string; path?: string; status: number; json?: unknown; text?: string; seq?: number; contentType?: string }): Exchange {
  const body = parts.text ?? (parts.json === undefined ? "" : JSON.stringify(parts.json));
  return {
    seq: parts.seq ?? 0, attempt: 0, stepIndex: 0, clientAborted: false, startedMs: (parts.seq ?? 0) * 10, durationMs: 1,
    request: { method: parts.method ?? "GET", path: parts.path ?? "/", query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" },
    response: {
      status: parts.status,
      headers: body ? [["content-type", parts.contentType ?? "application/json"]] : [],
      bodyBase64: Buffer.from(body).toString("base64"), bodyBytes: Buffer.byteLength(body),
    },
  };
}
