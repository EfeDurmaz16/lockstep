import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import type { CallIssue } from "./check-http.js";
import type { CliInvocation } from "./shell.js";
import { nearestName } from "./spec.js";

/**
 * A static index of a Node CLI built with commander: every `new Command()`,
 * `.command()`, `.option()`, `.argument()`, `.alias()` and `.addCommand()`
 * call, folded into one command tree. Nothing is executed.
 */

export interface CliOption {
  flags: string[];
  takesValue: boolean;
  optionalValue: boolean;
  variadic: boolean;
  /** `.requiredOption()` or `new Option().makeOptionMandatory()` with no default: commander exits when it is missing. */
  required?: boolean;
}

export interface CliCommand {
  name: string;
  aliases: string[];
  options: CliOption[];
  children: CliCommand[];
  /** Count of declared positional arguments; Infinity for a variadic one. */
  args: number;
  allowUnknown: boolean;
  defaultChild?: CliCommand;
  file: string;
  line: number;
}

export interface CliIndex {
  binary: string;
  root: CliCommand;
  files: number;
}

function emptyCommand(name: string, file: string, line: number): CliCommand {
  return { name, aliases: [], options: [], children: [], args: 0, allowUnknown: false, file, line };
}

export function parseOptionFlags(spec: string): CliOption {
  const flags = [...spec.matchAll(/(?:^|[\s,|])(--?[A-Za-z0-9][\w-]*)/g)].map((match) => match[1]!);
  const value = /([<[])([^>\]]*)[>\]]/.exec(spec);
  return { flags, takesValue: Boolean(value), optionalValue: value?.[1] === "[", variadic: Boolean(value && value[2]!.endsWith("...")) };
}

function argCount(spec: string): number {
  let count = 0;
  for (const match of spec.matchAll(/[<[]([^>\]]*)[>\]]/g)) {
    if (match[1]!.endsWith("...")) return Number.POSITIVE_INFINITY;
    count += 1;
  }
  return count;
}

function stringArg(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteralLike(node)) return node.text;
  return undefined;
}

function isCommandConstructor(node: ts.Node): node is ts.NewExpression {
  if (!ts.isNewExpression(node)) return false;
  const callee = node.expression;
  return (ts.isIdentifier(callee) && callee.text === "Command") || (ts.isPropertyAccessExpression(callee) && callee.name.text === "Command");
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || ["node_modules", "dist", "build", "test", "tests", "__tests__", "e2e"].includes(entry.name)) continue;
      const full = join(folder, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) out.push(full);
    }
  };
  visit(dir);
  return out;
}

/** Index a commander CLI's source folder. The root is the command named `binary`, or the one nothing adds as a child. */
export function indexCommanderCli(path: string, binary: string): CliIndex {
  const dir = resolve(path);
  const files = statSync(dir).isFile() ? [dir] : walkFiles(dir);
  const byNode = new Map<ts.Node, CliCommand>();
  const byName = new Map<string, CliCommand[]>();
  const byFile = new Map<string, Map<string, CliCommand>>();
  const importsByFile = new Map<string, Map<string, string>>();
  const added = new Set<CliCommand>();
  const pendingAdds: { parent: CliCommand; ref: string; isDefault: boolean; file: string }[] = [];
  const all: CliCommand[] = [];

  const applyChain = (start: ts.Expression, initial: CliCommand, sf: ts.SourceFile, file: string): void => {
    let current = initial;
    let node: ts.Node = start;
    while (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && ts.isCallExpression(node.parent.parent) && node.parent.parent.expression === node.parent) {
      const call = node.parent.parent;
      const method = node.parent.name.text;
      const first = call.arguments[0];
      const text = stringArg(first);
      if (method === "name" && text) current.name = text;
      else if (method === "command" && text) {
        const [name = "", ...rest] = text.trim().split(/\s+/);
        const child = emptyCommand(name, file, sf.getLineAndCharacterOfPosition(call.getStart(sf)).line + 1);
        child.args = argCount(rest.join(" "));
        current.children.push(child);
        all.push(child);
        added.add(child);
        const options = call.arguments[1] && ts.isObjectLiteralExpression(call.arguments[1]) ? call.arguments[1] : call.arguments[2] && ts.isObjectLiteralExpression(call.arguments[2]) ? call.arguments[2] : undefined;
        if (options && /isDefault\s*:\s*true/.test(options.getText(sf))) current.defaultChild = child;
        if (!(call.arguments[1] && ts.isStringLiteralLike(call.arguments[1]))) current = child;
      } else if ((method === "option" || method === "requiredOption") && text) {
        const option = parseOptionFlags(text);
        // requiredOption(flags, description, default): a default satisfies it.
        if (method === "requiredOption" && call.arguments.length < 3) option.required = true;
        current.options.push(option);
      }
      else if (method === "addOption" && first) {
        // new Option('--tls <mode>').choices([...]).default(...) is a call chain around the constructor.
        let inner: ts.Expression = first;
        while (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression)) inner = inner.expression.expression;
        const spec = ts.isNewExpression(inner) ? stringArg(inner.arguments?.[0]) : undefined;
        if (spec) {
          const option = parseOptionFlags(spec);
          const chain = first.getText(sf);
          if (/\.makeOptionMandatory\(\s*(true)?\s*\)/.test(chain) && !/\.(default|env)\(/.test(chain)) option.required = true;
          current.options.push(option);
        }
      } else if (method === "alias" && text) current.aliases.push(text);
      else if (method === "aliases" && first && ts.isArrayLiteralExpression(first)) {
        for (const element of first.elements) if (ts.isStringLiteralLike(element)) current.aliases.push(element.text);
      } else if (method === "argument" && text) current.args += argCount(text);
      else if (method === "arguments" && text) current.args += argCount(text);
      else if (method === "addArgument") current.args += 1;
      else if (method === "allowUnknownOption" || method === "allowExcessArguments") {
        if (method === "allowUnknownOption") current.allowUnknown = true;
        else current.args = Number.POSITIVE_INFINITY;
      } else if (method === "version") {
        const spec = stringArg(call.arguments[1]) ?? "-V, --version";
        current.options.push(parseOptionFlags(spec));
      } else if (method === "helpOption" && text) current.options.push(parseOptionFlags(text));
      else if (method === "addCommand" && first) {
        const isDefault = Boolean(call.arguments[1] && /isDefault\s*:\s*true/.test(call.arguments[1].getText(sf)));
        if (ts.isIdentifier(first)) pendingAdds.push({ parent: current, ref: first.text, isDefault, file });
        else {
          let inner: ts.Node = first;
          while (ts.isCallExpression(inner) || ts.isPropertyAccessExpression(inner)) inner = inner.expression;
          const child = byNode.get(inner);
          if (child) {
            current.children.push(child);
            added.add(child);
            if (isDefault) current.defaultChild = child;
          }
        }
      }
      node = call;
    }
  };

  const parsed = files.map((file) => ({ file, sf: ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true) }));
  for (const { file, sf } of parsed) {
    const visit = (node: ts.Node): void => {
      if (isCommandConstructor(node)) {
        const name = stringArg(node.arguments?.[0]) ?? "";
        const command = emptyCommand(name, relative(dir, file) || file, sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1);
        byNode.set(node, command);
        all.push(command);
        let top: ts.Node = node;
        while (ts.isPropertyAccessExpression(top.parent) || (ts.isCallExpression(top.parent) && top.parent.expression === top)) top = top.parent;
        if (ts.isVariableDeclaration(top.parent) && ts.isIdentifier(top.parent.name)) {
          const name = top.parent.name.text;
          byName.set(name, [...(byName.get(name) ?? []), command]);
          const vars = byFile.get(file) ?? new Map<string, CliCommand>();
          vars.set(name, command);
          byFile.set(file, vars);
        }
      }
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith(".")) {
        const target = resolveImport(file, node.moduleSpecifier.text);
        const bindings = node.importClause?.namedBindings;
        if (target && bindings && ts.isNamedImports(bindings)) {
          const map = importsByFile.get(file) ?? new Map<string, string>();
          for (const element of bindings.elements) map.set(element.name.text, `${target}#${(element.propertyName ?? element.name).text}`);
          importsByFile.set(file, map);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  /** The command an identifier names in a file: its own declaration, else the import it came from. */
  const lookup = (file: string, name: string): CliCommand | undefined => {
    const local = byFile.get(file)?.get(name);
    if (local) return local;
    const imported = importsByFile.get(file)?.get(name);
    if (imported) {
      const [target, exported] = imported.split("#") as [string, string];
      const found = byFile.get(target)?.get(exported);
      if (found) return found;
    }
    const global = byName.get(name) ?? [];
    return global.length === 1 ? global[0] : undefined;
  };
  for (const { file, sf } of parsed) {
    const visit = (node: ts.Node): void => {
      if (isCommandConstructor(node)) applyChain(node, byNode.get(node)!, sf, file);
      else if (ts.isIdentifier(node) && byName.has(node.text) && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && !(ts.isVariableDeclaration(node.parent.parent))) {
        const command = lookup(file, node.text);
        if (command) applyChain(node, command, sf, file);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  for (const add of pendingAdds) {
    const child = lookup(add.file, add.ref);
    if (!child || add.parent.children.includes(child)) continue;
    add.parent.children.push(child);
    added.add(child);
    if (add.isDefault) add.parent.defaultChild = child;
  }
  const root = all.find((command) => command.name === binary && !added.has(command)) ?? all.filter((command) => !added.has(command)).sort((a, b) => b.children.length - a.children.length)[0];
  if (!root) throw new Error(`no commander Command found under ${path}`);
  return { binary, root, files: files.length };
}

function resolveImport(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  const stem = base.replace(/\.(js|mjs|cjs)$/, "");
  for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.js`, `${stem}.mjs`, join(base, "index.ts"), join(base, "index.js"), join(base, "index.mjs")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

function findChild(command: CliCommand, token: string): CliCommand | undefined {
  return command.children.find((child) => child.name === token || child.aliases.includes(token));
}

function optionFor(stack: CliCommand[], flag: string): CliOption | undefined {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const found = stack[i]!.options.find((option) => option.flags.includes(flag) || option.flags.some((name) => name.startsWith("--no-") && `--${name.slice(5)}` === flag) || option.flags.includes(flag.replace(/^--no-/, "--")));
    if (found) return found;
  }
  return undefined;
}

/** Check one documented CLI call against the command tree. */
export function checkCliInvocation(index: CliIndex, invocation: CliInvocation): CallIssue[] {
  const issues: CallIssue[] = [];
  const stack: CliCommand[] = [index.root];
  let positional = 0;
  const words = invocation.args;
  const used = new Set<CliOption>();
  let stopped = false;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const value = word.value;
    const current = stack.at(-1)!;
    if (value === "--") break;
    if (value.startsWith("-") && value.length > 1 && !/^-\d/.test(value)) {
      const flag = value.includes("=") ? value.slice(0, value.indexOf("=")) : value;
      if (flag === "--help" || flag === "-h") {
        stopped = true;
        continue;
      }
      let option = optionFor(stack, flag);
      if (!option && /^-[A-Za-z]{2,}$/.test(flag)) {
        // Bundled short flags: -qj is -q -j.
        const parts = flag.slice(1).split("").map((ch) => `-${ch}`);
        if (parts.every((part) => optionFor(stack, part))) {
          for (const part of parts) used.add(optionFor(stack, part)!);
          continue;
        }
      }
      if (!option && current.defaultChild) {
        const viaDefault = optionFor([...stack, current.defaultChild], flag);
        if (viaDefault) {
          stack.push(current.defaultChild);
          option = viaDefault;
        }
      }
      if (!option) {
        if (stack.some((command) => command.allowUnknown)) continue;
        const known = stack.flatMap((command) => command.options.flatMap((candidate) => candidate.flags)).filter((name) => name.startsWith("--"));
        const suggestion = flag.startsWith("--") ? nearestName(flag.slice(2), known.map((name) => name.slice(2))) : undefined;
        const path = [index.binary, ...stack.slice(1).map((command) => command.name)].join(" ");
        issues.push({
          kind: "unknown-cli-flag",
          severity: "error",
          message: `${path} has no ${flag} option${suggestion ? `; did you mean --${suggestion}?` : ""}`,
          found: flag,
          expected: suggestion ? `--${suggestion}` : undefined,
          offset: word.start,
          line: 0,
          edits: suggestion ? [{ start: word.start, end: word.start + flag.length, text: `--${suggestion}` }] : undefined,
        });
        const next = words[i + 1];
        if (next && !next.value.startsWith("-")) i += 1;
        continue;
      }
      used.add(option);
      if (option.takesValue && !value.includes("=")) {
        if (option.variadic) {
          while (words[i + 1] && !words[i + 1]!.value.startsWith("-")) i += 1;
        } else if (words[i + 1] && (!option.optionalValue || !words[i + 1]!.value.startsWith("-"))) i += 1;
      }
      continue;
    }
    const child = findChild(current, value);
    if (child && positional === 0) {
      stack.push(child);
      continue;
    }
    if (current.children.length && current.args === 0 && positional === 0 && (!current.defaultChild || current.defaultChild.args === 0)) {
      const names = current.children.flatMap((candidate) => [candidate.name, ...candidate.aliases]);
      const suggestion = nearestName(value, names);
      const path = [index.binary, ...stack.slice(1).map((command) => command.name)].join(" ");
      issues.push({
        kind: "unknown-cli-command",
        severity: "error",
        message: `${path} has no ${value} command${suggestion ? `; did you mean ${path} ${suggestion}?` : `; it has ${names.slice(0, 12).join(", ")}`}`,
        found: value,
        expected: suggestion,
        offset: word.start,
        line: 0,
        edits: suggestion ? [{ start: word.start, end: word.end, text: suggestion }] : undefined,
      });
      stopped = true;
      break;
    }
    if (current.children.length && current.defaultChild && positional === 0 && current.args === 0) {
      stack.push(current.defaultChild);
    }
    positional += 1;
  }
  if (!stopped) issues.push(...missingRequired(index, stack, used, words, issues));
  return issues;
}

/** Required options of the command the call reached that it never passes. A misspelt flag that names one is already reported. */
function missingRequired(index: CliIndex, stack: CliCommand[], used: Set<CliOption>, words: CliInvocation["args"], issues: CallIssue[]): CallIssue[] {
  const leaf = stack.at(-1)!;
  if (stack.some((command) => command.allowUnknown)) return [];
  const renamed = new Set(issues.map((issue) => issue.expected).filter(Boolean));
  const end = words.at(-1)?.end;
  const path = [index.binary, ...stack.slice(1).map((command) => command.name)].join(" ");
  const out: CallIssue[] = [];
  for (const option of leaf.options) {
    if (!option.required || used.has(option)) continue;
    const long = option.flags.find((flag) => flag.startsWith("--")) ?? option.flags[0]!;
    if (renamed.has(long)) continue;
    const insert = option.takesValue ? ` ${long} '<${long.replace(/^-+/, "")}>'` : ` ${long}`;
    out.push({
      kind: "missing-required",
      severity: "error",
      message: `${path} requires ${long}`,
      expected: long,
      offset: words[0]?.start ?? 0,
      line: 0,
      edits: end !== undefined ? [{ start: end, end, text: insert }] : undefined,
    });
  }
  return out;
}
