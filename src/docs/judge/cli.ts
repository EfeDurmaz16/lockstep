// The CLI judge (design PR 9 section 4.5, stage E1): each CliCall against the SurfaceInventory of the CLI (read by
// surface-audit/static.ts from --cli-source, or the command registry for Lockstep's own docs). Unknown command
// path, unknown flag, and a required option left out. Without an inventory the block is no-reference.
// The walk is moved from v1 docs-check cli-source.ts checkCliInvocation, over the inventory's entries instead of a
// commander tree: an entry "messages send" is the node messages > send; its inputs with a flag are its options;
// an entry named "" (or the binary's own name) holds the global flags.
import type { SurfaceEntry, SurfaceInventory } from "../../surface-audit/types.js";
import type { CliCall, DocBlock, DocValue } from "../types.js";
import { nearestName } from "../names.js";
import { blockEvidence, outsideReason } from "./common.js";
import type { DocsIssue, Judge, JudgeInput, Observation } from "./types.js";

interface CommandNode {
  name: string;
  /** The entry for this exact path, when the inventory lists it (a leaf, or a group with options of its own). */
  entry?: SurfaceEntry;
  children: Map<string, CommandNode>;
}

interface CliTree {
  bin: string;
  root: CommandNode;
}

function flagName(flag: string): string {
  return flag.replace(/^-+/, "").replace(/=.*$/, "");
}

/** The inventory's entries as a command tree. */
export function commandTree(inventory: SurfaceInventory, bin: string): CliTree {
  const root: CommandNode = { name: bin, children: new Map() };
  for (const entry of inventory.entries) {
    if (entry.kind !== "command") continue;
    const words = entry.name.split(/\s+/).filter(Boolean);
    if (words[0] === bin) words.shift();
    let node = root;
    for (const word of words) {
      let child = node.children.get(word);
      if (!child) {
        child = { name: word, children: new Map() };
        node.children.set(word, child);
      }
      node = child;
    }
    node.entry = entry;
  }
  return { bin, root };
}

function optionsOf(node: CommandNode): Array<{ names: string[]; required: boolean; long: string; takesValue: boolean }> {
  return (node.entry?.inputs ?? [])
    .filter((input) => input.flag !== undefined)
    .map((input) => {
      const names = input.flag!.split(/[\s,|]+/).filter(Boolean).map(flagName);
      const long = names.find((name) => name.length > 1) ?? names[0]!;
      return { names, required: input.required, long, takesValue: input.type !== "boolean" };
    });
}

function optionFor(stack: readonly CommandNode[], flag: string) {
  const name = flagName(flag);
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const found = optionsOf(stack[i]!).find((option) => option.names.includes(name) || option.names.includes(name.replace(/^no-/, "")));
    if (found) return found;
  }
  return undefined;
}

function wordOf(value: DocValue | true): string | undefined {
  if (value === true) return undefined;
  return value.t === "lit" && typeof value.v === "string" ? value.v : undefined;
}

/**
 * The inventory entry a documented CLI call runs: its command words, then literal positionals that name a
 * subcommand, walked down the tree. Undefined when the walk stops on a node with no entry.
 */
export function cliEntryOf(tree: CliTree, call: Pick<CliCall, "command" | "positionals">): SurfaceEntry | undefined {
  let node = tree.root;
  const words = [...call.command, ...call.positionals.map(wordOf)];
  for (const word of words) {
    const child = word !== undefined ? node.children.get(word) : undefined;
    if (!child) break;
    node = child;
  }
  return node === tree.root ? undefined : node.entry;
}

/** Check one documented CLI call against the tree. Returns issues without block or evidence. */
export function checkCliCall(tree: CliTree, call: Pick<CliCall, "command" | "flags" | "positionals">): Array<Omit<DocsIssue, "blocks" | "evidence">> {
  const issues: Array<Omit<DocsIssue, "blocks" | "evidence">> = [];
  const stack: CommandNode[] = [tree.root];
  const pathOf = () => [tree.bin, ...stack.slice(1).map((node) => node.name)].join(" ");
  // The lowering takes leading lower-case words as the command; a value it read after a boolean flag, and the
  // first positionals, may still be subcommands.
  const words = [...call.command];
  const used = new Set<string>();
  const flags: Array<[string, DocValue | true]> = [];
  for (const [flag, value] of call.flags) {
    const word = wordOf(value);
    const option = optionFor([tree.root], flag);
    if (option && !option.takesValue && word !== undefined && flags.length === 0 && call.command.length === 0) {
      flags.push([flag, true]);
      words.push(word);
    } else flags.push([flag, value]);
  }
  let stopped = false;
  const acceptsPositional = (node: CommandNode) => Boolean(node.entry?.inputs.some((item) => item.flag === undefined));
  for (const word of words) {
    const current = stack.at(-1)!;
    const child = current.children.get(word);
    if (child) {
      stack.push(child);
      continue;
    }
    if (current.children.size && !acceptsPositional(current)) {
      const suggestion = nearestName(word, [...current.children.keys()]);
      issues.push({ kind: "unknown-cli-command", severity: "high", found: word, ...(suggestion ? { expected: suggestion } : {}) });
      stopped = true;
    }
    break;
  }
  if (!stopped) {
    for (const value of call.positionals) {
      const child = wordOf(value) !== undefined ? stack.at(-1)!.children.get(wordOf(value)!) : undefined;
      if (!child) break;
      stack.push(child);
    }
  }
  if (stopped) return issues;
  for (const [flag] of flags) {
    const name = flagName(flag);
    if (name === "help" || name === "h") return issues;
    const option = optionFor(stack, flag);
    if (option) {
      used.add(option.long);
      continue;
    }
    if (/^-[A-Za-z]{2,}$/.test(flag) && flag.slice(1).split("").every((ch) => optionFor(stack, `-${ch}`))) continue;
    const known = stack.flatMap((node) => optionsOf(node).map((item) => item.long)).filter((item) => item.length > 1);
    const suggestion = flag.startsWith("--") ? nearestName(name, known) : undefined;
    issues.push({ kind: "unknown-cli-flag", severity: "high", found: flag.replace(/=.*$/, ""), ...(suggestion ? { expected: `--${suggestion}` } : {}) });
  }
  const renamed = new Set(issues.map((issue) => issue.expected).filter(Boolean));
  for (const option of optionsOf(stack.at(-1)!)) {
    if (!option.required || used.has(option.long) || renamed.has(`--${option.long}`)) continue;
    issues.push({ kind: "missing-required", severity: "high", expected: `--${option.long}`, found: pathOf() });
  }
  return issues;
}

export const cliJudge: Judge = {
  id: "cli",
  async run(input: JudgeInput): Promise<Observation> {
    const observation: Observation = { judge: "cli", judged: [], notJudged: [], issues: [], claims: [] };
    const trees = new Map<string, CliTree>();
    for (const block of input.model.blocks) {
      const calls = block.lowered.filter((item): item is CliCall => item.kind === "cli");
      if (!calls.length) continue;
      const outside = outsideReason(block);
      if (outside) {
        observation.notJudged.push({ block: block.id, reason: outside });
        continue;
      }
      const inventory = input.cli?.inventory;
      const relevant = calls.filter((call) => !input.cli || call.bin === input.cli.bin);
      if (!input.cli || !inventory || !relevant.length) {
        observation.notJudged.push({ block: block.id, reason: "no-reference", detail: input.cli ? `no source read for ${input.cli.bin}` : "no CLI source given" });
        continue;
      }
      const tree = trees.get(input.cli.bin) ?? commandTree(inventory, input.cli.bin);
      trees.set(input.cli.bin, tree);
      for (const call of relevant) judgeCall(block, call, tree, input.cli.artifact, observation.issues);
      observation.judged.push(block.id);
    }
    return observation;
  },
};

function judgeCall(block: DocBlock, call: CliCall, tree: CliTree, artifact: string, out: DocsIssue[]): void {
  const evidence = blockEvidence(block, "static-resolved", call.span);
  for (const issue of checkCliCall(tree, call)) {
    out.push({ ...issue, blocks: [block.id], evidence: [evidence, { class: "static-resolved", source: artifact, excerpt: `${tree.bin}: ${tree.root.children.size} top-level commands read` }] });
  }
}
