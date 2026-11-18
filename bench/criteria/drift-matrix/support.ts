// Drift-matrix inputs: an audit of the hand-written Harbor SDKs with reviewed or drafted adapters on
// the same scenarios, tamper copies of a generated kit, and the docs pages with plants.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunContext } from "../../core/criterion.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { harborApiScript, HARBOR_TOKEN, type HarborApiOptions } from "../check-engine/harbor-api.js";
import { criteriaFile, exitLine, harborSpec, parseJson, memoScope, runOnce } from "../check-engine/support.js";
import { FIXTURES, handSdks, materialize, reportFindings } from "../published-audit/support.js";

export interface HandAudit {
  dir: string;
  steps: EvidenceRef[];
  audit?: ToolResult;
  report?: unknown;
  findings: Array<Record<string, unknown>>;
  stopped?: string;
}

const audits = new Map<string, Promise<HandAudit>>();

/**
 * audit of harbor-node and harbor_py on the hand scenarios (scenarios.yaml of the fixtures), with the
 * reviewed adapters or with the adapters adapt drafts (no edit), against the independent Harbor API.
 */
export function handAudit(ctx: RunContext, adapters: "reviewed" | "drafted", api: HarborApiOptions = {}, tag = "clean"): Promise<HandAudit> {
  const key = `${memoScope(ctx)}\0${adapters}\0${JSON.stringify(api)}\0${tag}`;
  const hit = ctx.subject.kind === "tool" ? audits.get(key) : undefined;
  if (hit) return hit;
  const started = runHandAudit(ctx, adapters, api, tag);
  if (ctx.subject.kind === "tool") audits.set(key, started);
  return started;
}

async function runHandAudit(ctx: RunContext, adapters: "reviewed" | "drafted", api: HarborApiOptions, tag: string): Promise<HandAudit> {
  const dir = join(ctx.scratch, `hand-${adapters}-${tag}`);
  const out: HandAudit = { dir, steps: [], findings: [] };
  mkdirSync(join(dir, "spec"), { recursive: true });
  mkdirSync(join(dir, "scenarios"), { recursive: true });
  cpSync(harborSpec(ctx), join(dir, "spec", "openapi.yaml"));
  cpSync(criteriaFile(join(FIXTURES, "hand", "scenarios.yaml")), join(dir, "scenarios", "harbor.yaml"));
  const sdks = handSdks(dir, ["ts", "py"]);
  const step = async (label: string, name: string, args: string[], env?: Record<string, string>): Promise<ToolResult> => {
    const result = await runOnce(ctx, name, args, { cwd: dir, timeoutMs: 300_000, ...(env ? { env } : {}) });
    out.steps.push(exitLine(`${adapters} ${tag}: ${label}`, result));
    return result;
  };
  if (adapters === "reviewed") {
    materialize("hand/reviewed", join(dir, "reviewed"));
    const ts = join(dir, "reviewed", "typescript.ts");
    writeFileSync(ts, readFileSync(ts, "utf8").replace("__HARBOR_NODE__", join(sdks.ts, "index.js")));
    writeFileSync(
      join(dir, "lockstep.yaml"),
      [
        'name: "Harbor"',
        "mode: live",
        "includeGenerated: false",
        "api:",
        "  spec: ./spec/openapi.yaml",
        "  tokenEnv: LOCKSTEP_TOKEN",
        "scenarios: ./scenarios/harbor.yaml",
        "clients:",
        "  - id: hand-ts",
        '    label: harbor-node 2.3.1 (hand-written)',
        "    language: ts",
        "    path: ./reviewed/typescript.ts",
        "    className: HarborNodeAdapter",
        "    kind: published",
        '    version: "2.3.1"',
        "    provenance:",
        "      ecosystem: local",
        "      artifact: ./sdks/harbor-node",
        "  - id: hand-py",
        '    label: harbor_py 1.4.0 (hand-written)',
        "    language: py",
        "    path: ./reviewed/python.py",
        "    className: HarborPyAdapter",
        "    kind: published",
        '    version: "1.4.0"',
        "    provenance:",
        "      ecosystem: local",
        "      artifact: ./sdks",
        "",
      ].join("\n"),
    );
  } else {
    await step("init", "init", []);
    await step("adapt harbor-node --from-dir", "adapt", ["harbor-node", "--from-dir", sdks.ts, "--language", "ts"]);
    await step("adapt harbor_py --from-dir", "adapt", ["harbor_py", "--from-dir", sdks.py, "--language", "py"]);
    const config = join(dir, "lockstep.yaml");
    if (existsSync(config)) {
      // Same scenarios as the reviewed run, so only the adapters differ; init writes no audit mode.
      const text = readFileSync(config, "utf8").replace(/^scenarios:.*$/m, "scenarios: ./scenarios/harbor.yaml");
      writeFileSync(config, /^mode:/m.test(text) ? text : `${text.trimEnd()}\nmode: live\n`);
    }
  }
  const server = await ctx.server();
  server.reset();
  server.load(harborApiScript(api));
  out.audit = await step("audit --base-url <independent Harbor>", "audit", ["--base-url", server.url], { LOCKSTEP_TOKEN: HARBOR_TOKEN });
  const reportPath = ctx.subject.kind === "fixture" ? join(ctx.subject.root, `report-${adapters}-${tag}.json`) : join(dir, "lockstep-audit", "report.json");
  if (existsSync(reportPath)) out.report = parseJson(readFileSync(reportPath, "utf8"));
  out.findings = reportFindings(out.report);
  if (out.audit.exit === 2) out.stopped = `audit could not judge (exit 2): ${out.audit.stdout.trim().split("\n").at(-1)?.slice(0, 140) ?? ""}`;
  return out;
}

/** One finding's identity across adapter sets: language, operation and what differed. */
export function findingKey(finding: Record<string, unknown>): string {
  const client = String(finding.client ?? finding.clientId ?? "");
  const lang = /py/i.test(client) ? "py" : /node|ts/i.test(client) ? "ts" : client;
  const difference = (finding.difference as { kind?: string; path?: string } | undefined) ?? {};
  return `${lang}:${String(finding.operationId ?? "")}:${difference.kind ?? String(finding.class ?? "")}:${difference.path ?? ""}`;
}
