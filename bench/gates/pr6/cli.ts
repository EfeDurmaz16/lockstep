// The PR 6 gate entry. After pnpm build and pnpm build:bench:
//
//   node dist/bench/gates/pr6/cli.js gate [--id G6-01]... [--json] [--lockstep dist/src/cli.js]
//        [--repo <worktree>] [--corpus-subset id,id]
//
// Exit 0 when every computed row is met, 1 when a row is not met, 2 when a row cannot run (and none
// is not met) or on a usage error; the same rule and printers as PR 2's checker (bench/gates/check.ts).
// BENCH_CACHE names the bench cache (default <repo>/.bench-cache).
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { dataPath, defaultCacheDir, repoRoot } from "../../core/paths.js";
import { CannotScore } from "../../truth/tools/org.js";
import { formatGateResult, gateExit, gateJson, readGateFile } from "../check.js";
import { checkPr6 } from "./index.js";

const USAGE = "usage: node dist/bench/gates/pr6/cli.js gate [--id <row>]... [--json] [--lockstep <cli.js>] [--repo <dir>] [--corpus-subset <id,id>]";

class UsageError extends Error {}

function parse(argv: readonly string[]): { values: Map<string, string[]>; json: boolean } {
  const values = new Map<string, string[]>();
  let json = false;
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at]!;
    if (arg === "--json") json = true;
    else if (["--id", "--lockstep", "--repo", "--corpus-subset"].includes(arg)) {
      const value = argv[at + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value`);
      values.set(arg, [...(values.get(arg) ?? []), value]);
      at += 1;
    } else throw new UsageError(`unknown argument ${arg}`);
  }
  return { values, json };
}

export async function main(argv: readonly string[], io: { out: (text: string) => void; err: (text: string) => void } = { out: (text) => void process.stdout.write(text), err: (text) => void process.stderr.write(text) }): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command !== "gate") throw new UsageError(command ? `unknown command ${command}` : "no command");
    const parsed = parse(rest);
    const root = resolve(parsed.values.get("--repo")?.at(-1) ?? repoRoot());
    const file = readGateFile(dataPath("gates/pr6.json", root));
    const inputs = {
      repoRoot: root,
      lockstepCli: resolve(parsed.values.get("--lockstep")?.at(-1) ?? resolve(root, "dist", "src", "cli.js")),
      cacheDir: defaultCacheDir(root),
      log: (line: string) => io.err(`${line}\n`),
    };
    const subset = parsed.values.get("--corpus-subset")?.flatMap((value) => value.split(",")).filter(Boolean);
    const results = await checkPr6(file, parsed.values.get("--id") ?? "all", inputs, subset?.length ? { corpusSubset: subset } : {});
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
