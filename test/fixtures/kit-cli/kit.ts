// Kits for the kit CLI tests: a spec generated with the standard command tree (design-pr7 5.5), written to a temp directory, and a runner that spawns the kit's bin/<cli>.mjs
// against wirekit's recording server (a real socket; nothing is mocked).
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CliConfig } from "../../../src/client/plan.js";
import { graphOfView, legacyApi } from "../../../src/graph/legacy.js";
import { generateKit, kitFiles } from "../../../src/kit/generate.js";
import { inputsOf } from "../../../src/kit/inputs.js";
import type { IdentityRow } from "../../../src/kit-runtime/core/row.js";
import type { Exchange } from "../../../src/wirekit/exchange.js";
import type { RecordingServer } from "../../../src/wirekit/server.js";
import type { Script } from "../../../src/wirekit/script.js";
import { writeGenerated } from "../../../src/write.js";

export interface ContractKit {
  dir: string;
  identity: IdentityRow;
  bin: string;
  cleanup(): void;
}

/** The kit of `spec`, written to a temp directory; `cli` is lockstep.yaml `cli:`. */
export function writeContractKit(spec: string, cli?: CliConfig): ContractKit {
  const file = resolve(spec);
  const text = readFileSync(file, "utf8");
  const base = inputsOf({}, { cwd: resolve("."), project: null, specOverride: file, specText: text });
  const inputs = cli ? { ...base, client: { ...base.client, cli } } : base;
  const view = legacyApi(file, { text });
  const dir = mkdtempSync(join(tmpdir(), "kit-cli-"));
  writeGenerated(dir, kitFiles(generateKit(graphOfView(view), inputs, { view })));
  const identity = (JSON.parse(readFileSync(join(dir, "agent/table/index.json"), "utf8")) as { identity: IdentityRow }).identity;
  return { dir, identity, bin: join(dir, "bin", `${identity.bins.cli}.mjs`), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface CliRun {
  exit: number | null;
  stdout: string;
  stderr: string;
  requests: Exchange[];
  /** stdout as it arrived, chunk by chunk, with the time since the spawn. */
  chunks: Array<{ ms: number; text: string }>;
}

export interface RunOptions {
  script?: Script;
  /** Replaces the base URL variable (default: the recording server); null leaves it unset. */
  baseUrl?: string | null;
  /** The credential variable; null leaves it unset (default "sk_test_cli_0001"). */
  credential?: string | null;
  env?: Record<string, string>;
  home?: string;
  stdin?: string;
  /** The working directory of the CLI (default: this process's). */
  cwd?: string;
  /** Called on each stdout chunk. */
  onStdout?(text: string): void;
  timeoutMs?: number;
}

/** Runs the kit's CLI once with stdin, stdout and stderr as pipes (not a terminal), and the requests it sent. */
export async function runCli(kit: ContractKit, server: RecordingServer, argv: readonly string[], options: RunOptions = {}): Promise<CliRun> {
  server.reset();
  if (options.script) server.load(options.script);
  const home = options.home ?? mkdtempSync(join(tmpdir(), "kit-cli-home-"));
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    ...(options.baseUrl === null ? {} : { [kit.identity.baseUrlEnv]: options.baseUrl ?? server.url }),
    ...(options.credential === null ? {} : { [kit.identity.credentialEnv]: options.credential ?? "sk_test_cli_0001" }),
    ...options.env,
  };
  const started = performance.now();
  const child = spawn(process.execPath, [kit.bin, ...argv], { env, stdio: ["pipe", "pipe", "pipe"], ...(options.cwd ? { cwd: options.cwd } : {}) });
  const chunks: CliRun["chunks"] = [];
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    stdout += text;
    chunks.push({ ms: performance.now() - started, text });
    options.onStdout?.(text);
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
  child.stdin.end(options.stdin ?? "");
  const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 15_000);
  const exit = await new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  clearTimeout(timer);
  if (!options.home) rmSync(home, { recursive: true, force: true });
  return { exit, stdout, stderr, requests: server.exchanges(), chunks };
}

/** The last JSON object line of stderr: the error document. */
export function errorDoc(stderr: string): Record<string, unknown> | undefined {
  for (const line of stderr.trim().split("\n").reverse()) {
    try {
      const value = JSON.parse(line) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
  }
  return undefined;
}
