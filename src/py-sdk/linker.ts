/**
 * Links tagged Python source blocks into two shapes of one SDK.
 *
 * The emitter writes the SDK as an ordered list of blocks, each tagged with the
 * package module it belongs to. From that one list this module produces:
 *
 * - the package: one file per module (`_client.py`, `resources/orders.py`, ...),
 *   each with exactly the imports its own code needs, computed here; and
 * - the single-file build: every block concatenated in the same order, used by
 *   tools that load one file (`sdk.py`, adapters, the drift lab).
 *
 * Both shapes carry the same code text, so a behavior proven on one holds on
 * the other. Only import lines differ.
 *
 * Layering: a module may import at runtime only from modules earlier in
 * `PY_MODULE_LAYERS`. A reference to a later module is annotation-only by
 * construction (for example a resource class naming its client type) and is
 * emitted under `if TYPE_CHECKING:`. A runtime reference that points upward is
 * an emitter bug and fails `import` in the package tests.
 */

import { assertImportableModule } from "./names.js";

export interface PyBlock {
  /** Module path inside the package, without `.py`: `_types`, `resources/orders`, `types/__init__`. */
  module: string;
  code: string;
}

const STDLIB_MODULES = ["asyncio", "base64", "hashlib", "hmac", "inspect", "json", "logging", "math", "os", "platform", "random", "secrets", "socket", "sys", "time", "uuid", "warnings", "httpx"];

const FROM_IMPORTS: Array<{ from: string; names: string[] }> = [
  { from: "contextvars", names: ["ContextVar"] },
  { from: "email.utils", names: ["parsedate_to_datetime"] },
  { from: "urllib.parse", names: ["SplitResult", "parse_qsl", "urlencode", "urljoin", "urlsplit", "urlunsplit"] },
  {
    from: "typing",
    names: [
      "TYPE_CHECKING", "Any", "AsyncGenerator", "AsyncIterator", "Awaitable", "Callable", "ClassVar", "Dict", "Generic", "Iterable", "Iterator", "List",
      "Literal", "Mapping", "NamedTuple", "Optional", "Tuple", "TypeVar", "Union", "cast",
    ],
  },
  { from: "typing_extensions", names: ["NotRequired", "TypedDict", "TypeIs"] },
];

/** Imports that bind an alias (`quote as _urlquote`) or a renamed third-party symbol. */
const ALIASED_IMPORTS: Array<{ from: string; name: string; alias: string }> = [
  { from: "urllib.parse", name: "quote", alias: "_urlquote" },
  { from: "pydantic", name: "BaseModel", alias: "_BaseModel" },
  { from: "pydantic", name: "ConfigDict", alias: "_ConfigDict" },
  { from: "pydantic", name: "Field", alias: "_Field" },
  { from: "pydantic", name: "ValidationError", alias: "_PydanticValidationError" },
  { from: "pydantic", name: "field_validator", alias: "_field_validator" },
];

const STDLIB_ORDER = ["__future__", "asyncio", "base64", "contextvars", "email.utils", "hashlib", "hmac", "inspect", "json", "logging", "math", "os", "platform", "random", "secrets", "socket", "sys", "time", "typing", "urllib.parse", "uuid", "warnings"];
const THIRD_PARTY_ORDER = ["httpx", "pydantic", "typing_extensions"];

const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g;

/**
 * Remove comments and plain string literals so a word inside a docstring or a
 * message never reads as a reference. f-strings keep their text: their
 * `{...}` fields are code.
 */
export function stripPythonLiterals(code: string): string {
  // Runs of plain code are sliced, not copied a character at a time, and joined once: the text can be a
  // whole SDK (Stripe's is 19 MB), where rebuilding the output for each literal was quadratic.
  const parts: string[] = [];
  let run = 0;
  let index = 0;
  while (index < code.length) {
    const char = code[index]!;
    if (char === "#") {
      parts.push(code.slice(run, index));
      const end = code.indexOf("\n", index);
      index = end === -1 ? code.length : end;
      run = index;
      continue;
    }
    if (char === "\"" || char === "'") {
      let prefixStart = index;
      while (prefixStart > 0 && /[rRbBuUfF]/.test(code[prefixStart - 1]!)) prefixStart -= 1;
      const prefix = code.slice(prefixStart, index).toLowerCase();
      // A prefix only counts when it is not the tail of a longer identifier.
      const realPrefix = prefixStart === 0 || !/[A-Za-z0-9_]/.test(code[prefixStart - 1]!) ? prefix : "";
      const triple = code.startsWith(char.repeat(3), index);
      const quote = triple ? char.repeat(3) : char;
      let end = index + quote.length;
      while (end < code.length) {
        if (code[end] === "\\" && !realPrefix.includes("r")) {
          end += 2;
          continue;
        }
        if (code.startsWith(quote, end)) break;
        if (!triple && code[end] === "\n") break;
        end += 1;
      }
      const body = code.slice(index + quote.length, end);
      // The prefix letters belong to the literal, not to the code before it.
      parts.push(code.slice(run, index - realPrefix.length));
      if (realPrefix.includes("f")) {
        // Keep only the replacement fields of an f-string.
        const fields = [...body.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1] ?? "").join(" ");
        parts.push(` ${fields} `);
      } else {
        parts.push(" \"\" ");
      }
      index = Math.min(code.length, end + quote.length);
      run = index;
      continue;
    }
    index += 1;
  }
  parts.push(code.slice(run));
  return parts.join("");
}

/** Top-level names a block binds: classes, functions, and module assignments. */
export function topLevelNames(code: string): Set<string> {
  const names = new Set<string>();
  for (const line of code.split("\n")) {
    if (!line || /^\s/.test(line)) continue;
    const def = /^(?:async\s+)?(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
    if (def?.[1]) {
      names.add(def[1]);
      continue;
    }
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=]+)?=(?!=)/.exec(line);
    if (assign?.[1]) names.add(assign[1]);
  }
  return names;
}

/** Bare identifier uses (not attribute reads like `x.name`, not keyword-argument names), in code already stripped of literals. */
function referencedNames(stripped: string): Set<string> {
  const used = new Set<string>();
  for (const match of stripped.matchAll(IDENT)) {
    const start = match.index ?? 0;
    const before = stripped.slice(Math.max(0, start - 1), start);
    if (before === ".") continue;
    used.add(match[0]);
  }
  return used;
}

function attributeModules(stripped: string): Set<string> {
  const used = new Set<string>();
  for (const name of STDLIB_MODULES) {
    if (new RegExp(`(?<![A-Za-z0-9_.])${name}\\.`).test(stripped)) used.add(name);
  }
  return used;
}

function dotted(module: string): string {
  return module.replace(/\/__init__$/, "").replaceAll("/", ".");
}

/** The relative `from` target that reaches `target` from inside `from`. */
export function relativeFrom(fromModule: string, target: string): string {
  const depth = fromModule.split("/").length - 1;
  return `${".".repeat(depth + 1)}${dotted(target)}`;
}

/** The import lines of code already stripped of literals. */
function renderExternalImports(stripped: string, extraTyping: string[] = []): string {
  const modules = attributeModules(stripped);
  const refs = referencedNames(stripped);
  const groups = new Map<string, Set<string>>();
  const add = (from: string, name: string) => {
    const set = groups.get(from) ?? new Set<string>();
    set.add(name);
    groups.set(from, set);
  };
  for (const { from, names } of FROM_IMPORTS) {
    for (const name of names) if (refs.has(name)) add(from, name);
  }
  for (const name of extraTyping) add("typing", name);
  for (const { from, name, alias } of ALIASED_IMPORTS) {
    if (refs.has(alias)) add(from, `${name} as ${alias}`);
  }
  const stdlib: string[] = [];
  const third: string[] = [];
  const lines = (from: string): string[] => {
    if (from === "__module__") return [];
    const names = [...(groups.get(from) ?? [])].sort((a, b) => a.replace(/ as .*/, "").localeCompare(b.replace(/ as .*/, "")));
    return names.length ? [`from ${from} import ${names.join(", ")}`] : [];
  };
  const plain = [...modules].filter((name) => name !== "httpx");
  // Class bodies whose fields shadow builtins (a field named \`object\`) spell builtins through this alias.
  if (new RegExp("(?<![A-Za-z0-9_.])_builtins\\.").test(stripped)) stdlib.push("import builtins as _builtins");
  for (const from of STDLIB_ORDER) {
    if (plain.includes(from)) stdlib.push(`import ${from}`);
    if (groups.has(from) && from !== "typing_extensions") stdlib.push(...lines(from));
  }
  for (const from of THIRD_PARTY_ORDER) {
    if (from === "httpx" && modules.has("httpx")) third.push("import httpx");
    if (from !== "httpx" && groups.has(from)) third.push(...lines(from));
  }
  return [stdlib.join("\n"), third.join("\n")].filter(Boolean).join("\n\n");
}

export interface LinkOptions {
  /** Runtime import layers, lowest first. Module paths as in `PyBlock.module`. */
  layers: string[];
  /** Module docstrings, by module path. */
  docs?: Record<string, string>;
  /** The single-file build's module docstring. */
  singleFileDoc?: string;
  /** Hand-written `__init__.py` bodies (re-export modules), by module path. Their imports are not linked. */
  verbatim?: Record<string, string>;
}

export interface LinkedSdk {
  /** One importable module holding every block, for tools that load a single file. */
  singleFile: string;
  /** Package files, keyed by path relative to the package root (`_client.py`). */
  modules: Record<string, string>;
  /** Which module defines each top-level name. */
  definedIn: Map<string, string>;
}

/**
 * `__all__` for a module whose underscore names other package modules import.
 * It is the module's interface: every public name it defines, plus the private
 * helpers the rest of the package uses. Listing them is what tells a type
 * checker such a helper is used, so strict mode does not report it as dead.
 * A module that shares no private name gets none, and keeps Python's default.
 */
function moduleAll(module: string, codes: string[], sharedNames: Set<string> | undefined): string | undefined {
  // A private module (`_utils`) is a helper library for the package: all of it is interface,
  // including a helper this particular API never calls.
  const libraryModule = (module.split("/").pop() ?? "").startsWith("_") && !module.endsWith("__init__");
  if (!libraryModule && ![...(sharedNames ?? [])].some((name) => name.startsWith("_"))) return undefined;
  const names: string[] = [];
  for (const code of codes) {
    for (const name of topLevelNames(code)) {
      if (names.includes(name)) continue;
      // A dunder (`__version__`) is listed only when another module imports it.
      if (name.startsWith("__") ? sharedNames?.has(name) : libraryModule || !name.startsWith("_") || sharedNames?.has(name)) names.push(name);
    }
  }
  if (!names.length) return undefined;
  return `__all__ = [\n${names.map((name) => `    ${JSON.stringify(name)},`).join("\n")}\n]`;
}

function layerOf(layers: string[], module: string): number {
  const exact = layers.indexOf(module);
  if (exact !== -1) return exact;
  // `resources/<name>` modules share the layer of the `resources/*` entry.
  const wildcard = layers.findIndex((entry) => entry.endsWith("/*") && module.startsWith(entry.slice(0, -1)));
  if (wildcard !== -1) return wildcard;
  throw new Error(`python module ${module} has no layer`);
}

export function linkPythonSdk(blocks: PyBlock[], options: LinkOptions): LinkedSdk {
  const byModule = new Map<string, string[]>();
  for (const block of blocks) {
    if (!block.code.trim()) continue;
    const list = byModule.get(block.module) ?? [];
    list.push(block.code.replace(/\s+$/, ""));
    byModule.set(block.module, list);
  }
  // A keyword segment links fine here and fails only at `import <pkg>`; refuse it while generating.
  for (const module of [...byModule.keys(), ...Object.keys(options.verbatim ?? {})]) assertImportableModule(module);
  const definedIn = new Map<string, string>();
  for (const [module, codes] of byModule) {
    for (const code of codes) {
      for (const name of topLevelNames(code)) {
        const previous = definedIn.get(name);
        if (previous && previous !== module) {
          throw new Error(`python name ${name} is defined in both ${previous} and ${module}`);
        }
        definedIn.set(name, module);
      }
    }
  }

  const imports = new Map<string, { runtime: Map<string, Set<string>>; typeOnly: Map<string, Set<string>> }>();
  /** Names each module's code is imported for, by the module that defines them. */
  const shared = new Map<string, Set<string>>();
  /** Each module's code without literals, read twice below. */
  const strippedBodies = new Map<string, string>();
  for (const [module, codes] of byModule) {
    const own = new Set<string>();
    for (const code of codes) for (const name of topLevelNames(code)) own.add(name);
    const stripped = stripPythonLiterals(codes.join("\n\n\n"));
    strippedBodies.set(module, stripped);
    const refs = referencedNames(stripped);
    const runtime = new Map<string, Set<string>>();
    const typeOnly = new Map<string, Set<string>>();
    const myLayer = layerOf(options.layers, module);
    for (const name of refs) {
      if (own.has(name)) continue;
      const home = definedIn.get(name);
      if (!home || home === module) continue;
      const target = layerOf(options.layers, home) < myLayer ? runtime : typeOnly;
      const set = target.get(home) ?? new Set<string>();
      set.add(name);
      target.set(home, set);
      const exported = shared.get(home) ?? new Set<string>();
      exported.add(name);
      shared.set(home, exported);
    }
    imports.set(module, { runtime, typeOnly });
  }
  // A verbatim module (the package `__init__`) imports by name too.
  for (const text of Object.values(options.verbatim ?? {})) {
    for (const match of text.matchAll(/^from \.([A-Za-z_.]*) import ([^\n(]+|\([^)]*\))/gm)) {
      const home = (match[1] ?? "").replaceAll(".", "/");
      const names = (match[2] ?? "").replace(/[()]/g, "").split(",").map((part) => part.trim().split(/\s+as\s+/)[0]?.trim() ?? "").filter(Boolean);
      const target = byModule.has(home) ? home : byModule.has(`${home}/__init__`) ? `${home}/__init__` : undefined;
      if (!target) continue;
      const exported = shared.get(target) ?? new Set<string>();
      for (const name of names) if (definedIn.get(name) === target) exported.add(name);
      shared.set(target, exported);
    }
  }

  const modules: Record<string, string> = {};
  for (const [module, codes] of byModule) {
    const body = codes.join("\n\n\n");
    const stripped = strippedBodies.get(module) ?? stripPythonLiterals(body);
    const refs = referencedNames(stripped);
    const { runtime, typeOnly } = imports.get(module)!;
    const internal = (map: Map<string, Set<string>>, indent: string) => [...map.entries()]
      .sort(([left], [right]) => layerOf(options.layers, left) - layerOf(options.layers, right) || left.localeCompare(right))
      .map(([home, names]) => `${indent}from ${relativeFrom(module, home)} import ${[...names].sort().join(", ")}`);
    const runtimeLines = internal(runtime, "");
    const typeLines = internal(typeOnly, "    ");
    const external = renderExternalImports(stripped, typeLines.length && !refs.has("TYPE_CHECKING") ? ["TYPE_CHECKING"] : []);
    const doc = options.docs?.[module];
    const header = [
      doc ? `"""${doc}"""` : undefined,
      "from __future__ import annotations",
      external || undefined,
      runtimeLines.length ? runtimeLines.join("\n") : undefined,
      typeLines.length ? `if TYPE_CHECKING:\n${typeLines.join("\n")}` : undefined,
      moduleAll(module, codes, shared.get(module)),
    ].filter((part): part is string => Boolean(part));
    modules[`${module}.py`] = `${header.join("\n\n")}\n\n\n${body}\n`;
  }
  for (const [module, text] of Object.entries(options.verbatim ?? {})) {
    modules[`${module}.py`] = text.endsWith("\n") ? text : `${text}\n`;
  }

  const allCode = blocks.filter((block) => block.code.trim()).map((block) => block.code.replace(/\s+$/, "")).join("\n\n\n");
  const singleHeader = [
    "from __future__ import annotations",
    options.singleFileDoc ? `# ${options.singleFileDoc}` : undefined,
    renderExternalImports(stripPythonLiterals(allCode)),
  ].filter((part): part is string => Boolean(part));
  const singleFile = `${singleHeader.join("\n\n")}\n\n\n${allCode}\n`;
  return { singleFile, modules, definedIn };
}
