// pr-check: its own row and module (design-pr8 2.13). Until stage W1 builds it on the ChangeSet, it forwards to
// today's implementation in ./github.js. The flags W1 adds are accepted by the row and dropped here, with their
// values, so the old parser never reads a flag's value as the spec path.
import type { CommandContext } from "./registry.js";
import { run as runGithub } from "./github.js";

/** Flags the row lists for a later stage: taken out of argv before the old implementation parses it. */
const PENDING_VALUES: readonly string[] = ["--approve", "--reason", "--expires", "--ticket", "--engine"];
const PENDING_BOOLEANS: readonly string[] = ["--offline"];

/** argv without the named flags (and the value after each value flag). Arguments after a bare `--` are kept. */
export function withoutFlags(argv: readonly string[], values: readonly string[], booleans: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]!;
    if (item === "--") {
      out.push(...argv.slice(i));
      break;
    }
    if (values.includes(item)) {
      i += 1;
      continue;
    }
    if (booleans.includes(item)) continue;
    out.push(item);
  }
  return out;
}

export async function run(ctx: CommandContext): Promise<void> {
  return runGithub({ ...ctx, argv: withoutFlags(ctx.argv, PENDING_VALUES, PENDING_BOOLEANS) });
}
