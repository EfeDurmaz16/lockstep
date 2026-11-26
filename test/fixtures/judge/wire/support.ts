// Shared by the judge tests. Test only: nothing under src imports this file.
//
// `wire()` records exchanges on a real kernel recording server (a real socket, no mocked HTTP):
// one scripted answer per request, sent with node:http so that a GET may carry a body and header
// spellings stay as written.
import { request as httpRequest } from "node:http";
import type { Exchange } from "../../../../src/wirekit/exchange.js";
import type { Respond } from "../../../../src/wirekit/script.js";
import { startRecordingServer } from "../../../../src/wirekit/server.js";
import type { Contract } from "../../../../src/contract/types.js";
import type { WireCase } from "../../../../src/cases/types.js";
import type { SubjectSpec } from "../../../../src/subjects/types.js";
import type { JudgeContext } from "../../../../src/judge/types.js";

export interface Send {
  method: string;
  /** With the query: "/v1/orders?limit=2". */
  url: string;
  headers?: Array<[string, string]>;
  body?: string | Buffer;
}

export interface Wire {
  record(send: Send, respond: Respond): Promise<Exchange>;
  close(): Promise<void>;
}

export async function wire(): Promise<Wire> {
  const server = await startRecordingServer();
  let n = 0;
  return {
    async record(send, respond) {
      server.load({ steps: [{ match: {}, respond: [respond] }] });
      server.openWindow(`call-${n++}`);
      await new Promise<void>((resolve, reject) => {
        const req = httpRequest(`${server.url}${send.url}`, { method: send.method, agent: false }, (res) => {
          res.resume();
          res.on("end", resolve);
          res.on("error", reject);
        });
        req.on("error", reject);
        for (const [name, value] of send.headers ?? []) req.setHeader(name, value);
        if (send.body !== undefined) {
          req.setHeader("content-length", Buffer.byteLength(send.body));
          req.end(send.body);
        }
        else req.end();
      });
      const exchanges = await server.closeWindow({ maxWaitMs: 5_000 });
      if (exchanges.length !== 1) throw new Error(`expected one recorded exchange, got ${exchanges.length}`);
      return exchanges[0]!;
    },
    close: () => server.close(),
  };
}

export const BEARER: [string, string] = ["authorization", "Bearer judge-test-token"];
export const JSON_TYPE: [string, string] = ["content-type", "application/json"];
export const json = (status: number, value: unknown, headers: Record<string, string> = {}): Respond => ({ status, headers, body: { json: value } });

export function subjectSpec(over: Partial<SubjectSpec> = {}): SubjectSpec {
  return {
    id: "ts",
    target: "ts",
    source: "generated",
    root: "/kit",
    findingSubject: "sdk:typescript",
    blame: "sdk",
    capabilities: { pager: "walks", responseMap: "identity", bodyComplete: true, modes: ["call", "iterate"] },
    idempotency: "never",
    ...over,
  };
}

export const CONTROL: SubjectSpec = subjectSpec({ id: "control", target: "control", source: "engine", root: "", findingSubject: "control", blame: "lockstep" });

export const STAND_IN: JudgeContext["target"] = { kind: "stand-in", deterministic: true, responseBlame: "standin" };
export const LIVE: JudgeContext["target"] = { kind: "live", deterministic: false, responseBlame: "api" };
export const REPLAY: JudgeContext["target"] = { kind: "replay", deterministic: true, responseBlame: "api" };

export interface CtxOver extends Partial<Omit<JudgeContext, "call">> {
  operationKey: string;
  input?: Partial<JudgeContext["call"]["input"]>;
}

export function ctxOf(contract: Contract, over: CtxOver): JudgeContext {
  const { operationKey, input, ...rest } = over;
  return {
    contract,
    tool: "check",
    subject: subjectSpec(),
    call: { callId: "call-0", operationKey, input: { path: {}, query: {}, headers: {}, cookies: {}, ...input }, mode: "call" },
    built: { invented: [], fromExample: [], fromPool: [] },
    target: STAND_IN,
    redact: (text) => text.replaceAll("judge-test-token", "[secret]").replaceAll("fault-probe-token", "[secret]"),
    ...rest,
  };
}

export function caseOf(operationKey: string, input: JudgeContext["call"]["input"], request: Partial<WireCase["expect"]["request"]> & Pick<WireCase["expect"]["request"], "method" | "path">, over: Partial<WireCase> = {}): WireCase {
  return {
    id: `${operationKey}#required-only`,
    operationKey,
    specPointer: "#/paths",
    source: "required-only",
    tags: [],
    mode: "call",
    input,
    built: { invented: [], fromExample: [], fromPool: [] },
    expect: { request: { query: [], require: [], forbid: [], headers: {}, maxAttempts: 1, ...request }, decoded: { kind: "wire-projection" } },
    respond: { steps: [] },
    writes: "none",
    seed: 7,
    ...over,
  };
}
