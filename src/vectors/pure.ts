/**
 * The pure cases (design-pr6 4.8): webhook signatures, redaction, query serialization, backoff bounds and path
 * encoding need no socket, so each runtime checks them with its own test runner over runtime/vectors/pure/*.json.
 * The runner here only starts that entry with LOCKSTEP_PURE_VECTORS naming the case directory, through the
 * Spawner, and reads the exit status. An entry that does not exist yet is skipped with the reason.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { SdkTarget } from "../emit/contract.js";
import type { Spawner } from "../runtime/spawn.js";
import { VECTOR_PURE_DIR } from "./load.js";
import type { VectorResult, VectorTarget } from "./types.js";

export type { PureCase } from "./types.js";

/** The env var a runtime's pure entry reads: the directory holding the case files. */
export const PURE_VECTORS_ENV = "LOCKSTEP_PURE_VECTORS";
const TIMEOUT_MS = 300_000;

interface PureEntry { source: string; command: string; args: string[]; cwd: string; envAllow: string[] }

/** Each runtime's own test entry for the pure cases, run by its own toolchain. */
function entryOf(target: SdkTarget, root: string): PureEntry {
  switch (target) {
    case "ts":
      return { source: "runtime/ts/test/pure-vectors.test.ts", command: "node", args: ["--test", "test/pure-vectors.test.ts"], cwd: join(root, "runtime/ts"), envAllow: [] };
    case "python":
      return {
        source: "runtime/python/tests/test_pure_vectors.py",
        command: "uv",
        args: ["run", "--frozen", "pytest", "-q", "-p", "no:cacheprovider", "tests/test_pure_vectors.py"],
        cwd: join(root, "runtime/python"),
        envAllow: ["UV_PROJECT_ENVIRONMENT", "UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR"],
      };
    case "go":
      return {
        source: "runtime/go/internal/runtime/pure_vectors_test.go",
        command: "go",
        args: ["test", "-count=1", "-run", "TestPureVectors", "./internal/runtime"],
        cwd: join(root, "runtime/go"),
        envAllow: ["GOPATH", "GOROOT", "GOCACHE", "GOMODCACHE", "GOENV", "GOTMPDIR", "GOTOOLCHAIN", "XDG_CACHE_HOME"],
      };
  }
}

const VECTOR_TARGET: Record<SdkTarget, VectorTarget> = { ts: "ts", python: "python", go: "go" };

/** One result per runtime, id "pure/<target>". */
export async function runPure(options: { targets: readonly SdkTarget[]; packageRootDir: string; spawn: Spawner }): Promise<VectorResult[]> {
  const dir = join(options.packageRootDir, VECTOR_PURE_DIR);
  const cases = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")).length : 0;
  const out: VectorResult[] = [];
  for (const target of options.targets) {
    const base = { id: `pure/${target}`, target: VECTOR_TARGET[target], subject: "runtime" as const, mint: "never" as const, diffs: [] as string[] };
    if (!cases) {
      out.push({ ...base, status: "skipped", why: `no pure case files under ${VECTOR_PURE_DIR}`, ms: 0 });
      continue;
    }
    const entry = entryOf(target, options.packageRootDir);
    if (!existsSync(join(options.packageRootDir, entry.source))) {
      out.push({ ...base, status: "skipped", why: `the ${target} pure entry ${entry.source} is not built yet`, ms: 0 });
      continue;
    }
    if (!options.spawn.which(entry.command)) {
      out.push({ ...base, status: "skipped", why: `${entry.command} is not on the PATH: ${target} pure cases skipped`, ms: 0 });
      continue;
    }
    const run = await options.spawn.run(entry.command, entry.args, { cwd: entry.cwd, envAllow: entry.envAllow, env: { [PURE_VECTORS_ENV]: dir }, timeoutMs: TIMEOUT_MS });
    const ok = run.exit === 0 && !run.timedOut;
    out.push({
      ...base,
      status: ok ? "pass" : "fail",
      diffs: ok ? [] : [run.timedOut ? `timed out after ${TIMEOUT_MS} ms` : `exit ${String(run.exit)}`, ...`${run.stdout}\n${run.stderr}`.trim().split("\n").slice(-20)],
      ms: run.ms,
    });
  }
  return out;
}
