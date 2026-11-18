// Fact kit.compiles: the kit's generated code compiles. TypeScript: strict tsc over the kit's own
// tsconfig.json (every *.ts at the root and sdk/**), with this repo's TypeScript and @types/node and
// no emit. Go: `go build ./...` in the kit's go module, offline. Each reading is "clean" or the error
// count; the fact holds only when every readable surface is clean. Python is not read here (no
// pinned pyright gate in the kit yet).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fact, FactReading } from "../core/fact.js";
import { repoRoot } from "../core/paths.js";
import { runProcess } from "../core/proc.js";

/** Strict tsc over a kit dir. Works on any dir, including a kit whose generate exited non-zero. */
export async function compileKitTs(kitDir: string, scratch: string, root = repoRoot()): Promise<FactReading> {
  const config = join(kitDir, "tsconfig.json");
  if (!existsSync(config)) return { source: "ts", unreadable: "the kit has no tsconfig.json", how: "behavior" };
  const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tsc)) return { source: "ts", unreadable: "toolchain-missing: typescript", how: "behavior" };
  mkdirSync(scratch, { recursive: true });
  const wrapper = join(scratch, "tsconfig.kit-compiles.json");
  writeFileSync(
    wrapper,
    `${JSON.stringify({ extends: config, compilerOptions: { noEmit: true, strict: true, incremental: false, typeRoots: [join(root, "node_modules", "@types")], types: ["node"] } }, null, 2)}\n`,
  );
  const run = await runProcess(process.execPath, [tsc, "-p", wrapper, "--pretty", "false"], { cwd: scratch, timeoutMs: 300_000 });
  if (run.timedOut) return { source: "ts", unreadable: "tsc timed out", how: "behavior" };
  const errors = (run.stdout + run.stderr).split("\n").filter((line) => /error TS\d+/.test(line));
  if (run.exit === 0) return { source: "ts", value: "clean", how: "behavior", detail: "strict tsc, no emit" };
  if (errors.length === 0) return { source: "ts", unreadable: `tsc exited ${run.exit} with no TS error: ${(run.stdout + run.stderr).trim().slice(0, 200)}`, how: "behavior" };
  const codes = new Map<string, number>();
  for (const line of errors) {
    const code = /error (TS\d+)/.exec(line)![1]!;
    codes.set(code, (codes.get(code) ?? 0) + 1);
  }
  return { source: "ts", value: `${errors.length} errors`, how: "behavior", detail: `${[...codes].map(([code, n]) => `${code} x${n}`).join(", ")}; first: ${errors[0]!.trim().replace(/^.*?([^/\s]+\.tsx?\()/, "$1").slice(0, 200)}` };
}

export async function compileKitGo(kitDir: string, scratch: string): Promise<FactReading> {
  const module = join(kitDir, "go");
  if (!existsSync(join(module, "go.mod"))) return { source: "go", unreadable: "the kit has no Go module", how: "behavior" };
  const probe = await runProcess("go", ["version"], { timeoutMs: 20_000 });
  if (probe.exit !== 0) return { source: "go", unreadable: "toolchain-missing: go", how: "behavior" };
  mkdirSync(scratch, { recursive: true });
  const run = await runProcess("go", ["build", "./..."], { cwd: module, env: { GOPROXY: "off", GOTOOLCHAIN: "local", GOFLAGS: "-mod=readonly" }, timeoutMs: 300_000 });
  if (run.exit === 0) return { source: "go", value: "clean", how: "behavior", detail: "go build ./..." };
  const errors = run.stderr.split("\n").filter((line) => /\.go:\d+:\d+:/.test(line));
  return { source: "go", value: `${Math.max(1, errors.length)} errors`, how: "behavior", detail: run.stderr.trim().split("\n").slice(0, 3).join(" | ").slice(0, 240) };
}

export const kitCompiles: Fact = {
  id: "kit.compiles",
  describe: "the generated TypeScript passes strict tsc and the Go module builds",
  async read(ctx) {
    return [await compileKitTs(ctx.subject.root, join(ctx.scratch, "tsc")), await compileKitGo(ctx.subject.root, join(ctx.scratch, "go"))];
  },
  agree(readings) {
    return readings.filter((reading) => reading.value !== undefined).every((reading) => reading.value === "clean");
  },
};
