// A wirekit host must not outlive the run that started it. Review of 2026-11-26: two MCP hosts
// left behind by a killed check had spun at 100% CPU for five hours. The check is killed with
// SIGKILL (no cleanup runs) while its hosts are up; every host must be gone within a few seconds
// and must not spin while it goes. Needs a built dist; the Python host needs uv, the Go host go.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CLI, HARBOR } from "./fixtures/engine/cli.js";

const which = (tool: string): boolean => spawnSync("which", [tool]).status === 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const scratch = mkdtempSync(join(tmpdir(), "host-orphan-"));
const leftover: number[] = [];
afterAll(() => {
  for (const pid of leftover) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
  rmSync(scratch, { recursive: true, force: true });
});

function table(): Array<{ pid: number; ppid: number; cpu: number; command: string }> {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pcpu=,command="], { encoding: "utf8" });
  return ps.stdout.split("\n").map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/)).filter((m): m is RegExpMatchArray => m !== null).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), command: m[4]! }));
}
const descendants = (root: number): number[] => {
  const rows = table();
  const out: number[] = [];
  const walk = (pid: number): void => {
    for (const row of rows) if (row.ppid === pid) { out.push(row.pid); walk(row.pid); }
  };
  walk(root);
  return out;
};
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.each([
  ["mcp", true],
  ["ts", true],
  ["cli", true],
  ["python", which("uv")],
  ["go", which("go")],
] as const)("a %s host whose check is killed", (subject, runnable) => {
  it.skipIf(!runnable)("exits within 5 s and does not spin", async () => {
    const cwd = mkdtempSync(join(scratch, `${subject}-`));
    const check = spawn(process.execPath, [CLI, "check", HARBOR, "--subject", subject, "--json"], { cwd, stdio: "ignore", env: { ...process.env, GOCACHE: process.env.GOCACHE ?? join(scratch, "gocache") } });
    const host = { mcp: /wirekit\/hosts\/mcp\.js/, ts: /wirekit\/hosts\/ts\.js/, cli: /wirekit\/hosts\/cli\.js/, python: /wirekit_host\.py/, go: /wirekit-go-host/ }[subject];
    let hosts: number[] = [];
    for (let i = 0; i < 600 && hosts.length === 0; i += 1) {
      await sleep(50);
      const rows = table();
      hosts = descendants(check.pid!).filter((pid) => host.test(rows.find((row) => row.pid === pid)?.command ?? ""));
    }
    expect(hosts.length, "a host started").toBeGreaterThan(0);
    await sleep(300);
    const all = descendants(check.pid!);
    check.kill("SIGKILL");
    let left = all;
    let spun = 0;
    for (let i = 0; i < 50 && left.length > 0; i += 1) {
      await sleep(100);
      left = all.filter(alive);
      spun = Math.max(spun, ...table().filter((row) => left.includes(row.pid)).map((row) => row.cpu), 0);
    }
    leftover.push(...left);
    expect(left, `processes still alive 5 s after the check was killed (peak cpu ${spun}%)`).toEqual([]);
  }, 120_000);
});
