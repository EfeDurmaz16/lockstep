import { constants, getPriority } from "node:os";
import { describe, expect, it } from "vitest";
import { buildEnvView } from "../src/runtime/env.js";
import { createSpawner } from "../src/runtime/spawn.js";

const NODE = process.execPath;
const baseEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: "C" };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

describe("runtime spawner on real processes", () => {
  it("kills a sleeping child and its grandchild at the timeout", async () => {
    const spawner = createSpawner(buildEnvView({ processEnv: baseEnv }));
    const script = [
      "const { spawn } = require('node:child_process');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "process.stdout.write(String(grandchild.pid) + '\\n');",
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const result = await spawner.run(NODE, ["-e", script], { cwd: process.cwd(), timeoutMs: 1_000 });
    expect(result.timedOut).toBe(true);
    expect(result.signal).toBe("SIGKILL");
    expect(result.ms).toBeLessThan(5_000);
    const grandchild = Number(result.stdout.trim());
    expect(grandchild).toBeGreaterThan(0);
    expect(await until(() => !alive(grandchild), 2_000)).toBe(true);
  });

  it("kills a child whose output passes the cap and keeps only the cap", async () => {
    const spawner = createSpawner(buildEnvView({ processEnv: baseEnv }));
    const result = await spawner.run(NODE, ["-e", "const s = 'x'.repeat(65536); const pump = () => { while (process.stdout.write(s)); process.stdout.once('drain', pump); }; pump();"], { cwd: process.cwd(), timeoutMs: 10_000, outputCapBytes: 1024 * 1024 });
    expect(result.outputCapped).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.stdout.length).toBe(1024 * 1024);
    expect(result.stdoutBytes.byteLength).toBe(1024 * 1024);
    expect(result.signal).toBe("SIGKILL");
  });

  it("starts a child without NODE_OPTIONS even when the parent environment had it", async () => {
    const view = buildEnvView({ processEnv: { ...baseEnv, NODE_OPTIONS: "--require /nonexistent/lockstep-canary.js", SECRET_THING: "s" } });
    const spawner = createSpawner(view);
    const result = await spawner.run("node", ["-e", "process.stdout.write(JSON.stringify(Object.keys(process.env).sort()))"], { cwd: process.cwd(), timeoutMs: 10_000 });
    expect(result.exit).toBe(0);
    const names = JSON.parse(result.stdout) as string[];
    expect(names).not.toContain("NODE_OPTIONS");
    expect(names).not.toContain("SECRET_THING");
    for (const name of names) expect(["PATH", "HOME", "TMPDIR", "LANG"].includes(name) || name.startsWith("LC_") || name === "__CF_USER_TEXT_ENCODING").toBe(true);
  });

  it("passes stdin and extra env, reports the exit code, and refuses shell text", async () => {
    const spawner = createSpawner(buildEnvView({ processEnv: baseEnv }));
    const echoed = await spawner.run(NODE, ["-e", "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{process.stdout.write(s.toUpperCase()+process.env.EXTRA);process.exit(3)})"], {
      cwd: process.cwd(),
      timeoutMs: 10_000,
      stdin: "hello ",
      env: { EXTRA: "!" },
    });
    expect(echoed.stdout).toBe("HELLO !");
    expect(echoed.exit).toBe(3);
    expect(() => spawner.which("git status")).toThrow(/refused/);
    expect(() => spawner.which("sh;rm")).toThrow(/refused/);
    expect(() => spawner.which("./relative")).toThrow(/refused/);
    expect(spawner.which("definitely-not-a-program-lockstep")).toBeUndefined();
    await expect(spawner.run("definitely-not-a-program-lockstep", [], { cwd: process.cwd(), timeoutMs: 1_000 })).rejects.toThrow(/not found/);
    expect(spawner.which("node")).toMatch(/\/node$/);
  });

  it("kills the group when the caller aborts", async () => {
    const spawner = createSpawner(buildEnvView({ processEnv: baseEnv }));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const result = await spawner.run(NODE, ["-e", "setInterval(() => {}, 1000)"], { cwd: process.cwd(), timeoutMs: 10_000, signal: controller.signal });
    expect(result.aborted).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.ms).toBeLessThan(5_000);
  });

  it("runs a child, and the processes it starts, below normal CPU priority when asked", async () => {
    const spawner = createSpawner(buildEnvView({ processEnv: baseEnv }));
    // The child reports its priority and its own child's, as the go command's compiles and links would run.
    const script = [
      "const { execFileSync } = require('node:child_process');",
      "const os = require('node:os');",
      "const grandchild = execFileSync(process.execPath, ['-e', 'process.stdout.write(String(require(\"node:os\").getPriority()))'], { encoding: 'utf8' });",
      "process.stdout.write(JSON.stringify([os.getPriority(), Number(grandchild)]));",
    ].join("\n");
    const own = getPriority();
    const low = await spawner.run(NODE, ["-e", script], { cwd: process.cwd(), timeoutMs: 10_000, lowPriority: true });
    expect(low.exit).toBe(0);
    const below = Math.max(own, constants.priority.PRIORITY_BELOW_NORMAL);
    expect(JSON.parse(low.stdout)).toEqual([below, below]);
    const normal = await spawner.run(NODE, ["-e", script], { cwd: process.cwd(), timeoutMs: 10_000 });
    expect(JSON.parse(normal.stdout)).toEqual([own, own]);
  });
});
