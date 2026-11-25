/**
 * The Go half of generate's own gate: gofmt -l, go vet, go build and go test
 * on the emitted module. A buyer's CI runs the same commands on day one; a
 * generator whose output fails them is disqualified on sight.
 *
 * No network: GOPROXY=off and GOTOOLCHAIN=local, because the module depends on
 * the standard library only. A machine without Go skips the gate and says so;
 * it never reports a pass it did not run.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

export interface GoGateStep {
  name: "gofmt" | "vet" | "build" | "test";
  ok: boolean;
  detail: string;
}

export type GoGateResult =
  | { status: "skipped"; reason: string }
  | { status: "clean" | "failed"; version: string; steps: GoGateStep[] };

/** Environment for every Go command Lockstep runs: offline, local toolchain, no workspace. */
export function goEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    // A soft heap limit for the toolchain, unless the caller's environment sets one: compiling Stripe's Go
    // module peaks at 2.8 GB with the default collector and at 2.1 GB with this, about 5 s slower; a small
    // module never reaches it.
    GOMEMLIMIT: "2GiB",
    ...process.env,
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    GOWORK: "off",
    GOSUMDB: "off",
    GOFLAGS: "-mod=mod",
    CGO_ENABLED: "0",
    ...extra,
  };
}

let toolchain: { version: string } | null | undefined;

/** `go version` once per process; null when Go is not installed. */
export function goToolchain(): { version: string } | null {
  if (toolchain !== undefined) return toolchain;
  const probe = spawnSync("go", ["version"], { env: goEnv(), encoding: "utf8" });
  toolchain = probe.status === 0 ? { version: (/go\d+(?:\.\d+)*/.exec(probe.stdout)?.[0] ?? probe.stdout.trim()) } : null;
  return toolchain;
}

function firstLines(text: string, count = 6): string {
  return text.split("\n").map((line) => line.trimEnd()).filter(Boolean).slice(0, count).join("\n");
}

/** What one gate command answered: its exit status (null when it was killed or never started) and its output. */
interface GoRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

type GoCommand = { name: GoGateStep["name"]; command: string; args: string[] };

function gateCommands(options: { test?: boolean }): GoCommand[] {
  return [
    { name: "gofmt", command: "gofmt", args: ["-l", "."] },
    { name: "vet", command: "go", args: ["vet", "./..."] },
    { name: "build", command: "go", args: ["build", "./..."] },
    ...(options.test === false ? [] : [{ name: "test" as const, command: "go", args: ["test", "-count=1", "./..."] }]),
  ];
}

const GATE_TIMEOUT_MS = 180_000;

/** The step a command's answer is. A red build ends the gate: nothing after it is read. */
function gateStep(name: GoGateStep["name"], result: GoRun): GoGateStep {
  if (name === "gofmt") {
    const unformatted = result.stdout.trim();
    return {
      name,
      ok: result.status === 0 && !unformatted,
      detail: result.status !== 0 ? firstLines(result.stderr) : unformatted ? `not gofmt clean: ${unformatted.split("\n").join(", ")}` : "clean",
    };
  }
  const ok = result.status === 0;
  return { name, ok, detail: ok ? "clean" : firstLines(`${result.stdout}\n${result.stderr}`) || `exit ${result.status}` };
}

function gateResult(version: string, steps: GoGateStep[]): GoGateResult {
  return { status: steps.every((step) => step.ok) ? "clean" : "failed", version, steps };
}

/** Why the gate cannot run on `moduleDir`, or the toolchain it runs with. */
function gateToolchain(moduleDir: string): { skipped: GoGateResult } | { version: string } {
  if (!existsSync(join(moduleDir, "go.mod"))) return { skipped: { status: "skipped", reason: `no go.mod in ${moduleDir}` } };
  const go = goToolchain();
  return go ?? { skipped: { status: "skipped", reason: "no go toolchain on PATH" } };
}

/** Run the gate on a written module directory (the kit's `go/`). */
export function runGoGate(moduleDir: string, options: { test?: boolean } = {}): GoGateResult {
  const go = gateToolchain(moduleDir);
  if ("skipped" in go) return go.skipped;
  const env = goEnv();
  const steps: GoGateStep[] = [];
  for (const { name, command, args } of gateCommands(options)) {
    const result = spawnSync(command, args, { cwd: moduleDir, env, encoding: "utf8", timeout: GATE_TIMEOUT_MS });
    const step = gateStep(name, result);
    steps.push(step);
    if (!step.ok && name !== "gofmt" && name !== "vet") break;
  }
  return gateResult(go.version, steps);
}

/**
 * Go source a module may hold and still be gated beside other work. A kit's module is its client, its models
 * and their tests: 100 KB for a small API, 19 MB for Stripe, whose compile holds 2 GB. Under this size a
 * command of the gate holds a few hundred megabytes.
 */
export const CONCURRENT_GATE_BYTES = 1024 * 1024;

function goSourceBytes(moduleDir: string): number {
  let bytes = 0;
  for (const entry of readdirSync(moduleDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".go")) bytes += statSync(join(entry.parentPath, entry.name)).size;
  }
  return bytes;
}

/** A gate that was begun and is read later. */
export interface PendingGoGate {
  /** The gate's result: what runGoGate gives for the same module. */
  finish(): Promise<GoGateResult>;
}

/**
 * The gate's commands, run one after another on a thread of their own. Plain JavaScript given to the worker as
 * text, so it needs no file beside this one. It stops where runGoGate stops: after a command other than gofmt
 * and vet that did not exit 0.
 */
const GATE_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { spawnSync } = require("node:child_process");
const runs = [];
for (const { name, command, args } of workerData.commands) {
  const run = spawnSync(command, args, { cwd: workerData.cwd, env: workerData.env, encoding: "utf8", timeout: workerData.timeout });
  runs.push({ status: run.status, stdout: run.stdout || "", stderr: run.stderr || (run.error ? run.error.message : "") });
  if (run.status !== 0 && name !== "gofmt" && name !== "vet") break;
}
parentPort.postMessage(runs);
`;

/**
 * runGoGate, begun now and read later, so the caller can do other work in between: `generate` typechecks the
 * kit on this thread while the Go toolchain runs, which took the gate's 0.85 s out of a 1.9 s run on petstore.
 * The commands run in the order and with the stops runGoGate has, on a worker thread: the caller's work does
 * not return to the event loop, so a chain of child processes started from this thread would wait for it
 * after the first one. The result is the one runGoGate gives, and so is the work done.
 *
 * A module larger than `concurrentBytes` is not begun early. Its compile holds gigabytes, as the kit's
 * typecheck does, so the gate runs when `finish` is called, as runGoGate does.
 */
export function beginGoGate(moduleDir: string, options: { test?: boolean; concurrentBytes?: number } = {}): PendingGoGate {
  const go = gateToolchain(moduleDir);
  if ("skipped" in go) return { finish: () => Promise.resolve(go.skipped) };
  if (goSourceBytes(moduleDir) > (options.concurrentBytes ?? CONCURRENT_GATE_BYTES)) {
    return { finish: () => Promise.resolve(runGoGate(moduleDir, options)) };
  }
  const commands = gateCommands(options);
  const runs = new Promise<GoRun[]>((resolve, reject) => {
    const worker = new Worker(GATE_WORKER, { eval: true, workerData: { commands, cwd: moduleDir, env: goEnv(), timeout: GATE_TIMEOUT_MS } });
    worker.once("message", resolve);
    worker.once("error", reject);
  });
  // A rejection is the caller's to see when it reads the gate, not an unhandled one in between.
  runs.catch(() => undefined);
  return {
    finish: async () => gateResult(go.version, (await runs).map((run, index) => gateStep(commands[index]!.name, run))),
  };
}

/** One line for a passing gate, the failing steps otherwise. */
export function formatGoGate(result: GoGateResult): string {
  if (result.status === "skipped") return `go gate skipped: ${result.reason}`;
  const names = result.steps.map((step) => step.name).join(", ");
  if (result.status === "clean") return `go gate clean: ${names} (${result.version})`;
  return [`go gate FAILED (${result.version}):`, ...result.steps.filter((step) => !step.ok).map((step) => `  ${step.name}: ${step.detail.split("\n").join("\n    ")}`)].join("\n");
}

/** generate's call on the gate of the kit's go/ folder: print the result and set a failing exit code on red. */
export function reportGoGateResult(result: GoGateResult): GoGateResult {
  const text = formatGoGate(result);
  if (result.status === "failed") {
    process.stderr.write(`${text}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`${text}\n`);
  }
  return result;
}
