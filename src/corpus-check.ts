import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface CorpusCheckResult {
  name: string;
  ok: boolean;
  claims: { id: string; title: string; ok: boolean; detail: string }[];
  durationMs: number;
  /** Set when the child never produced a verdict: crash, timeout, or unparseable output. */
  error?: string;
}

export interface CorpusCheckReport {
  results: CorpusCheckResult[];
  missing: string[];
  attempted: number;
  clean: number;
  /** Failing claim title -> spec count, worst first. */
  claimFailures: { title: string; count: number }[];
}

export interface CorpusCheckOptions {
  jobs?: number;
  timeoutMs?: number;
  /** Substring filter on spec names. */
  only?: string;
  /** Override the spawned CLI entry, used by tests. */
  cliPath?: string;
}

/** Each spec runs `lockstep check --json` in its own child process: a
 *  pathological spec can crash, hang, or leak without taking the sweep down. */
function checkOne(name: string, file: string, cliPath: string, timeoutMs: number): Promise<CorpusCheckResult> {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(process.execPath, [cliPath, "check", file, "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: "true" },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString(); });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      if (signal) {
        done({ name, ok: false, claims: [], durationMs, error: `killed after ${Math.round(timeoutMs / 1000)}s` });
        return;
      }
      const newline = out.lastIndexOf("\n{");
      const jsonStart = out.startsWith("{") ? 0 : newline >= 0 ? newline + 1 : -1;
      if (jsonStart < 0) {
        const tail = (err || out).trim().split("\n").slice(-3).join(" ");
        done({ name, ok: false, claims: [], durationMs, error: tail || `exited ${code} with no verdict` });
        return;
      }
      try {
        const parsed = JSON.parse(out.slice(jsonStart)) as { ok: boolean; claims: CorpusCheckResult["claims"] };
        done({ name, ok: parsed.ok, claims: parsed.claims ?? [], durationMs });
      } catch {
        done({ name, ok: false, claims: [], durationMs, error: "unparseable check output" });
      }
    });
  });
}

/** Run the four-claims check across every manifest spec present on disk.
 *  Specs still awaiting `corpus:fetch` are reported as missing, not failed. */
export async function checkCorpusManifest(manifestPath: string, options: CorpusCheckOptions = {}): Promise<CorpusCheckReport> {
  const manifest = JSON.parse(readFileSync(resolve(manifestPath), "utf8")) as {
    specs: { name: string; file: string }[];
  };
  const cliPath = options.cliPath ?? join(fileURLToPath(new URL(".", import.meta.url)), "cli.js");
  const jobs = Number.isFinite(options.jobs) && (options.jobs as number) >= 1 ? Math.floor(options.jobs as number) : 4;
  const timeoutMs = Number.isFinite(options.timeoutMs) && (options.timeoutMs as number) > 0 ? (options.timeoutMs as number) : 600_000;
  const queue = manifest.specs.filter((spec) => !options.only || spec.name.includes(options.only));
  const missing: string[] = [];
  const runnable = queue.filter((spec) => {
    if (existsSync(resolve(spec.file))) return true;
    missing.push(spec.name);
    return false;
  });
  const results: CorpusCheckResult[] = [];
  let next = 0;
  const worker = async () => {
    for (;;) {
      const spec = runnable[next];
      next += 1;
      if (!spec) return;
      const result = await checkOne(spec.name, resolve(spec.file), cliPath, timeoutMs);
      results.push(result);
      process.stderr.write(`${result.ok ? "ok  " : "FAIL"} ${spec.name} (${Math.round(result.durationMs / 1000)}s)\n`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, runnable.length) }, worker));
  const clean = results.filter((row) => row.ok).length;
  const failCounts = new Map<string, number>();
  for (const row of results) {
    if (row.error) failCounts.set("no verdict", (failCounts.get("no verdict") ?? 0) + 1);
    for (const claim of row.claims) {
      if (!claim.ok) failCounts.set(claim.title, (failCounts.get(claim.title) ?? 0) + 1);
    }
  }
  const claimFailures = [...failCounts.entries()]
    .map(([title, count]) => ({ title, count }))
    .sort((a, b) => b.count - a.count);
  return { results, missing, attempted: results.length, clean, claimFailures };
}

export function formatCorpusCheck(report: CorpusCheckReport): string {
  const lines = [
    "CORPUS CHECK",
    `  attempted ${report.attempted}  clean ${report.clean}  missing ${report.missing.length}`,
  ];
  for (const failure of report.claimFailures) lines.push(`  ✗ ${failure.title}: ${failure.count} specs`);
  for (const row of report.results.filter((r) => !r.ok)) {
    const cause = row.error ?? row.claims.find((c) => !c.ok)?.detail.split("\n")[0] ?? "?";
    lines.push(`  FAIL ${row.name}: ${cause}`);
  }
  return `${lines.join("\n")}\n`;
}
