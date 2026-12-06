/**
 * The cli column: the example's printed command line, run by the wirekit CLI host. The line is split into words as
 * a POSIX shell would (src/subjects/docs.ts shellWords), the first word, the bin, is dropped, and the host appends
 * the flag the kit's manifest names for one call's value (--raw) for a call (--json for a page walk or a stream) and
 * points the CLI at the job's server through the kit's environment names.
 */
import { loadSpecFor } from "../../surface/manifest.js";
import { shellWords } from "../../subjects/docs.js";
import type { ParityKit } from "../kit.js";
import { credentialOf, type HostPlan } from "./language.js";
import { message } from "./driver.js";

export function cliPlan(kit: ParityKit, credential: string): HostPlan {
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
      return { binding: { kind: "cli", argv: words.slice(1), positionals: [], flags: {}, ...(callFlag ? { callFlag } : {}) }, args: {} };
    },
  };
}
