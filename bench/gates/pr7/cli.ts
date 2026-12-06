// The PR 7 gate entry. After pnpm build and pnpm build:bench:
//
//   node dist/bench/gates/pr7/cli.js gate [--id G7-01]... [--kit github]... [--kit-dir id=dir]...
//        [--run run.json] [--json] [--lockstep dist/src/cli.js] [--repo <worktree>]
//
// --kit narrows the gate kits (a probe: every row then says it is not a gate result); --kit-dir uses an
// existing kit tree for a spec id instead of generating one; --run names the bench run result the
// rubric rows read. Exit 0 when every computed row is met, 1 when a row is not met, 2 when a row
// cannot run (and none is not met) or on a usage error: PR 2's rule and printers (bench/gates/check.ts).
// BENCH_CACHE names the bench cache (default <repo>/.bench-cache).
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defaultCacheDir, repoRoot } from "../../core/paths.js";
import { CannotScore } from "../../truth/tools/org.js";
import { formatGateResult, gateExit, gateJson } from "../check.js";
import { checkPr7, readPr7GateFile } from "./index.js";

const USAGE = "usage: node dist/bench/gates/pr7/cli.js gate [--id <row>]... [--kit <spec id>]... [--kit-dir <id>=<dir>]... [--run <file>] [--json] [--lockstep <cli.js>] [--repo <dir>]";

class UsageError extends Error {}

const VALUED = ["--id", "--kit", "--kit-dir", "--run", "--lockstep", "--repo"];

function parse(argv: readonly string[]): { values: Map<string, string[]>; json: boolean } {
  const values = new Map<string, string[]>();
  let json = false;
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at]!;
    if (arg === "--json") json = true;
    else if (VALUED.includes(arg)) {
      const value = argv[at + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      values.set(arg, [...(values.get(arg) ?? []), value]);
      at += 1;
    } else throw new UsageError(`unknown argument ${arg}`);
  }
  return { values, json };
}

function kitDirs(values: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const value of values) {
    const eq = value.indexOf("=");
    if (eq <= 0 || eq === value.length - 1) throw new UsageError(`--kit-dir takes <spec id>=<dir>, not ${value}`);
    out[value.slice(0, eq)] = resolve(value.slice(eq + 1));
  }
  return out;
}

export async function main(argv: readonly string[], io: { out: (text: string) => void; err: (text: string) => void } = { out: (text) => void process.stdout.write(text), err: (text) => void process.stderr.write(text) }): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command !== "gate") throw new UsageError(command ? `unknown command ${command}` : "no command");
    const parsed = parse(rest);
    const root = resolve(parsed.values.get("--repo")?.at(-1) ?? repoRoot());
    const file = readPr7GateFile(root);
    const kits = parsed.values.get("--kit")?.flatMap((value) => value.split(",")).filter(Boolean);
    const dirs = kitDirs(parsed.values.get("--kit-dir") ?? []);
    const run = parsed.values.get("--run")?.at(-1);
    const inputs = {
      repoRoot: root,
      lockstepCli: resolve(parsed.values.get("--lockstep")?.at(-1) ?? resolve(root, "dist", "src", "cli.js")),
      cacheDir: defaultCacheDir(root),
      ...(kits?.length ? { kits } : {}),
      ...(Object.keys(dirs).length ? { kitDirs: dirs } : {}),
      ...(run ? { runFile: resolve(run) } : {}),
      log: (line: string) => io.err(`${line}\n`),
    };
    const results = await checkPr7(file, parsed.values.get("--id") ?? "all", inputs);
    if (parsed.json) io.out(`${JSON.stringify(gateJson(file.pr, { lockstepCli: inputs.lockstepCli, storeDir: inputs.cacheDir }, results), null, 2)}\n`);
    else io.out(`${results.flatMap(formatGateResult).join("\n")}\n`);
    return gateExit(results);
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\n${USAGE}\n`);
      return 2;
    }
    if (error instanceof CannotScore) {
      io.err(`${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/** True when node runs this file itself (import.meta.url is the real path; /tmp is a symlink on macOS). */
function invokedDirectly(): boolean {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1]!)).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.exit(2);
    },
  );
}
