import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runnable } from "./check.js";
import { asyncClientClassName, clientClassName, generateSurfaces } from "./generate.js";
import { compare, runHttp, runPython, runTs, type Mismatch, type Observation, type Step } from "./harness.js";
import { operationForRef, type ApiIR } from "./ir.js";
import { proposeScenarios } from "./propose.js";
import { redactString } from "./redact.js";
import { resolveSteps } from "./scenario.js";
import { startReferenceServer } from "./serve.js";
import { writeGenerated } from "./write.js";

export interface OracleCheckOptions {
  limit?: number;
  files?: Record<string, string>;
  token?: string;
  headers?: Record<string, string>;
}

export interface OracleGap {
  operationId: string;
  status: number;
  reason?: string;
}

export interface OracleVote {
  operationId: string;
  ok: boolean;
  attribution?: "client" | "reference-server";
  cause?: string;
}

export interface OracleClaim {
  title: string;
  ok: boolean;
  detail: string;
}

export interface OracleCheckReport {
  name: string;
  version: string;
  oracleUrl: string;
  operations: number;
  covered: number;
  gaps: OracleGap[];
  votes: OracleVote[];
  specFindings: string[];
  findings: number;
  ok: boolean;
  claims: OracleClaim[];
  lines: string[];
}

/**
 * The operations the vote runs on. GET only: reads are where an independent oracle
 * is the tie-breaker, and a read never mutates the caller's live oracle. A step that
 * still carries an unresolved capture ($id) is dropped, and each operation votes once.
 */
function voteSteps(ir: ApiIR, limit: number): Step[] {
  const out: Step[] = [];
  const seen = new Set<string>();
  for (const scenario of runnable(proposeScenarios(ir, limit))) {
    for (const step of resolveSteps(scenario, {})) {
      if (seen.has(step.operationId)) continue;
      let op;
      try {
        op = operationForRef(ir, step.operationId);
      } catch {
        continue;
      }
      if (op.method !== "get") continue;
      const blob = JSON.stringify([step.args, step.body ?? null, step.query ?? null]);
      if (/"\$[A-Za-z_]/.test(blob)) continue;
      seen.add(step.operationId);
      out.push({ ...step, name: step.operationId });
    }
  }
  return out;
}

const REFERENCE_LABEL = "generated reference server";

function firstFor(mismatches: Mismatch[], step: string): Mismatch | undefined {
  return mismatches.find((row) => row.step === step);
}

/**
 * Prove the four claims against an independent HTTP oracle instead of the generated
 * reference server we build from the same spec that generated the client.
 *
 * Phase 1 discovers coverage: probe the oracle for each operation. A 404 or 501 (or a
 * transport error against a reachable oracle) is an emulator gap, out of scope for the
 * vote and unable to fail the run. This is the load-bearing safety: the oracle's
 * incompleteness never turns the run red.
 *
 * Phase 2 votes only on covered operations across three sources: the generated client
 * (SDK), the generated reference server, and the independent oracle. The oracle is the
 * heavier vote. If the client disagrees with the oracle it is a client bug. If the
 * client agrees with the oracle but the generated server disagrees, that is our
 * reference-server bug. The generated server alone can never outvote the oracle.
 */
export async function runOracleCheck(
  ir: ApiIR,
  oracleUrl: string,
  options: OracleCheckOptions = {},
): Promise<OracleCheckReport> {
  const limit = options.limit ?? 20;
  const token = options.token;
  const headers = options.headers;
  const generated = options.files ?? generateSurfaces(ir, { sanitizeIds: true }).files;
  const dir = mkdtempSync(join(tmpdir(), "lockstep-oracle-"));
  writeGenerated(dir, generated);
  const steps = voteSteps(ir, limit);

  // Phase 1: coverage discovery against the independent oracle.
  const oracleObs = await runHttp(ir, steps, { baseUrl: oracleUrl, token, headers });
  const reached = oracleObs.some((row) => row.status !== undefined);
  if (steps.length && !reached) {
    const why = oracleObs.find((row) => row.error)?.error ?? "no HTTP response";
    throw new Error(`the oracle at ${oracleUrl} is unreachable: ${why}`);
  }
  const gaps: OracleGap[] = [];
  const coveredSteps: Step[] = [];
  const coveredOracle: Observation[] = [];
  steps.forEach((step, index) => {
    const obs = oracleObs[index];
    const status = obs?.status;
    if (status === undefined || status === 404 || status === 501) {
      gaps.push({ operationId: step.operationId, status: status ?? 0, reason: obs?.error });
      return;
    }
    coveredSteps.push(step);
    if (obs) coveredOracle.push(obs);
  });

  // Phase 2: the three-source vote on covered operations only.
  const server = await startReferenceServer(ir, 0, { token });
  const votes: OracleVote[] = [];
  const specFindings: string[] = [];
  let clientMismatches: Mismatch[] = [];
  let refMismatches: Mismatch[] = [];
  try {
    if (coveredSteps.length) {
      const genObs = await runHttp(ir, coveredSteps, { baseUrl: server.url, token });
      const clientObs: Observation[] = [];
      const tsObs = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, coveredSteps, { baseUrl: oracleUrl, token, headers });
      clientObs.push(...tsObs.map((row) => ({ ...row, label: "generated TypeScript", clientId: "generated-ts" })));
      const pyObs = await runPython(join(dir, "sdk.py"), clientClassName(ir), ir, coveredSteps, { baseUrl: oracleUrl, token, headers });
      clientObs.push(...pyObs.map((row) => ({ ...row, label: "generated Python", clientId: "generated-py" })));
      const pyAsyncObs = await runPython(join(dir, "sdk.py"), asyncClientClassName(ir), ir, coveredSteps, { baseUrl: oracleUrl, token, headers });
      clientObs.push(...pyAsyncObs.map((row) => ({ ...row, label: "generated Python async", clientId: "generated-py-async" })));

      // The oracle is the shared truth in both compares. It also carries the spec-vs-oracle
      // findings, which we keep once and report as informational rather than as a vote.
      const clientReport = compare(coveredOracle, clientObs, ir.schemas);
      const refReport = compare(coveredOracle, genObs.map((row) => ({ ...row, label: REFERENCE_LABEL })), ir.schemas);
      clientMismatches = clientReport.mismatches.filter((row) => row.label !== "spec");
      refMismatches = refReport.mismatches.filter((row) => row.label === REFERENCE_LABEL);
      for (const row of clientReport.mismatches.filter((m) => m.label === "spec")) {
        specFindings.push(redactString(`${row.step}: ${row.cause}`, token ? [token] : []));
      }

      for (const step of coveredSteps) {
        const client = firstFor(clientMismatches, step.name);
        const ref = firstFor(refMismatches, step.name);
        if (client) {
          votes.push({ operationId: step.operationId, ok: false, attribution: "client", cause: redactString(client.cause, token ? [token] : []) });
        } else if (ref) {
          votes.push({ operationId: step.operationId, ok: false, attribution: "reference-server", cause: redactString(ref.cause, token ? [token] : []) });
        } else {
          votes.push({ operationId: step.operationId, ok: true });
        }
      }
    }
  } finally {
    await server.close();
  }

  const findings = clientMismatches.length + refMismatches.length;
  const clientOk = clientMismatches.length === 0;
  const refOk = refMismatches.length === 0;
  const ok = clientOk && refOk;

  const clientCauses = votes.filter((v) => v.attribution === "client");
  const refCauses = votes.filter((v) => v.attribution === "reference-server");
  const claims: OracleClaim[] = [
    {
      title: "SDK equals the independent oracle",
      ok: clientOk,
      detail: clientOk
        ? coveredSteps.length
          ? `${coveredSteps.length} covered operation${coveredSteps.length === 1 ? "" : "s"}, TypeScript, Python, and async Python matched the oracle`
          : "no covered operations"
        : clientCauses.map((v) => `${v.operationId}: ${v.cause}`).join("; "),
    },
    {
      title: "generated reference server equals the independent oracle",
      ok: refOk,
      detail: refOk
        ? coveredSteps.length
          ? `${coveredSteps.length} covered operation${coveredSteps.length === 1 ? "" : "s"} agreed with the oracle`
          : "no covered operations"
        : refCauses.map((v) => `${v.operationId}: ${v.cause}`).join("; "),
    },
  ];

  const lines = [
    "LOCKSTEP CHECK --against",
    "",
    "API",
    `${ir.name} ${ir.version}, ${ir.source.operationCount} operations`,
    `Oracle: ${oracleUrl}`,
    "",
    "Phase 1: coverage",
    `${coveredSteps.length} covered, ${gaps.length} emulator gap${gaps.length === 1 ? "" : "s"} (out of the vote, never red)`,
    ...gaps.map((gap) => `  - ${gap.operationId}: ${gap.status || "no response"}${gap.reason ? ` (${gap.reason})` : ""}`),
    "",
    "Phase 2: three-source vote (client, generated server, oracle; oracle wins ties)",
    ...claims.map((claim) => `${claim.ok ? "✓" : "✗"} ${claim.title}\n  ${claim.detail}`).flatMap((line) => line.split("\n")),
    ...(specFindings.length ? ["", "Spec vs oracle (informational)", ...specFindings.map((row) => `  - ${row}`)] : []),
    "",
    `Result: ${ok ? "PASS" : "FAIL"}`,
    "",
    "That is not a published-client audit. Use audit for that.",
  ];

  return {
    name: ir.name,
    version: ir.version,
    oracleUrl,
    operations: ir.source.operationCount,
    covered: coveredSteps.length,
    gaps,
    votes,
    specFindings,
    findings,
    ok,
    claims,
    lines,
  };
}

export function formatOracleCheck(report: OracleCheckReport): string {
  return `${report.lines.join("\n")}\n`;
}

/**
 * Drive the optional `emulate` peer (github.com/vercel-labs/emulate) for one service so
 * a user who has it installed gets one command. It is a peer, not a hard dependency: 14
 * services is heavy. Absent, this points the user back at --against.
 */
export async function withEmulator<T>(service: string, fn: (url: string) => Promise<T>): Promise<T> {
  const specifier = "emulate";
  const require = createRequire(import.meta.url);
  try {
    require.resolve(specifier);
  } catch {
    throw new Error(
      `--emulate needs the optional "emulate" package (github.com/vercel-labs/emulate), which is not installed. ` +
        `Install it as a peer, or run an oracle yourself and pass check --against <url>.`,
    );
  }
  const mod = (await import(specifier)) as {
    createEmulator?: (opts: { service: string }) => Promise<{ url: string; close?: () => Promise<void> }>;
    default?: { createEmulator?: (opts: { service: string }) => Promise<{ url: string; close?: () => Promise<void> }> };
  };
  const create = mod.createEmulator ?? mod.default?.createEmulator;
  if (typeof create !== "function") {
    throw new Error(`the installed "emulate" package has no createEmulator export; run your oracle and pass check --against <url>.`);
  }
  const emulator = await create({ service });
  try {
    return await fn(String(emulator.url));
  } finally {
    await emulator.close?.();
  }
}
