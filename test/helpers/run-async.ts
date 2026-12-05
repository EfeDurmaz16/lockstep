/**
 * A child process run that does not block the test worker. The pack tests run gofmt, go test, pyright and
 * pytest for a minute or more; a spawnSync that long starves vitest's worker RPC ("Timeout calling
 * onTaskUpdate") when several such files share one worker.
 */
import { execFile } from "node:child_process";

export interface RunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function runAsync(command: string, args: readonly string[], options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(command, [...args], { cwd: options.cwd, env: options.env ?? process.env, timeout: options.timeoutMs, maxBuffer: 64 << 20, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : error ? null : 0;
      resolve({ status: code, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}
