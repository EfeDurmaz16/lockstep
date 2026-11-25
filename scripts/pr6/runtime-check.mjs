#!/usr/bin/env node
// `pnpm runtime:check` (design-pr6 1.4): runs each runtime's own toolchain over runtime/<language>.
// TypeScript: strict tsc (full and core-only configs) and node --test. Python: the unasync check, ruff,
// pytest and pyright (strict on lockstep_runtime). Go: gofmt, go vet and go test, for the runtime module and the
// otel bridge module. Not shipped.
//
// node scripts/pr6/runtime-check.mjs [ts] [python] [go]
// The uv environment and the Go build cache live outside the repo: UV_PROJECT_ENVIRONMENT and GOCACHE are
// used when set, else a directory under the OS temp dir. The otel module downloads its
// pinned dependencies (go.sum) into the usual Go module cache (GOMODCACHE when set). Exits 1 when any step fails.
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = join(tmpdir(), "lockstep-runtime-check");
const venv = process.env.UV_PROJECT_ENVIRONMENT ?? join(scratch, "venv-py");
const goEnv = {
  GOCACHE: process.env.GOCACHE ?? join(scratch, "gocache"),
  GOTOOLCHAIN: process.env.GOTOOLCHAIN ?? "local",
};
const pyEnv = { UV_PROJECT_ENVIRONMENT: venv };
const pnpmExec = (...args) => ["pnpm", "exec", ...args];

const STEPS = {
  ts: [
    { cwd: ".", argv: pnpmExec("tsc", "-p", "runtime/ts/tsconfig.json", "--noEmit") },
    { cwd: ".", argv: pnpmExec("tsc", "-p", "runtime/ts/tsconfig.core.json", "--noEmit") },
    { cwd: "runtime/ts", argv: ["node", "--test", "test/*.test.ts"] },
  ],
  python: [
    { cwd: "runtime/python", env: pyEnv, argv: ["uv", "run", "--frozen", "python", "scripts/unasync.py", "--check"] },
    { cwd: "runtime/python", env: pyEnv, argv: ["uv", "run", "--frozen", "ruff", "check"] },
    { cwd: "runtime/python", env: pyEnv, argv: ["uv", "run", "--frozen", "pytest", "-q", "-p", "no:cacheprovider"] },
    { cwd: ".", argv: pnpmExec("pyright", "-p", "runtime/python", "--pythonpath", join(venv, "bin", "python")) },
  ],
  go: [
    { cwd: "runtime/go", env: goEnv, argv: ["gofmt", "-l", "."], emptyOutput: true },
    { cwd: "runtime/go", env: goEnv, argv: ["go", "vet", "./..."] },
    { cwd: "runtime/go", env: goEnv, argv: ["go", "test", "-count=1", "./..."] },
    // The OpenTelemetry bridge is its own module (runtime/go/otel), so ./... above does not reach it.
    { cwd: "runtime/go/otel", env: goEnv, argv: ["go", "vet", "./..."] },
    { cwd: "runtime/go/otel", env: goEnv, argv: ["go", "test", "-count=1", "./..."] },
  ],
};

const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !(name in STEPS));
if (unknown.length) {
  console.error(`unknown runtime: ${unknown.join(", ")} (expected ${Object.keys(STEPS).join(", ")})`);
  process.exit(2);
}
const languages = asked.length ? asked : Object.keys(STEPS);
let failed = 0;
for (const language of languages) {
  for (const step of STEPS[language]) {
    const label = `${language} (${step.cwd}): ${step.argv.join(" ")}`;
    const result = spawnSync(step.argv[0], step.argv.slice(1), {
      cwd: join(root, step.cwd),
      env: { ...process.env, ...step.env },
      encoding: "utf8",
      stdio: step.emptyOutput ? ["ignore", "pipe", "inherit"] : "inherit",
    });
    const listed = step.emptyOutput ? result.stdout.trim() : "";
    if (result.status !== 0 || listed) {
      failed += 1;
      if (listed) console.error(listed);
      console.error(`FAIL ${label}${result.error ? ` (${result.error.message})` : ""}`);
    } else console.log(`ok   ${label}`);
  }
}
process.exit(failed ? 1 : 0);
