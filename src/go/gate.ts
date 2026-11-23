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

/** Run the gate on a written module directory (the kit's `go/`). */
export function runGoGate(moduleDir: string, options: { test?: boolean } = {}): GoGateResult {
  if (!existsSync(join(moduleDir, "go.mod"))) return { status: "skipped", reason: `no go.mod in ${moduleDir}` };
  const go = goToolchain();
  if (!go) return { status: "skipped", reason: "no go toolchain on PATH" };
  const env = goEnv();
  const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: moduleDir, env, encoding: "utf8", timeout: 180_000 });
  const steps: GoGateStep[] = [];
  const fmt = run("gofmt", ["-l", "."]);
  const unformatted = fmt.stdout.trim();
  steps.push({
    name: "gofmt",
    ok: fmt.status === 0 && !unformatted,
    detail: fmt.status !== 0 ? firstLines(fmt.stderr) : unformatted ? `not gofmt clean: ${unformatted.split("\n").join(", ")}` : "clean",
  });
  const commands: { name: GoGateStep["name"]; args: string[] }[] = [
    { name: "vet", args: ["vet", "./..."] },
    { name: "build", args: ["build", "./..."] },
    ...(options.test === false ? [] : [{ name: "test" as const, args: ["test", "-count=1", "./..."] }]),
  ];
  for (const { name, args } of commands) {
    const result = run("go", [...args]);
    const ok = result.status === 0;
    steps.push({ name, ok, detail: ok ? "clean" : firstLines(`${result.stdout}\n${result.stderr}`) || `exit ${result.status}` });
    if (!ok && name !== "vet") break;
  }
  return { status: steps.every((step) => step.ok) ? "clean" : "failed", version: go.version, steps };
}

/** One line for a passing gate, the failing steps otherwise. */
export function formatGoGate(result: GoGateResult): string {
  if (result.status === "skipped") return `go gate skipped: ${result.reason}`;
  const names = result.steps.map((step) => step.name).join(", ");
  if (result.status === "clean") return `go gate clean: ${names} (${result.version})`;
  return [`go gate FAILED (${result.version}):`, ...result.steps.filter((step) => !step.ok).map((step) => `  ${step.name}: ${step.detail.split("\n").join("\n    ")}`)].join("\n");
}

/** generate's call: gate the kit's go/ folder and set a failing exit code on red. */
export function reportGoGate(kitDir: string): GoGateResult {
  const result = runGoGate(join(kitDir, "go"));
  const text = formatGoGate(result);
  if (result.status === "failed") {
    process.stderr.write(`${text}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`${text}\n`);
  }
  return result;
}
