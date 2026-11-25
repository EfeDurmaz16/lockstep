import { afterAll, describe, expect, it } from "vitest";
import { deriveCases } from "../src/cases/derive.js";
import { wireRequestOf } from "../src/cases/values.js";
import type { WireCase } from "../src/cases/types.js";
import { placementsOf } from "../src/contract/security.js";
import type { Contract, ContractOperation } from "../src/contract/types.js";
import { judgeCall } from "../src/judge/index.js";
import type { JudgeContext } from "../src/judge/types.js";
import type { SubjectSpec } from "../src/subjects/types.js";
import type { EvidenceRecord } from "../src/targets/types.js";
import type { WireRequest } from "../src/wirekit/exchange.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { SPEC_NAMES, contractFor } from "./fixtures/cases/specs.js";

/**
 * The generator, the serializer, the case scripts and the judge against each other on the six
 * regrade specs: the request a client following the document sends for every derived single-request
 * case is answered by the case's own script on a real socket, and the judge must raise nothing.
 * A finding here is a false red: one of the four pieces disagrees with the others about the contract.
 */
const CONTROL: SubjectSpec = {
  id: "control", target: "control", source: "engine", root: "", findingSubject: "control", blame: "lockstep",
  capabilities: { pager: "walks", responseMap: "identity", bodyComplete: true, modes: ["call"] },
  idempotency: "never",
};

function withCredential(operation: ContractOperation, request: WireRequest): WireRequest {
  const headers = request.headers.map(([name, value]): [string, string] => [name, value]);
  let query = request.query;
  for (const place of placementsOf(operation.security[0] ?? { schemes: [] })) {
    if (place.in === "header") headers.push([place.name.toLowerCase(), place.scheme === "bearer" ? "Bearer sweep-token" : place.scheme === "basic" ? `Basic ${Buffer.from("user:sweep-token").toString("base64")}` : "sweep-token"]);
    else if (place.in === "query") query = `${query ? `${query}&` : ""}${encodeURIComponent(place.name)}=sweep-token`;
    else headers.push(["cookie", `${place.name}=sweep-token`]);
  }
  return { ...request, headers, query };
}

let server: RecordingServer | undefined;
afterAll(async () => {
  await server?.close();
});

async function run(contract: Contract, wireCase: WireCase): Promise<{ status: number; findings: string[]; proven: boolean }> {
  server ??= await startRecordingServer();
  const operation = contract.operation(wireCase.operationKey as ContractOperation["key"])!;
  const request = withCredential(operation, wireRequestOf(operation, wireCase.input));
  const base = contract.basePaths[0]?.replace(/\/+$/, "") ?? "";
  server.load(wireCase.respond);
  server.openWindow(wireCase.id);
  const body = Buffer.from(request.bodyBase64, "base64");
  const response = await fetch(`${server.url}${base}${request.path}${request.query ? `?${request.query}` : ""}`, {
    method: request.method,
    headers: request.headers.map(([name, value]): [string, string] => [name, value]),
    ...(body.length ? { body } : {}),
  });
  await response.arrayBuffer();
  const records: EvidenceRecord[] = (await server.closeWindow({ maxWaitMs: 5_000 })).map((exchange) => ({ exchange, subject: "control", callId: wireCase.id, caseId: wireCase.id, admitted: true }));
  const ctx: JudgeContext = {
    contract, tool: "check", subject: CONTROL, case: wireCase, built: wireCase.built,
    call: { callId: wireCase.id, operationKey: wireCase.operationKey, input: wireCase.input, mode: wireCase.mode },
    target: { kind: "stand-in", deterministic: true, responseBlame: "standin" },
    redact: (text) => text,
  };
  const judged = judgeCall(records, undefined, ctx);
  return { status: response.status, findings: judged.findings.map((finding) => `${finding.code} [${finding.blame}] ${finding.claim}`), proven: judged.proven };
}

describe("the judge raises nothing on what the generator and the serializer make", () => {
  it.each(SPEC_NAMES.map((name) => [name] as const))("%s: every single-request case, sent as the document says, is clean", async (name) => {
    const contract = await contractFor(name);
    const cases = deriveCases(contract, { seed: 1 }).cases.filter((one) => one.mode === "call");
    expect(cases.length).toBeGreaterThan(0);
    const red: string[] = [];
    let unproven = 0;
    for (const wireCase of cases) {
      const result = await run(contract, wireCase);
      for (const finding of result.findings) red.push(`${wireCase.id}: ${finding}`);
      if (!result.proven && result.status >= 200 && result.status < 300 && result.findings.length === 0) unproven += 1;
    }
    if (process.env.JUDGE_SPECS_REPORT) console.log(`${name}: ${cases.length} cases, ${red.length} findings, ${unproven} clean 2xx not proven\n${red.join("\n")}`);
    expect(red).toEqual([]);
    expect(unproven).toBe(0);
  }, 120_000);
});
