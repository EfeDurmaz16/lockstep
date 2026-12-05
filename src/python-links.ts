/**
 * The offline Python import check `generate` runs by default (design-pr6 5.15, founder rule: the default gate
 * resolves no package and runs no generated code). It reads the written package and checks, for every
 * `from <relative or own package> import a, b` and `import <own package>.x` in every module, at any depth (the
 * lazy imports inside methods too), that the module is a file the kit wrote and that each name is bound at that
 * module's top level or is one of its submodules. This is what importing every module bought: a resource module
 * whose imports do not resolve fails here, with the file and the line. Third-party imports (httpx, pydantic) are
 * not followed: they need the installed packages, which only `--gate=fast` resolves.
 *
 * It reads source text only and edits nothing.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** One statement: its text with strings blanked and comments dropped, its first line (1-based) and its indentation. */
interface LogicalLine {
  readonly text: string;
  readonly line: number;
  readonly indent: number;
}

const OPEN = new Set(["(", "[", "{"]);
const CLOSE = new Set([")", "]", "}"]);

function isStringPrefix(text: string): boolean {
  if (text.length > 3) return false;
  for (const char of text.toLowerCase()) if (char !== "r" && char !== "b" && char !== "u" && char !== "f") return false;
  return true;
}

/**
 * Python source as logical lines: continuation lines inside brackets or after a backslash are joined, string
 * literals become `""` (so an import inside a docstring is not read as one) and comments are dropped.
 */
export function logicalLines(source: string): LogicalLine[] {
  const out: LogicalLine[] = [];
  let current = "";
  let startLine = 1;
  let indent = 0;
  let depth = 0;
  let line = 1;
  let atLineStart = true;
  let i = 0;
  const flush = () => {
    const text = current.trim();
    if (text) out.push({ text, line: startLine, indent });
    current = "";
  };
  while (i < source.length) {
    const char = source[i]!;
    if (atLineStart && depth === 0) {
      // Measure the indentation of a new statement; blank and comment-only lines do not start one.
      let width = 0;
      let j = i;
      while (j < source.length && (source[j] === " " || source[j] === "\t")) {
        width += source[j] === "\t" ? 8 - (width % 8) : 1;
        j += 1;
      }
      if (j < source.length && source[j] !== "\n" && source[j] !== "#" && source[j] !== "\r" && !current) {
        indent = width;
        startLine = line;
      }
      atLineStart = false;
      i = j;
      continue;
    }
    if (char === "#") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (char === "\\" && source[i + 1] === "\n") {
      current += " ";
      i += 2;
      line += 1;
      continue;
    }
    if (char === "\n") {
      line += 1;
      i += 1;
      if (depth === 0) {
        flush();
        atLineStart = true;
      } else current += " ";
      continue;
    }
    if (char === '"' || char === "'") {
      // A prefix (r, b, f, rb) was already copied as a name; strings are blanked whatever their prefix.
      const triple = source.startsWith(char.repeat(3), i);
      const quote = triple ? char.repeat(3) : char;
      i += quote.length;
      while (i < source.length && !source.startsWith(quote, i)) {
        if (source[i] === "\\") i += 1;
        else if (source[i] === "\n") {
          line += 1;
          if (!triple) break;
        }
        i += 1;
      }
      i += quote.length;
      const word = /[A-Za-z]+$/.exec(current)?.[0];
      if (word && isStringPrefix(word)) current = current.slice(0, current.length - word.length);
      current += '""';
      continue;
    }
    if (OPEN.has(char)) depth += 1;
    else if (CLOSE.has(char)) depth = Math.max(0, depth - 1);
    current += char;
    i += 1;
  }
  flush();
  return out;
}

interface ImportStatement {
  /** Dots of a relative import (0 for an absolute one). */
  readonly level: number;
  /** "resources.pet", "" for `from . import x`. */
  readonly module: string;
  /** Imported names; ["*"] for a star import; empty for `import a.b`. */
  readonly names: readonly string[];
  readonly line: number;
}

interface ModuleFacts {
  readonly bound: Set<string>;
  readonly imports: ImportStatement[];
  /** A module-level __getattr__: a name it does not bind may still resolve when asked for. */
  readonly dynamic: boolean;
  /**
   * The lazy table the models emitter writes beside its __getattr__ (`_LAZY: Dict[str, str] = {"Name": ".module"}`):
   * the names the package answers and the submodule each is read from. Undefined for another __getattr__, which
   * answers names this check cannot know.
   */
  readonly lazy?: ReadonlyMap<string, { readonly module: string; readonly line: number }>;
}

const LAZY_TABLE = /^_LAZY\s*(?::[^=]*)?=\s*\{/m;
const LAZY_ENTRY = /"([A-Za-z_][A-Za-z0-9_]*)"\s*:\s*"(\.[A-Za-z0-9_.]*)"/g;

/** The `_LAZY` table of a module, read from its source text (its keys and values are string literals). */
function lazyTable(source: string): Map<string, { module: string; line: number }> | undefined {
  const start = LAZY_TABLE.exec(source);
  if (!start) return undefined;
  const open = start.index + start[0].length;
  const close = source.indexOf("}", open);
  if (close < 0) return undefined;
  const table = new Map<string, { module: string; line: number }>();
  const body = source.slice(open, close);
  const firstLine = source.slice(0, open).split("\n").length;
  for (const entry of body.matchAll(LAZY_ENTRY)) {
    table.set(entry[1]!, { module: entry[2]!, line: firstLine + body.slice(0, entry.index).split("\n").length - 1 });
  }
  return table;
}

const IDENT = "[A-Za-z_][A-Za-z0-9_]*";
const FROM_IMPORT = new RegExp(`^from\\s+(\\.*)\\s*((?:${IDENT})(?:\\s*\\.\\s*${IDENT})*)?\\s+import\\s+(.+)$`);
const PLAIN_IMPORT = /^import\s+(.+)$/;
const DEF = new RegExp(`^(?:async\\s+)?(?:def|class)\\s+(${IDENT})`);
const BLOCK_OPENER = /^(?:async\s+)?(def|class|if|elif|else|try|except|finally|with|for|while)\b/;

function importedNames(list: string): { names: string[]; bound: string[] } {
  const inner = list.trim().startsWith("(") ? list.trim().slice(1, list.trim().lastIndexOf(")")) : list;
  const names: string[] = [];
  const bound: string[] = [];
  for (const item of inner.split(",")) {
    const words = item.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    names.push(words[0]!);
    bound.push(words.length === 3 && words[1] === "as" ? words[2]! : words[0]!);
  }
  return { names, bound };
}

/** Names an assignment statement binds: `a = ...`, `a: T = ...`, `a, b = ...`, `a = b = ...`. */
function assignedNames(text: string): string[] {
  const names: string[] = [];
  const annotated = new RegExp(`^(${IDENT})\\s*:[^=]*=(?!=)`).exec(text);
  if (annotated) return [annotated[1]!];
  let rest = text;
  for (;;) {
    const target = new RegExp(`^((?:${IDENT})(?:\\s*,\\s*${IDENT})*\\s*,?)\\s*=(?!=)`).exec(rest);
    if (!target) break;
    for (const name of target[1]!.split(",")) if (name.trim()) names.push(name.trim());
    rest = rest.slice(target[0].length).trimStart();
  }
  return names;
}

function moduleFacts(source: string): ModuleFacts {
  const bound = new Set<string>();
  const imports: ImportStatement[] = [];
  let dynamic = false;
  // The blocks the current line sits in: a def or class body binds nothing at module level; if, try and with do.
  const blocks: { indent: number; scoped: boolean }[] = [];
  for (const statement of logicalLines(source)) {
    while (blocks.length && statement.indent <= blocks[blocks.length - 1]!.indent) blocks.pop();
    const topLevel = blocks.every((block) => !block.scoped);
    // `if x: y = 1` on one line: the body after the colon is read as its own statement.
    const opener = BLOCK_OPENER.exec(statement.text);
    let text = statement.text;
    if (opener) {
      blocks.push({ indent: statement.indent, scoped: opener[1] === "def" || opener[1] === "class" });
      const def = DEF.exec(text);
      if (def && topLevel) {
        bound.add(def[1]!);
        if (def[1] === "__getattr__") dynamic = true;
      }
      const colon = text.lastIndexOf(":");
      if (opener[1] === "def" || opener[1] === "class" || colon < 0 || colon === text.length - 1) continue;
      text = text.slice(colon + 1).trim();
      if (!topLevel) continue;
    }
    const from = FROM_IMPORT.exec(text);
    if (from) {
      const { names, bound: as } = importedNames(from[3]!);
      imports.push({ level: from[1]!.length, module: (from[2] ?? "").replace(/\s+/g, ""), names, line: statement.line });
      if (topLevel) for (const name of as) if (name !== "*") bound.add(name);
      continue;
    }
    const plain = PLAIN_IMPORT.exec(text);
    if (plain) {
      for (const item of plain[1]!.split(",")) {
        const words = item.trim().split(/\s+/);
        const dotted = words[0] ?? "";
        imports.push({ level: 0, module: dotted, names: [], line: statement.line });
        if (topLevel) bound.add(words.length === 3 && words[1] === "as" ? words[2]! : dotted.split(".")[0]!);
      }
      continue;
    }
    if (topLevel) for (const name of assignedNames(text)) bound.add(name);
  }
  const lazy = dynamic ? lazyTable(source) : undefined;
  return { bound, imports, dynamic, ...(lazy ? { lazy } : {}) };
}

/** The .py files under `dir`, as paths relative to `root` with forward slashes. */
function pythonFiles(root: string, dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (name === "__pycache__") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) pythonFiles(root, path, out);
    else if (name.endsWith(".py")) out.push(relative(root, path).split(sep).join("/"));
  }
  return out;
}

/**
 * Findings for the package `top` under `sourceRoot` (the kit's `src/`), plus `extra` files that import it
 * (the kit's `sdk.py`, as paths relative to `extraRoot`). Empty when every import of the package resolves.
 */
export function pythonLinkFindings(sourceRoot: string, top: string, extra: { root: string; files: readonly string[] } = { root: sourceRoot, files: [] }): string[] {
  const packageDir = join(sourceRoot, top);
  if (!existsSync(packageDir)) return [`no package ${top} in ${sourceRoot}`];
  const files = pythonFiles(sourceRoot, packageDir);
  /** Dotted module name to its file, relative to sourceRoot. */
  const modules = new Map<string, string>();
  const packages = new Set<string>();
  for (const file of files) {
    const parts = file.slice(0, -3).split("/");
    if (parts[parts.length - 1] === "__init__") {
      parts.pop();
      packages.add(parts.join("."));
    }
    modules.set(parts.join("."), file);
  }
  const facts = new Map<string, ModuleFacts>();
  const factsOf = (module: string): ModuleFacts => {
    let known = facts.get(module);
    if (!known) {
      known = moduleFacts(readFileSync(join(sourceRoot, modules.get(module)!), "utf8"));
      facts.set(module, known);
    }
    return known;
  };
  const findings: string[] = [];
  const check = (label: string, ownPackage: string, statement: ImportStatement) => {
    let target: string;
    if (statement.level > 0) {
      const base = ownPackage.split(".");
      if (statement.level - 1 > base.length - 1) {
        findings.push(`${label}:${statement.line}: the relative import climbs above the package ${top}`);
        return;
      }
      const anchor = base.slice(0, base.length - (statement.level - 1));
      target = [...anchor, ...(statement.module ? statement.module.split(".") : [])].join(".");
    } else {
      if (statement.module !== top && !statement.module.startsWith(`${top}.`)) return;
      target = statement.module;
    }
    if (!modules.has(target)) {
      findings.push(`${label}:${statement.line}: no module ${target} (the kit wrote no ${target.split(".").join("/")}.py)`);
      return;
    }
    const known = factsOf(target);
    for (const name of statement.names) {
      if (name === "*" || known.bound.has(name) || modules.has(`${target}.${name}`)) continue;
      if (known.dynamic && (!known.lazy || known.lazy.has(name))) continue;
      findings.push(`${label}:${statement.line}: ${target} does not define ${name}${known.lazy ? " (nor lists it in _LAZY)" : ""}`);
    }
  };
  const packageOf = (module: string) => (packages.has(module) ? module : module.slice(0, Math.max(0, module.lastIndexOf("."))));
  for (const [module, file] of modules) {
    const known = factsOf(module);
    for (const statement of known.imports) check(`src/${file}`, packageOf(module), statement);
    // Each lazy entry is an import __getattr__ makes on first use: the submodule must define the name.
    for (const [name, entry] of known.lazy ?? []) {
      const dots = entry.module.length - entry.module.replace(/^\.+/, "").length;
      check(`src/${file}`, packageOf(module), { level: dots, module: entry.module.slice(dots), names: [name], line: entry.line });
    }
  }
  for (const file of extra.files) {
    const path = join(extra.root, file);
    if (!existsSync(path)) continue;
    for (const statement of moduleFacts(readFileSync(path, "utf8")).imports) if (statement.level === 0) check(file, "", statement);
  }
  return findings;
}
