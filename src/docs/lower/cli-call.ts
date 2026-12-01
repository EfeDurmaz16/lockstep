// A CLI command in a docs block. parseCliInvocations is moved from src/docs-check/shell.ts (lines 503-524);
// docs-check keeps its own copy until stage F2. lowerCli turns each invocation into the model's CliCall:
// the subcommand words, the flags and the positionals, with placeholders as holes. Resolution against a
// surface inventory (resolved.entry) is left to the CLI judge, which holds the inventory.
import { findHoles, holeTable, type HoleTable } from "../holes.js";
import type { CliCall, DocValue } from "../types.js";
import { parseShell, type ShellWord } from "./curl.js";

export interface CliInvocation {
  /** Words after the binary name. */
  args: ShellWord[];
  line: number;
  binary: ShellWord;
}

export function parseCliInvocations(code: string, cliName: string): CliInvocation[] {
  const out: CliInvocation[] = [];
  for (const command of parseShell(code)) {
    let at = 0;
    while (at < command.words.length && /^[A-Za-z_][\w]*=/.test(command.words[at]!.value)) at += 1;
    if (command.words[at]?.value === "npx") {
      at += 1;
      while (command.words[at]?.value.startsWith("-")) at += 1;
    }
    const binary = command.words[at];
    if (!binary || binary.value !== cliName) continue;
    out.push({ args: command.words.slice(at + 1), line: command.line, binary });
  }
  return out;
}

/** A command word: a lower-case name with no placeholder, digit run or path in it ("emails", "api-keys"). */
const COMMAND_WORD = /^[a-z][a-z-]*[a-z]$|^[a-z]$/;

function valueOf(word: ShellWord, table: HoleTable): DocValue {
  return table.value(word.value);
}

/**
 * Every invocation of one of `bins` as a CliCall. Leading lower-case words before the first flag are the command
 * path; the rest are flags ("--name value", "--name=value", "-n value"; a flag followed by another flag or by
 * nothing is boolean) and positionals. Holes index into `holes`, findHoles(code, "shell") when not given.
 */
export function lowerCli(code: string, bins: readonly string[], holes?: HoleTable): CliCall[] {
  const table = holes ?? holeTable(code, findHoles(code, "shell"));
  const out: CliCall[] = [];
  for (const bin of new Set(bins)) {
    for (const invocation of parseCliInvocations(code, bin)) {
      const command: string[] = [];
      const flags: CliCall["flags"] = [];
      const positionals: DocValue[] = [];
      const args = invocation.args;
      let k = 0;
      while (k < args.length && args[k]!.quote === "none" && COMMAND_WORD.test(args[k]!.value) && table.value(args[k]!.value).t === "lit") {
        command.push(args[k]!.value);
        k += 1;
      }
      for (; k < args.length; k += 1) {
        const word = args[k]!;
        if (word.value === "--") {
          for (const rest of args.slice(k + 1)) positionals.push(valueOf(rest, table));
          break;
        }
        if (/^--?[A-Za-z]/.test(word.value) && word.quote === "none") {
          const eq = word.value.indexOf("=");
          if (eq !== -1) {
            flags.push([word.value.slice(0, eq), table.value(word.value.slice(eq + 1))]);
            continue;
          }
          const next = args[k + 1];
          if (next && !(next.quote === "none" && /^--?[A-Za-z]/.test(next.value))) {
            flags.push([word.value, valueOf(next, table)]);
            k += 1;
          } else {
            flags.push([word.value, true]);
          }
          continue;
        }
        positionals.push(valueOf(word, table));
      }
      const last = args.at(-1) ?? invocation.binary;
      out.push({ kind: "cli", bin, command, flags, positionals, span: { start: invocation.binary.start, end: last.end } });
    }
  }
  return out.sort((a, b) => a.span.start - b.span.start);
}
