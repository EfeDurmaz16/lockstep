/**
 * Shell completion (design-pr7 4.6, 5.6 Completion): `completion bash|zsh|fish|powershell` prints a script that asks
 * the hidden `__complete` entry for the next word. `__complete` reads the command tree (the table index) for groups
 * and commands and one operation's row for its flags and enum values. No network, no credential.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { TableSource } from "../core/row.js";
import { resolveUse, type TypeLookup } from "../core/shapes.js";
import { GLOBAL_FLAG_NAMES } from "./parse.js";
import { nodeAt, type GroupNode } from "./tree.js";

export const SHELLS = ["bash", "zsh", "fish", "powershell"] as const;
export type Shell = (typeof SHELLS)[number];

/** The completion script of one shell. `bin` is the CLI's name. */
export function completionScript(shell: Shell, bin: string): string {
  const fn = `_${bin.replace(/[^A-Za-z0-9_]/g, "_")}_complete`;
  switch (shell) {
    case "bash":
      return [
        `# bash completion for ${bin}: add to ~/.bashrc:  source <(${bin} completion bash)`,
        `${fn}() {`,
        // The typed words go into an array first: expanded inside the quoted command substitution, bash 3.2 joins them.
        `  local words=("\${COMP_WORDS[@]:1:COMP_CWORD-1}")`,
        `  local cur="\${COMP_WORDS[COMP_CWORD]}"`,
        "  local candidates",
        `  candidates="$(${bin} __complete "\${words[@]}" 2>/dev/null)"`,
        `  local IFS=$'\\n'`,
        `  COMPREPLY=( $(compgen -W "$candidates" -- "$cur") )`,
        "}",
        `complete -o default -F ${fn} ${bin}`,
        "",
      ].join("\n");
    case "zsh":
      return [
        `#compdef ${bin}`,
        `# zsh completion for ${bin}: add to ~/.zshrc:  source <(${bin} completion zsh)`,
        `${fn}() {`,
        "  local -a candidates",
        `  candidates=("\${(@f)$(${bin} __complete "\${(@)words[2,CURRENT-1]}" 2>/dev/null)}")`,
        "  compadd -a candidates",
        "}",
        `compdef ${fn} ${bin}`,
        "",
      ].join("\n");
    case "fish":
      return [
        `# fish completion for ${bin}: ${bin} completion fish > ~/.config/fish/completions/${bin}.fish`,
        `complete -c ${bin} -f -a '(${bin} __complete (commandline -opc)[2..-1] 2>/dev/null)'`,
        "",
      ].join("\n");
    case "powershell":
      return [
        `# PowerShell completion for ${bin}: add to $PROFILE:  ${bin} completion powershell | Out-String | Invoke-Expression`,
        `Register-ArgumentCompleter -Native -CommandName ${bin} -ScriptBlock {`,
        "  param($wordToComplete, $commandAst, $cursorPosition)",
        "  $words = @($commandAst.CommandElements | Select-Object -Skip 1 | ForEach-Object { $_.ToString() })",
        "  if ($wordToComplete -and $words.Count -gt 0) { $words = @($words | Select-Object -First ($words.Count - 1)) }",
        `  & ${bin} __complete @words 2>$null | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {`,
        "    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)",
        "  }",
        "}",
        "",
      ].join("\n");
  }
}

/**
 * The candidates for the word after `words` (the words already typed, without the CLI's name): a group's children,
 * a command's flags, or the values of an enum flag.
 */
export async function completeWords(root: GroupNode, words: readonly string[], table: Pick<TableSource, "byCliPath" | "operation">, types: (row: Awaited<ReturnType<TableSource["operation"]>>) => Promise<TypeLookup>, builtins: readonly string[]): Promise<string[]> {
  const path: string[] = [];
  let node = nodeAt(root, []);
  for (const word of words) {
    if (word.startsWith("-") || node?.kind !== "group") break;
    const next = nodeAt(root, [...path, word]);
    if (!next) break;
    path.push(word);
    node = next;
  }
  if (node?.kind === "group") {
    const children = node.children.filter((child) => !child.hidden).map((child) => child.name);
    return path.length ? children : [...children, ...builtins.filter((name) => !name.startsWith("_"))];
  }
  if (node?.kind !== "leaf") return [];
  const row = await table.operation(node.op);
  if (!row) return [];
  const last = words.at(-1);
  const flagged = last?.startsWith("--") ? row.inputs.find((input) => input.flag === last) : undefined;
  if (flagged) {
    try {
      const { shape } = resolveUse(flagged.type, await types(row));
      if (shape.k === "enum") return shape.values.map(String);
      if (shape.k === "scalar" && shape.scalar.k === "boolean") return ["true", "false"];
    } catch {
      return [];
    }
    return [];
  }
  const flags = row.inputs.flatMap((input) => (input.flag && input.position === undefined ? [input.flag] : []));
  return [...new Set([...flags, ...GLOBAL_FLAG_NAMES.map((name) => `--${name}`)])];
}
