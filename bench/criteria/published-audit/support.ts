// The hand-written Harbor SDK fixtures and the zero-hand-input audit flow (init, adapt, propose,
// audit against a live base URL) that published-audit and drift-matrix criteria share.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Exchange } from "../../../src/wirekit/index.js";
import type { RunContext } from "../../core/criterion.js";
import { listFiles } from "../../core/paths.js";
import type { ToolResult } from "../../core/tools.js";
import type { EvidenceRef } from "../../core/types.js";
import { harborApiScript, HARBOR_TOKEN, type HarborApiOptions } from "../check-engine/harbor-api.js";
import { criteriaFile, exitLine, harborSpec, parseJson, memoScope, runOnce } from "../check-engine/support.js";

export const FIXTURES = "published-audit/fixtures";

/** Copy a fixture dir to dest, writing *.txt files under their real names (dest is returned). */
export function materialize(relative: string, dest: string): string {
  const source = criteriaFile(join(FIXTURES, relative));
  mkdirSync(dest, { recursive: true });
  cpSync(source, dest, { recursive: true });
  for (const file of listFiles(dest)) if (file.endsWith(".txt")) renameSync(join(dest, file), join(dest, file.slice(0, -".txt".length)));
  return dest;
}

export type HandSdk = "ts" | "py" | "opaque";
const SDK_DIRS: Record<HandSdk, { dir: string; name: string; language: string }> = {
  ts: { dir: "hand/ts/harbor-node", name: "harbor-node", language: "ts" },
  py: { dir: "hand/py/harbor_py", name: "harbor_py", language: "py" },
  opaque: { dir: "hand/opaque/harbor-opaque", name: "harbor-opaque", language: "ts" },
};

/** Put the hand SDKs under <dir>/sdks/<name> and return their paths. */
export function handSdks(dir: string, which: readonly HandSdk[]): Record<HandSdk, string> {
  const out = {} as Record<HandSdk, string>;
  for (const sdk of which) out[sdk] = materialize(SDK_DIRS[sdk].dir, join(dir, "sdks", SDK_DIRS[sdk].name));
  return out;
}

export interface AuditFlow {
  dir: string;
  steps: EvidenceRef[];
  adapt: Partial<Record<HandSdk, ToolResult>>;
  audit?: ToolResult;
  /** Every request the audit sent to the base URL. */
  exchanges: Exchange[];
  /** lockstep-audit/report.json, parsed. */
  report?: unknown;
  /** The config edit the flow needed (init did not write it). */
  editedConfig: boolean;
  stopped?: string;
}

const flows = new Map<string, Promise<AuditFlow>>();

/**
 * init with the Harbor spec, adapt each hand SDK from its dir with no edit, propose scenarios, then
 * audit --base-url against the independent Harbor API on the recording server. When audit refuses
 * because init wrote no mode, `mode: live` is added (the one line the docs say init writes) and
 * the flow notes it.
 */
export function auditFlow(ctx: RunContext, sdks: readonly HandSdk[], api: HarborApiOptions = {}, tag = "default"): Promise<AuditFlow> {
  const key = `${memoScope(ctx)}\0${sdks.join(",")}\0${JSON.stringify(api)}\0${tag}`;
  const hit = ctx.subject.kind === "tool" ? flows.get(key) : undefined;
  if (hit) return hit;
  const started = runAuditFlow(ctx, sdks, api, tag);
  if (ctx.subject.kind === "tool") flows.set(key, started);
  return started;
}

async function runAuditFlow(ctx: RunContext, sdks: readonly HandSdk[], api: HarborApiOptions, tag: string): Promise<AuditFlow> {
  const dir = join(ctx.scratch, `audit-${tag}`);
  mkdirSync(join(dir, "spec"), { recursive: true });
  cpSync(harborSpec(ctx), join(dir, "spec", "openapi.yaml"));
  const paths = handSdks(dir, sdks);
  const flow: AuditFlow = { dir, steps: [], adapt: {}, exchanges: [], editedConfig: false };
  const step = async (label: string, name: string, args: string[], env?: Record<string, string>): Promise<ToolResult> => {
    const result = await runOnce(ctx, name, args, { cwd: dir, timeoutMs: 300_000, ...(env ? { env } : {}) });
    flow.steps.push(exitLine(label, result));
    return result;
  };
  const init = await step("init", "init", []);
  if (init.exit !== 0 && ctx.subject.kind !== "fixture") return { ...flow, stopped: `init exits ${init.exit}` };
  for (const sdk of sdks) flow.adapt[sdk] = await step(`adapt ${SDK_DIRS[sdk].name} --from-dir`, "adapt", [SDK_DIRS[sdk].name, "--from-dir", paths[sdk], "--language", SDK_DIRS[sdk].language]);
  await step("propose", "propose", ["--out", "scenarios/proposed.yaml"]);
  const server = await ctx.server();
  server.reset();
  server.load(harborApiScript(api));
  const env = { LOCKSTEP_TOKEN: HARBOR_TOKEN };
  let audit = await step("audit --base-url <independent Harbor>", "audit", ["--base-url", server.url], env);
  if (audit.exit === 2 && /no audit mode|mode: live/i.test(`${audit.stdout}${audit.stderr}`) && existsSync(join(dir, "lockstep.yaml"))) {
    writeFileSync(join(dir, "lockstep.yaml"), `${readFileSync(join(dir, "lockstep.yaml"), "utf8").trimEnd()}\nmode: live\n`);
    flow.editedConfig = true;
    server.reset();
    server.load(harborApiScript(api));
    audit = await step("audit --base-url, after adding mode: live", "audit", ["--base-url", server.url], env);
  }
  flow.audit = audit;
  flow.exchanges = ctx.subject.kind === "fixture" ? cannedExchanges(ctx.subject.root) : server.exchanges();
  const reportPath = ctx.subject.kind === "fixture" ? join(ctx.subject.root, "report.json") : findReport(dir);
  if (reportPath && existsSync(reportPath)) flow.report = parseJson(readFileSync(reportPath, "utf8"));
  return flow;
}

/** A fixture's recorded methods (exchanges.json, a list of "METHOD /path" or "METHOD") as exchanges. */
function cannedExchanges(root: string): Exchange[] {
  const path = join(root, "exchanges.json");
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, "utf8")) as string[]).map((line) => {
    const [method, path_ = "/"] = line.split(" ");
    return { request: { method: method!, path: path_, query: "", headers: [], bodyBytes: 0 } } as unknown as Exchange;
  });
}

function findReport(dir: string): string | undefined {
  for (const name of ["lockstep-audit", "audit-out"]) if (existsSync(join(dir, name, "report.json"))) return join(dir, name, "report.json");
  const any = readdirSync(dir).find((name) => existsSync(join(dir, name, "report.json")));
  return any ? join(dir, any, "report.json") : undefined;
}

/** The findings list of an audit report.json, whatever the shape (findings[] at the top or per API). */
export function reportFindings(report: unknown): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const walk = (value: unknown, depth: number): void => {
    if (!value || typeof value !== "object" || depth > 4) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    const row = value as Record<string, unknown>;
    if (Array.isArray(row.findings)) for (const finding of row.findings) if (finding && typeof finding === "object") out.push(finding as Record<string, unknown>);
    for (const [key, child] of Object.entries(row)) if (key !== "findings" && typeof child === "object") walk(child, depth + 1);
  };
  walk(report, 0);
  return out;
}

export function severityOf(finding: Record<string, unknown>): string {
  return String(finding.severity ?? finding.level ?? "").toLowerCase();
}
export function textOf(finding: Record<string, unknown>): string {
  return JSON.stringify(finding);
}
