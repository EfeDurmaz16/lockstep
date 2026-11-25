/**
 * gofmt -l, go vet, go build and go test on a written Go module, run in this
 * process, plus the Go environment and toolchain probe the check harness uses.
 * generate's own gates run through the Spawner in src/emit/gates.ts; this file
 * stays for the check harness (src/go/harness.ts, src/check.ts), the Go tests
 * and bench/lab/campaign.ts.
 *
 * No network: GOPROXY=off and GOTOOLCHAIN=local, because the module depends on
 * the standard library only. A machine without Go skips the gate and says so;
 * it never reports a pass it did not run.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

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

/** One line for a passing gate, the failing steps otherwise. */
export function formatGoGate(result: GoGateResult): string {
  if (result.status === "skipped") return `go gate skipped: ${result.reason}`;
  const names = result.steps.map((step) => step.name).join(", ");
  if (result.status === "clean") return `go gate clean: ${names} (${result.version})`;
  return [`go gate FAILED (${result.version}):`, ...result.steps.filter((step) => !step.ok).map((step) => `  ${step.name}: ${step.detail.split("\n").join("\n    ")}`)].join("\n");
}
