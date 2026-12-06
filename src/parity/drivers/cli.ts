/**
 * The cli column: the example's printed command line, run by the wirekit CLI host. The line is split into words as
 * a POSIX shell would (src/subjects/docs.ts shellWords), the first word, the bin, is dropped, and the host appends
 * the flag the kit's manifest names for one call's value (--raw) for a call (--json for a page walk or a stream) and
 * points the CLI at the job's server through the kit's environment names.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { typedExpectation } from "../../kit-runtime/core/safety.js";
import { loadSpecFor } from "../../surface/manifest.js";
import { shellWords } from "../../subjects/docs.js";
import { LAYOUT } from "../../surfaces/layout.js";
import type { ParityKit } from "../kit.js";
import { credentialOf, type HostPlan } from "./language.js";
import { message } from "./driver.js";

/**
 * The consent words a gated command needs to run with no person at the terminal, by operation key, from the kit's
 * cli-surface.json: `--yes`, or `--yes=<text>` for a delete of a whole collection. Parity runs every example as its
 * operator, as check does (src/subjects/bindings.ts): the example lines themselves carry no consent.
 */
function consentWords(kitDir: string): ReadonlyMap<string, string> {
  const file = join(kitDir, LAYOUT.cli.surface);
  const words = new Map<string, string>();
  if (!existsSync(file)) return words;
  const surface = JSON.parse(readFileSync(file, "utf8")) as { commands?: Array<{ key: string; confirm?: string }> };
  for (const command of surface.commands ?? []) {
    if (command.confirm === "yes") words.set(command.key, "--yes");
    else if (command.confirm === "typed") words.set(command.key, `--yes=${typedExpectation({ path: command.key.slice(command.key.indexOf(" ") + 1).split("#")[0]! })}`);
  }
  return words;
}

export function cliPlan(kit: ParityKit, credential: string): HostPlan {
  const consent = consentWords(kit.kitDir);
  return {
    surface: "cli",
    spec: { ...loadSpecFor(kit.manifest, "cli", kit.kitDir), ...credentialOf(kit, "cli", credential) },
    bind(example) {
      const line = kit.snippet(example.entry, "cli");
      if (line === undefined) return { refused: `${example.entry.files.cli?.path ?? "the CLI examples"} has no region tagged ${example.entry.id}` };
      let words: string[];
      try {
        words = shellWords(line.trim(), {});
      } catch (error) {
        return { refused: `the CLI line does not parse: ${message(error)}` };
      }
      if (words.length < 2) return { refused: `the CLI line names no command: ${line.trim()}` };
      const callFlag = kit.manifest.operations.find((operation) => operation.key === example.operation.key)?.cli?.callFlag;
      const yes = consent.get(example.operation.key);
      const argv = words.slice(1);
      // Consent goes before a `--`, so a positional after it stays a positional.
      if (yes !== undefined && !argv.some((word) => word === "--yes" || word.startsWith("--yes="))) {
        const dashes = argv.indexOf("--");
        argv.splice(dashes < 0 ? argv.length : dashes, 0, yes);
      }
      return { binding: { kind: "cli", argv, positionals: [], flags: {}, ...(callFlag ? { callFlag } : {}) }, args: {} };
    },
  };
}
