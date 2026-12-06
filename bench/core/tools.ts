// ToolRunner: run a Lockstep command of the build under test as a real child process, or replay
// canned output for a fixture subject. Findings go through the kernel's legacy adapters; the fleet view goes
// through bench's own adapter (truth/tools/fleet-json.ts), which also reads the PR 10 view's kernel findings.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding, Tool } from "../../src/findings/index.js";
import { fromAuditJson, fromCheckJson, fromDocsCheckJson, fromImpactJson, fromTrustJson, fromVerifyJson } from "../../src/findings/legacy/index.js";
import { fromFleetJson } from "../truth/tools/fleet-json.js";
import { runProcess } from "./proc.js";

export interface ToolResult {
  exit: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  rssMb?: number;
  timedOut: boolean;
  /** stdout parsed as JSON; throws when it is not JSON. */
  json(): unknown;
}
export interface ToolRunOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  stdin?: string;
  measureRss?: boolean;
}
export interface ToolRunner {
  /** Runs `node <lockstepCli> <name> <args>` with an allowlisted env; for a fixture subject, replays <root>/tool/<name>.json. */
  run(name: string, args: string[], options?: ToolRunOptions): Promise<ToolResult>;
  findings(tool: Tool, result: ToolResult): Finding[];
}

function toolResult(raw: { exit: number | null; stdout: string; stderr: string; ms: number; timedOut: boolean; rssMb?: number }): ToolResult {
  return {
    ...raw,
    json() {
      return JSON.parse(raw.stdout) as unknown;
    },
  };
}

const ADAPTERS: Partial<Record<Tool, (json: unknown) => Finding[]>> = {
  audit: fromAuditJson,
  check: fromCheckJson,
  fleet: fromFleetJson,
  "docs-check": fromDocsCheckJson,
  diff: fromImpactJson,
  "pr-check": fromImpactJson,
  trust: fromTrustJson,
  verify: fromVerifyJson,
};

function findingsOf(tool: Tool, result: ToolResult): Finding[] {
  const adapter = ADAPTERS[tool];
  if (!adapter) throw new Error(`bench: ${tool} has no JSON finding form`);
  return adapter(result.json());
}

/** A runner over a real build: `node <cli> ...`. The child gets the allowlisted env plus `env`. */
export function cliToolRunner(lockstepCli: string, defaults: { cwd?: string } = {}): ToolRunner {
  return {
    async run(name, args, options = {}) {
      const result = await runProcess(process.execPath, [lockstepCli, name, ...args], {
        cwd: options.cwd ?? defaults.cwd,
        env: options.env,
        timeoutMs: options.timeoutMs ?? 120_000,
        stdin: options.stdin,
        measureRss: options.measureRss,
      });
      return toolResult({ exit: result.exit, stdout: result.stdout, stderr: result.stderr, ms: result.ms, timedOut: result.timedOut, ...(result.rssMb !== undefined ? { rssMb: result.rssMb } : {}) });
    },
    findings: findingsOf,
  };
}

/** Canned output: <dir>/tool/<name>.json = { exit, stdout, stderr }. A name with no file exits 2 with "unknown command". */
export function cannedToolRunner(dir: string): ToolRunner {
  return {
    async run(name) {
      const path = join(dir, "tool", `${name}.json`);
      if (!existsSync(path)) return toolResult({ exit: 2, stdout: "", stderr: `unknown command ${name}\n`, ms: 0, timedOut: false });
      const canned = JSON.parse(readFileSync(path, "utf8")) as { exit?: number | null; stdout?: string; stderr?: string };
      return toolResult({ exit: "exit" in canned ? (canned.exit ?? null) : 0, stdout: canned.stdout ?? "", stderr: canned.stderr ?? "", ms: 0, timedOut: false });
    },
    findings: findingsOf,
  };
}

/** A runner for a subject with no build (an exemplar): every command is absent. */
export const NO_TOOL: ToolRunner = {
  async run(name) {
    return toolResult({ exit: 2, stdout: "", stderr: `no lockstep build for this subject (${name})\n`, ms: 0, timedOut: false });
  },
  findings: findingsOf,
};
