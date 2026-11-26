// Shared setup for the audit and trust tests. Test only.
//
// The live API is the bench's independent Harbor script on a kernel recording server (a real
// socket on loopback), so the server's own record is what proves which methods were sent.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { HARBOR_TOKEN, harborApiScript, type HarborApiOptions } from "../../../bench/criteria/check-engine/harbor-api.js";
import type { AuditConfig, AuditRun } from "../../../src/audit.js";
import { createRuntimeContext, type RuntimeContext } from "../../../src/runtime/context.js";
import type { Verdict } from "../../../src/verdict/types.js";
import { startRecordingServer, type RecordingServer } from "../../../src/wirekit/index.js";

export { HARBOR_TOKEN };

/** A value no fixture or source file holds, so finding it in a written file proves a leak. */
export const CANARY = "canary-audit-51f2c9d07a3e4b68";

export const uv = spawnSync("which", ["uv"], { encoding: "utf8" }).status === 0;

/** A runtime whose cache is under `dir`. Its environment is only PATH and HOME: child hosts need them, nothing else leaks in. */
export function auditRuntime(dir: string): RuntimeContext {
  return createRuntimeContext({ cwd: dir, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(dir, "cache") });
}

/** The independent Harbor API on a recording server. */
export async function harborApi(options: HarborApiOptions = {}): Promise<RecordingServer> {
  const server = await startRecordingServer({});
  server.load(harborApiScript(options));
  return server;
}

/** How many requests of each method the server received. */
export function methodsSeen(server: RecordingServer): Record<string, number> {
  const out: Record<string, number> = {};
  for (const exchange of server.exchanges()) out[exchange.request.method] = (out[exchange.request.method] ?? 0) + 1;
  return out;
}

/** An audit run that sent nothing: for tests of the folder writer and the renderers. */
export function quietRun(config: AuditConfig, overrides: Partial<AuditRun> = {}, verdict: Partial<Verdict> = {}): AuditRun {
  const startedAt = "2026-08-21T00:00:00.000Z";
  const base: Verdict = {
    schema: "lockstep.check/v3", tool: "audit", result: "pass", ok: true, findings: [], gating: [], quarantined: [], baselined: [], expired: [], operations: [],
    coverage: { operations: 0, proven: 0, partial: 0, failed: 0, notProvable: 0, omitted: 0, provabilityIndex: 0, bySubject: {} },
    budget: { pairsJudged: 0, quarantined: 0, ambiguous: 0, ambiguousShare: 0, perThousandQuarantined: 0, degraded: false },
    run: { schema: "lockstep.run/v1", runId: "run-1", lockstep: "0.0.0", startedAt, seed: 1, contract: "sha256:00" as Verdict["run"]["contract"], subjects: [], target: { kind: "stand-in" }, requests: { sent: 0, refused: 0, byMethod: {} }, files: {} },
    notes: [],
  };
  return { verdict: { ...base, ...verdict }, config, date: startedAt.slice(0, 10), target: "stand-in", readOnly: false, clients: [], notCompared: [], surfaceLag: [], runDir: "", ...overrides };
}
