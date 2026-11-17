import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import type { CallIssue } from "./check-http.js";
import { dictSpans, PY_UNKNOWN, readPythonScript, type PyArg, type PyCall, type PyScript } from "./py-parse.js";
import { isValuePlaceholder, nearestName } from "./spec.js";
import type { TextEdit } from "./types.js";

/**
 * A static index of a Python SDK's source: modules, classes (with nested
 * classes, TypedDict fields, instance attributes and properties), and method
 * signatures. Enough to follow `client.emails.send(...)` or
 * `resend.Emails.send(params)` to a `def` and check the arguments.
 */

export interface PyParam {
  name: string;
  kind: "positional" | "keyword" | "varargs" | "kwargs";
  hasDefault: boolean;
  annotation?: string;
}

export interface PyFunction {
  name: string;
  params: PyParam[];
  decorators: string[];
  returns?: string;
  file: string;
  line: number;
}

export interface PyClass {
  name: string;
  module: string;
  bases: string[];
  fields: Map<string, { annotation: string; required: boolean }>;
  methods: Map<string, PyFunction>;
  /** Instance attributes from `self.x = Cls(...)` or `self.x: Cls`. Value is a type expression. */
  attrs: Map<string, string>;
  classes: Map<string, PyClass>;
  /** Class-level `Name = Other` aliases. */
  aliases: Map<string, string>;
  total: boolean;
  dynamic: boolean;
  parent?: PyClass;
  file: string;
  line: number;
}

export interface PyModule {
  name: string;
  file: string;
  classes: Map<string, PyClass>;
  functions: Map<string, PyFunction>;
  imports: Map<string, { module: string; name?: string }>;
  aliases: Map<string, string>;
}

export interface PySdkIndex {
  packageName: string;
  root: string;
  modules: Map<string, PyModule>;
}

interface LogicalLine {
  text: string;
  indent: number;
  line: number;
}

function logicalLines(source: string): LogicalLine[] {
  const out: LogicalLine[] = [];
  const physical = source.split(/\r?\n/);
  let buffer = "";
  let indent = 0;
  let startLine = 0;
  let depth = 0;
  let inTriple: string | undefined;
  for (let n = 0; n < physical.length; n += 1) {
    const raw = physical[n]!;
    let text = "";
    let i = 0;
    if (!buffer && !inTriple) {
      indent = /^\s*/.exec(raw)![0].replace(/\t/g, "    ").length;
      startLine = n + 1;
    }
    while (i < raw.length) {
      if (inTriple) {
        const end = raw.indexOf(inTriple, i);
        if (end === -1) {
          i = raw.length;
          continue;
        }
        i = end + 3;
        inTriple = undefined;
        text += '""';
        continue;
      }
      const ch = raw[i]!;
      if (ch === "#") break;
      if (raw.startsWith('"""', i) || raw.startsWith("'''", i)) {
        inTriple = raw.slice(i, i + 3);
        i += 3;
        continue;
      }
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < raw.length && raw[j] !== ch) j += raw[j] === "\\" ? 2 : 1;
        text += raw.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      if ("([{".includes(ch)) depth += 1;
      if (")]}".includes(ch)) depth = Math.max(0, depth - 1);
      text += ch;
      i += 1;
    }
    buffer += ` ${text.trim()}`;
    if (inTriple || depth > 0 || buffer.endsWith("\\")) {
      buffer = buffer.replace(/\\$/, "");
      continue;
    }
    const joined = buffer.trim();
    if (joined && joined !== '""') out.push({ text: joined, indent, line: startLine });
    buffer = "";
  }
  return out;
}

function splitTopLevel(text: string, separator = ","): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  let quote: string | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      current += ch;
      if (ch === quote && text[i - 1] !== "\\") quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if ("([{".includes(ch)) depth += 1;
    if (")]}".includes(ch)) depth -= 1;
    if (ch === separator && depth === 0) {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

function parseParams(list: string): PyParam[] {
  const params: PyParam[] = [];
  let keywordOnly = false;
  for (const raw of splitTopLevel(list)) {
    if (raw === "/") continue;
    if (raw === "*") {
      keywordOnly = true;
      continue;
    }
    const eq = splitTopLevel(raw, "=");
    const head = eq[0]!;
    const hasDefault = eq.length > 1;
    const colon = head.indexOf(":");
    let name = (colon === -1 ? head : head.slice(0, colon)).trim();
    const annotation = colon === -1 ? undefined : head.slice(colon + 1).trim();
    let kind: PyParam["kind"] = keywordOnly ? "keyword" : "positional";
    if (name.startsWith("**")) {
      kind = "kwargs";
      name = name.slice(2);
    } else if (name.startsWith("*")) {
      kind = "varargs";
      name = name.slice(1);
      keywordOnly = true;
    }
    params.push({ name, kind, hasDefault, annotation });
  }
  return params;
}

function functionalTypedDict(text: string, module: string, file: string, line: number): PyClass | undefined {
  const match = /^(\w+)\s*=\s*(?:typing\.|typing_extensions\.)?TypedDict\(\s*["'](\w+)["']\s*,\s*\{(.*)\}\s*,?\s*(?:total\s*=\s*(True|False)\s*,?\s*)?\)$/.exec(text);
  if (!match) return undefined;
  const total = match[4] !== "False";
  const cls = emptyClass(match[1]!, module, file, line);
  cls.bases = ["TypedDict"];
  cls.total = total;
  for (const entry of splitTopLevel(match[3]!)) {
    const kv = /^["']([^"']+)["']\s*:\s*(.+)$/.exec(entry);
    if (kv) cls.fields.set(kv[1]!, { annotation: kv[2]!, required: fieldRequired(kv[2]!, total) });
  }
  return cls;
}

function fieldRequired(annotation: string, total: boolean): boolean {
  if (/^(typing\.|typing_extensions\.)?NotRequired\[/.test(annotation)) return false;
  if (/^(typing\.|typing_extensions\.)?Required\[/.test(annotation)) return true;
  return total;
}

function emptyClass(name: string, module: string, file: string, line: number): PyClass {
  return { name, module, bases: [], fields: new Map(), methods: new Map(), attrs: new Map(), classes: new Map(), aliases: new Map(), total: true, dynamic: false, file, line };
}

function moduleNameOf(root: string, packageName: string, file: string): string {
  const rel = relative(root, file).replace(/\.pyi?$/, "").split("/");
  if (rel.at(-1) === "__init__") rel.pop();
  return [packageName, ...rel].join(".");
}

export function parsePythonModule(source: string, name: string, file: string): PyModule {
  const module: PyModule = { name, file, classes: new Map(), functions: new Map(), imports: new Map(), aliases: new Map() };
  const stack: { indent: number; cls?: PyClass; fn?: PyFunction; init?: boolean }[] = [];
  let decorators: string[] = [];
  for (const line of logicalLines(source)) {
    while (stack.length && line.indent <= stack.at(-1)!.indent) stack.pop();
    const top = stack.at(-1);
    const text = line.text;
    if (text.startsWith("@")) {
      decorators.push(text.slice(1).replace(/\(.*$/, "").trim());
      continue;
    }
    const classMatch = /^class\s+(\w+)\s*(?:\((.*)\))?\s*:/.exec(text);
    if (classMatch && (!top || top.cls && !top.fn)) {
      const cls = emptyClass(classMatch[1]!, name, file, line.line);
      const bases = splitTopLevel(classMatch[2] ?? "");
      cls.bases = bases.filter((base) => !base.includes("="));
      if (bases.some((base) => /total\s*=\s*False/.test(base))) cls.total = false;
      if (top?.cls) {
        cls.parent = top.cls;
        top.cls.classes.set(cls.name, cls);
      } else module.classes.set(cls.name, cls);
      stack.push({ indent: line.indent, cls });
      decorators = [];
      continue;
    }
    const defMatch = /^(?:async\s+)?def\s+(\w+)\s*\((.*)\)\s*(?:->\s*(.+?))?\s*:/.exec(text);
    if (defMatch) {
      const fn: PyFunction = { name: defMatch[1]!, params: parseParams(defMatch[2] ?? ""), decorators, returns: defMatch[3]?.trim(), file, line: line.line };
      decorators = [];
      if (top?.cls && !top.fn) {
        const existing = top.cls.methods.get(fn.name);
        // Overloads: keep the widest signature (most params) as the one we check against.
        if (!existing || fn.decorators.includes("overload") === false || existing.params.length < fn.params.length) top.cls.methods.set(fn.name, fn);
        if (fn.name === "__getattr__") top.cls.dynamic = true;
        stack.push({ indent: line.indent, cls: top.cls, fn, init: fn.name === "__init__" });
      } else if (!top) {
        module.functions.set(fn.name, fn);
        stack.push({ indent: line.indent, fn });
      } else stack.push({ indent: line.indent, fn });
      continue;
    }
    decorators = [];
    if (top?.fn && top.init && top.cls) {
      const attr = /^self\.(\w+)\s*(?::\s*([^=]+?))?\s*=\s*(.+)$/.exec(text);
      if (attr) {
        const ctor = /^([\w.]+)\s*\(/.exec(attr[3]!.trim())?.[1];
        top.cls.attrs.set(attr[1]!, (attr[2] ?? ctor ?? "").trim());
      }
      continue;
    }
    if (top?.fn) continue;
    if (top?.cls) {
      const field = /^(\w+)\s*:\s*([^=]+?)(?:\s*=\s*(.+))?$/.exec(text);
      if (field && !text.startsWith("return")) {
        top.cls.fields.set(field[1]!, { annotation: field[2]!.trim(), required: field[3] === undefined && fieldRequired(field[2]!.trim(), top.cls.total) });
        continue;
      }
      const alias = /^(\w+)\s*=\s*([A-Za-z_][\w.]*)$/.exec(text);
      if (alias) {
        top.cls.aliases.set(alias[1]!, alias[2]!);
        continue;
      }
      const typed = functionalTypedDict(text, name, file, line.line);
      if (typed) {
        typed.parent = top.cls;
        top.cls.classes.set(typed.name, typed);
      }
      continue;
    }
    const fromImport = /^from\s+(\.*[\w.]*)\s+import\s+\(?(.+?)\)?$/.exec(text);
    if (fromImport) {
      const target = resolveRelative(name, fromImport[1]!, file.endsWith("__init__.py") || file.endsWith("__init__.pyi"));
      for (const part of splitTopLevel(fromImport[2]!)) {
        const pieces = part.split(/\s+as\s+/);
        const imported = pieces[0]!.trim();
        const local = (pieces[1] ?? imported).trim();
        if (imported === "*") continue;
        module.imports.set(local, { module: target, name: imported });
      }
      continue;
    }
    const plainImport = /^import\s+(.+)$/.exec(text);
    if (plainImport) {
      for (const part of splitTopLevel(plainImport[1]!)) {
        const pieces = part.split(/\s+as\s+/);
        const mod = pieces[0]!.trim();
        module.imports.set((pieces[1] ?? mod.split(".")[0]!).trim(), { module: pieces[1] ? mod : mod.split(".")[0]! });
      }
      continue;
    }
    const typed = functionalTypedDict(text, name, file, line.line);
    if (typed) {
      module.classes.set(typed.name, typed);
      continue;
    }
    const alias = /^(\w+)\s*=\s*([A-Za-z_][\w.]*)$/.exec(text);
    if (alias) module.aliases.set(alias[1]!, alias[2]!);
  }
  return module;
}

function resolveRelative(current: string, spec: string, isPackage: boolean): string {
  if (!spec.startsWith(".")) return spec;
  const dots = /^\.+/.exec(spec)![0].length;
  const rest = spec.slice(dots);
  const parts = current.split(".");
  const base = isPackage ? parts : parts.slice(0, -1);
  const up = base.slice(0, base.length - (dots - 1));
  return [...up, ...(rest ? rest.split(".") : [])].join(".");
}

const SKIP_PY_DIRS = new Set(["tests", "test", "examples", "docs", "__pycache__", ".venv", "venv", "node_modules", "build", "dist"]);

/** Find the importable package under a folder and index every module in it. */
export function indexPythonSdk(path: string, packageOverride?: string): PySdkIndex {
  const dir = resolve(path);
  let root = dir;
  let packageName = packageOverride ?? basename(dir);
  if (existsSync(dir) && statSync(dir).isFile()) {
    root = dir;
    packageName = packageOverride ?? basename(dir).replace(/\.pyi?$/, "");
    const module = parsePythonModule(readFileSync(dir, "utf8"), packageName, dir);
    return { packageName, root: dir, modules: new Map([[packageName, module]]) };
  }
  if (!existsSync(join(dir, "__init__.py")) && !existsSync(join(dir, "__init__.pyi"))) {
    const candidates = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !SKIP_PY_DIRS.has(entry.name) && !entry.name.startsWith(".") && (existsSync(join(dir, entry.name, "__init__.py")) || existsSync(join(dir, entry.name, "__init__.pyi"))))
      .map((entry) => entry.name);
    const src = join(dir, "src");
    if (!candidates.length && existsSync(src)) return indexPythonSdk(src, packageOverride);
    const singleFiles = readdirSync(dir).filter((file) => /\.pyi?$/.test(file) && file !== "setup.py");
    if (!candidates.length && singleFiles.length === 1) return indexPythonSdk(join(dir, singleFiles[0]!), packageOverride);
    if (!candidates.length && singleFiles.includes("sdk.py")) {
      const module = parsePythonModule(readFileSync(join(dir, "sdk.py"), "utf8"), packageOverride ?? "sdk", join(dir, "sdk.py"));
      return { packageName: module.name, root: dir, modules: new Map([[module.name, module]]) };
    }
    const chosen = packageOverride && candidates.includes(packageOverride) ? packageOverride : candidates[0];
    if (!chosen) throw new Error(`no Python package (a folder with __init__.py) found in ${path}`);
    root = join(dir, chosen);
    packageName = packageOverride ?? chosen;
  }
  const modules = new Map<string, PyModule>();
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_PY_DIRS.has(entry.name) && !entry.name.startsWith(".")) walk(full);
        continue;
      }
      if (!/\.pyi?$/.test(entry.name)) continue;
      const name = moduleNameOf(root, packageName, full);
      if (modules.has(name) && entry.name.endsWith(".py")) continue;
      modules.set(name, parsePythonModule(readFileSync(full, "utf8"), name, full));
    }
  };
  walk(root);
  return { packageName, root, modules };
}

/** What a dotted expression points at while we walk it. */
type Target =
  | { kind: "module"; module: PyModule }
  | { kind: "class"; cls: PyClass }
  | { kind: "instance"; cls: PyClass }
  | { kind: "function"; fn: PyFunction; owner?: PyClass; bound: boolean }
  | { kind: "unknown"; why: string };

function lookupName(index: PySdkIndex, module: PyModule, name: string, depth = 0): Target {
  if (depth > 12) return { kind: "unknown", why: `${name} resolves in a loop` };
  const cls = module.classes.get(name);
  if (cls) return { kind: "class", cls };
  const fn = module.functions.get(name);
  if (fn) return { kind: "function", fn, bound: false };
  const imported = module.imports.get(name);
  if (imported) {
    if (imported.name) {
      const sub = index.modules.get(`${imported.module}.${imported.name}`);
      const target = index.modules.get(imported.module);
      if (target) {
        const found = lookupName(index, target, imported.name, depth + 1);
        if (found.kind !== "unknown") return found;
      }
      if (sub) return { kind: "module", module: sub };
      return { kind: "unknown", why: `${name} comes from ${imported.module}, outside the SDK source` };
    }
    const mod = index.modules.get(imported.module);
    if (mod) return { kind: "module", module: mod };
    return { kind: "unknown", why: `${imported.module} is outside the SDK source` };
  }
  const alias = module.aliases.get(name);
  if (alias) return resolveDotted(index, module, alias, undefined, depth + 1);
  const sub = index.modules.get(`${module.name}.${name}`);
  if (sub) return { kind: "module", module: sub };
  return { kind: "unknown", why: `${name} not found` };
}

function resolveDotted(index: PySdkIndex, module: PyModule, dotted: string, scope: PyClass | undefined, depth = 0): Target {
  const parts = dotted.split(".");
  let target: Target | undefined;
  for (let s = scope; s && !target; s = s.parent) {
    const nested = s.classes.get(parts[0]!);
    if (nested) target = { kind: "class", cls: nested };
  }
  target ??= lookupName(index, module, parts[0]!, depth);
  for (const part of parts.slice(1)) {
    if (target.kind === "unknown") return target;
    target = member(index, target, part, true).target;
  }
  return target;
}

function moduleOf(index: PySdkIndex, cls: PyClass): PyModule {
  return index.modules.get(cls.module)!;
}

/** The class a type annotation names, peeling Optional, Union with sentinels, quotes, Unpack and NotRequired. */
function annotationClass(index: PySdkIndex, cls: PyClass | undefined, module: PyModule, annotation: string | undefined): PyClass | undefined {
  if (!annotation) return undefined;
  let text = annotation.trim().replace(/^["']|["']$/g, "");
  for (;;) {
    const wrapped = /^(?:typing\.|typing_extensions\.|t\.)?(Optional|NotRequired|Required|Unpack|Annotated)\[(.*)\]$/.exec(text);
    if (wrapped) {
      text = splitTopLevel(wrapped[2]!)[0]!.replace(/^["']|["']$/g, "");
      continue;
    }
    const union = /^(?:typing\.)?Union\[(.*)\]$/.exec(text);
    const parts = union ? splitTopLevel(union[1]!) : splitTopLevel(text, "|");
    if (parts.length > 1) {
      const real = parts.map((part) => part.trim().replace(/^["']|["']$/g, "")).filter((part) => !/^(None|_NotGiven|NotGiven|Omit|_Omit)$/.test(part));
      if (real.length !== 1) return undefined;
      text = real[0]!;
      continue;
    }
    break;
  }
  if (!/^[A-Za-z_][\w.]*$/.test(text)) return undefined;
  const target = resolveDotted(index, module, text, cls);
  return target.kind === "class" || target.kind === "instance" ? target.cls : undefined;
}

function literalValues(annotation: string | undefined): string[] | undefined {
  if (!annotation) return undefined;
  const all: string[] = [];
  let found = false;
  for (const match of annotation.matchAll(/Literal\[([^\]]*)\]/g)) {
    found = true;
    for (const part of splitTopLevel(match[1]!)) {
      const value = /^["'](.*)["']$/.exec(part.trim())?.[1];
      if (value === undefined) return undefined;
      all.push(value);
    }
  }
  if (!found) return undefined;
  // `Union[Literal[...], str]` is open: any string goes.
  const rest = annotation.replace(/Literal\[[^\]]*\]/g, "").replace(/\b(Union|Optional|NotRequired|Required|_NotGiven|NotGiven|None|typing|typing_extensions)\b/g, "");
  if (/\b(str|Any|object)\b/.test(rest)) return undefined;
  return all;
}

function basesOf(index: PySdkIndex, cls: PyClass, seen = new Set<PyClass>()): PyClass[] {
  if (seen.has(cls)) return [];
  seen.add(cls);
  const out: PyClass[] = [cls];
  for (const base of cls.bases) {
    const resolved = annotationClass(index, cls.parent, moduleOf(index, cls), base);
    if (resolved) out.push(...basesOf(index, resolved, seen));
  }
  return out;
}

function unresolvedBase(index: PySdkIndex, cls: PyClass): boolean {
  return cls.bases.some((base) => {
    const plain = base.replace(/\[.*$/, "");
    if (/^(object|TypedDict|Generic|Protocol|BaseModel|BaseResponse|Enum|str|int|dict|NamedTuple|typing\.\w+|typing_extensions\.\w+|ABC|abc\.ABC)$/.test(plain)) return false;
    return !annotationClass(index, cls.parent, moduleOf(index, cls), plain);
  });
}

function memberNames(index: PySdkIndex, target: Target): string[] {
  if (target.kind === "module") return [...target.module.classes.keys(), ...target.module.functions.keys(), ...target.module.imports.keys(), ...target.module.aliases.keys()];
  if (target.kind === "class" || target.kind === "instance") {
    const out = new Set<string>();
    for (const cls of basesOf(index, target.cls)) {
      for (const name of [...cls.methods.keys(), ...cls.attrs.keys(), ...cls.classes.keys(), ...cls.aliases.keys(), ...cls.fields.keys()]) if (!name.startsWith("_")) out.add(name);
    }
    return [...out];
  }
  return [];
}

function member(index: PySdkIndex, target: Target, name: string, typeContext = false): { target: Target; found: boolean } {
  if (target.kind === "module") {
    const found = lookupName(index, target.module, name);
    return { target: found, found: found.kind !== "unknown" || !/not found$/.test(found.why) };
  }
  if (target.kind === "class" || target.kind === "instance") {
    const chain = basesOf(index, target.cls);
    for (const cls of chain) {
      const module = moduleOf(index, cls);
      const nested = cls.classes.get(name);
      if (nested) return { target: { kind: "class", cls: nested }, found: true };
      const alias = cls.aliases.get(name);
      if (alias) return { target: resolveDotted(index, module, alias, cls), found: true };
      const method = cls.methods.get(name);
      if (method) {
        if (method.decorators.some((d) => /^(property|cached_property|functools\.cached_property)$/.test(d))) {
          const returned = annotationClass(index, cls, module, method.returns);
          return { target: returned ? { kind: "instance", cls: returned } : { kind: "unknown", why: `${name} returns ${method.returns ?? "an unannotated value"}` }, found: true };
        }
        const bound = target.kind === "instance" || method.decorators.some((d) => d === "classmethod" || d === "staticmethod");
        return { target: { kind: "function", fn: method, owner: cls, bound }, found: true };
      }
      const attr = cls.attrs.get(name);
      if (attr !== undefined) {
        const resolved = annotationClass(index, cls, module, attr);
        return { target: resolved ? { kind: "instance", cls: resolved } : { kind: "unknown", why: `${name} has type ${attr || "unknown"}` }, found: true };
      }
      const field = cls.fields.get(name);
      if (field) {
        const resolved = annotationClass(index, cls, module, field.annotation);
        const kind = typeContext ? "class" : "instance";
        return { target: resolved ? { kind, cls: resolved } : { kind: "unknown", why: `${name} has type ${field.annotation}` }, found: true };
      }
    }
    if (chain.some((cls) => cls.dynamic) || chain.some((cls) => unresolvedBase(index, cls))) return { target: { kind: "unknown", why: `${target.cls.name} has members defined outside the SDK source` }, found: true };
    return { target: { kind: "unknown", why: `${name} not found` }, found: false };
  }
  return { target: { kind: "unknown", why: "not followed" }, found: true };
}

function typedDictFields(index: PySdkIndex, cls: PyClass): Map<string, { annotation: string; required: boolean; owner: PyClass }> | undefined {
  const chain = basesOf(index, cls);
  if (!chain.some((c) => c.bases.some((base) => /TypedDict/.test(base)))) return undefined;
  // A base we could not read may declare more keys; say nothing rather than guess.
  if (chain.some((c) => unresolvedBase(index, c))) return undefined;
  const out = new Map<string, { annotation: string; required: boolean; owner: PyClass }>();
  for (const c of [...chain].reverse()) for (const [name, field] of c.fields) out.set(name, { ...field, owner: c });
  return out;
}

function checkDict(
  index: PySdkIndex,
  value: unknown,
  cls: PyClass,
  label: string,
  issues: CallIssue[],
  fallbackOffset: number,
): void {
  const fields = typedDictFields(index, cls);
  if (!fields || !value || typeof value !== "object" || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  const spans = dictSpans.get(record);
  for (const [key, item] of Object.entries(record)) {
    const field = fields.get(key);
    const span = spans?.keys.get(key);
    if (!field) {
      const suggestion = nearestName(key, [...fields.keys()].filter((name) => !(name in record)));
      const edits: TextEdit[] | undefined = span && suggestion ? [{ start: span.start + 1, end: span.end - 1, text: suggestion }] : undefined;
      issues.push({ kind: "unknown-sdk-argument", severity: "error", message: `${label}: key "${key}" is not a field of ${cls.name}${suggestion ? `; did you mean "${suggestion}"?` : ""}`, found: key, expected: suggestion, offset: span?.start ?? fallbackOffset, line: 0, edits });
      continue;
    }
    const allowed = literalValues(field.annotation);
    if (allowed && typeof item === "string" && !isValuePlaceholder(item) && !allowed.includes(item)) {
      issues.push({ kind: "invalid-sdk-value", severity: "error", message: `${label}: "${key}" is "${item}"; ${cls.name} allows ${allowed.join(", ")}`, found: item, expected: allowed.join(", "), offset: span?.start ?? fallbackOffset, line: 0 });
    }
    const nested = annotationClass(index, field.owner, moduleOf(index, field.owner), field.annotation);
    if (nested && item && typeof item === "object" && !Array.isArray(item)) checkDict(index, item, nested, label, issues, span?.start ?? fallbackOffset);
  }
  if (spans?.open) return;
  for (const [name, field] of fields) {
    if (!field.required || name in record) continue;
    if (Object.keys(record).some((key) => !fields.has(key) && nearestName(key, [name]) === name)) continue;
    const edits: TextEdit[] | undefined = spans ? [{ start: spans.start + 1, end: spans.start + 1, text: `"${name}": "<${name}>", ` }] : undefined;
    issues.push({ kind: "missing-sdk-argument", severity: "error", message: `${label}: required key "${name}" of ${cls.name} is missing`, expected: name, offset: spans?.start ?? fallbackOffset, line: 0, edits });
  }
}

/** Returns the spread argument (`*args`, `**params`) when one hides what is passed, so the caller can say the call was not fully checked. */
function checkArguments(index: PySdkIndex, call: PyCall, fn: PyFunction, owner: PyClass | undefined, bound: boolean, label: string, issues: CallIssue[]): PyArg | undefined {
  const params = fn.params.filter((param, i) => !(i === 0 && (bound || fn.name === "__init__") && (param.name === "self" || param.name === "cls")));
  const positional = params.filter((param) => param.kind === "positional");
  const keywordable = params.filter((param) => param.kind === "positional" || param.kind === "keyword");
  const varargs = params.some((param) => param.kind === "varargs");
  const kwargs = params.find((param) => param.kind === "kwargs");
  const module = owner ? moduleOf(index, owner) : undefined;
  const given = new Set<string>();
  let spread: PyArg | undefined;
  call.args.forEach((arg: PyArg, i) => {
    if (arg.star) {
      spread ??= arg;
      return;
    }
    if (!arg.name) {
      const param = positional[i];
      if (!param) {
        if (!varargs) issues.push({ kind: "unknown-sdk-argument", severity: "error", message: `${label} takes ${positional.length} positional argument${positional.length === 1 ? "" : "s"}; the example passes more`, offset: arg.start, line: 0 });
        return;
      }
      given.add(param.name);
      const cls = module ? annotationClass(index, owner, module, param.annotation) : undefined;
      if (cls && arg.value !== PY_UNKNOWN) checkDict(index, arg.value, cls, label, issues, arg.start);
      return;
    }
    const param = keywordable.find((candidate) => candidate.name === arg.name);
    if (!param) {
      const unpacked = kwargs?.annotation && /Unpack\[/.test(kwargs.annotation) && module ? annotationClass(index, owner, module, kwargs.annotation) : undefined;
      if (unpacked) {
        const fields = typedDictFields(index, unpacked);
        if (fields?.has(arg.name)) {
          given.add(arg.name);
          return;
        }
      } else if (kwargs) {
        given.add(arg.name);
        return;
      }
      const suggestion = nearestName(arg.name, keywordable.map((candidate) => candidate.name).filter((name) => !call.args.some((other) => other.name === name)));
      issues.push({
        kind: "unknown-sdk-argument",
        severity: "error",
        message: `${label} has no parameter ${arg.name}${suggestion ? `; did you mean ${suggestion}?` : ""}`,
        found: arg.name,
        expected: suggestion,
        offset: arg.nameStart ?? arg.start,
        line: 0,
        edits: suggestion && arg.nameStart !== undefined ? [{ start: arg.nameStart, end: arg.nameEnd!, text: suggestion }] : undefined,
      });
      return;
    }
    given.add(param.name);
    const allowed = literalValues(param.annotation);
    if (allowed && typeof arg.value === "string" && !isValuePlaceholder(arg.value) && !allowed.includes(arg.value)) {
      issues.push({ kind: "invalid-sdk-value", severity: "error", message: `${label}: ${arg.name}="${arg.value}"; allowed values are ${allowed.join(", ")}`, found: arg.value, expected: allowed.join(", "), offset: arg.start, line: 0 });
    }
    const cls = module ? annotationClass(index, owner, module, param.annotation) : undefined;
    if (cls && arg.value !== PY_UNKNOWN) checkDict(index, arg.value, cls, label, issues, arg.start);
  });
  if (spread) return spread;
  for (const param of params) {
    if (param.hasDefault || param.kind === "varargs" || param.kind === "kwargs" || given.has(param.name)) continue;
    if (call.args.some((arg) => arg.name && !keywordable.some((candidate) => candidate.name === arg.name) && nearestName(arg.name, [param.name]) === param.name)) continue;
    const insertAt = call.closeParen;
    const prefix = call.args.length ? ", " : "";
    issues.push({ kind: "missing-sdk-argument", severity: "error", message: `${label} requires ${param.name}`, expected: param.name, offset: call.start, line: 0, edits: [{ start: insertAt, end: insertAt, text: `${prefix}${param.name}="<${param.name}>"` }] });
  }
  return undefined;
}

export interface PyExampleOutcome {
  sdk?: string;
  sdkCalls: number;
  /** Method and function calls whose arguments were checked in full (constructors not counted). */
  followed: number;
  /** Calls on the SDK that were seen but not checked, each with the reason. */
  unfollowed: string[];
  issues: CallIssue[];
  skipped?: string;
  imported: string[];
}

/** Check one Python example's SDK calls against the indexed SDK packages. `code` is the example, to see calls chained on a constructor. */
export function checkPythonSdkCalls(script: PyScript, sdks: PySdkIndex[], code?: string): PyExampleOutcome {
  const imported = script.imports.map((item) => item.module);
  const outcome: PyExampleOutcome = { sdkCalls: 0, followed: 0, unfollowed: [], issues: [], imported };
  const roots = new Map<string, { index: PySdkIndex; target: Target }>();
  for (const item of script.imports) {
    const top = item.module.split(".")[0]!;
    const index = sdks.find((sdk) => sdk.packageName === top);
    if (!index) continue;
    outcome.sdk = index.packageName;
    const mod = index.modules.get(item.module) ?? index.modules.get(index.packageName);
    if (!mod) continue;
    if (item.name) {
      const target = lookupName(index, mod, item.name);
      if (target.kind === "unknown" && /not found$/.test(target.why)) {
        const suggestion = nearestName(item.name, memberNames(index, { kind: "module", module: mod }));
        outcome.issues.push({
          kind: "unknown-sdk-method",
          severity: "error",
          message: `${index.packageName}: ${item.module} has no export ${item.name}${suggestion ? `; did you mean ${suggestion}?` : ""}`,
          found: item.name,
          expected: suggestion,
          offset: item.start ?? 0,
          line: 0,
          edits: suggestion && item.start !== undefined ? [{ start: item.start, end: item.end!, text: suggestion }] : undefined,
        });
      }
      roots.set(item.local, { index, target });
    }
    else roots.set(item.local, { index, target: { kind: "module", module: item.local === top ? index.modules.get(index.packageName)! : mod } });
  }
  if (!roots.size) return outcome;
  const results = new Map<string, { index: PySdkIndex; cls: PyClass }>();
  const walk = (call: PyCall): { index: PySdkIndex; target: Target } | undefined => {
    const root = roots.get(call.chain[0]!);
    if (!root) return undefined;
    let target = root.target;
    const label = call.chain.join(".");
    for (let i = 1; i < call.chain.length; i += 1) {
      if (target.kind === "unknown" || target.kind === "function") return { index: root.index, target: { kind: "unknown", why: "not followed" } };
      const step = member(root.index, target, call.chain[i]!);
      if (!step.found) {
        const suggestion = nearestName(call.chain[i]!, memberNames(root.index, target));
        const span = call.chainSpans[i]!;
        outcome.issues.push({
          kind: "unknown-sdk-method",
          severity: "error",
          message: `${root.index.packageName}: ${call.chain.slice(0, i + 1).join(".")} does not exist${suggestion ? `; did you mean ${[...call.chain.slice(0, i), suggestion].join(".")}?` : ""}`,
          found: call.chain[i],
          expected: suggestion,
          offset: span.start,
          line: 0,
          edits: suggestion ? [{ start: span.start, end: span.end, text: suggestion }] : undefined,
        });
        return { index: root.index, target: { kind: "unknown", why: "unknown member" } };
      }
      target = step.target;
    }
    outcome.sdkCalls += 1;
    if (target.kind === "function") {
      const spread = checkArguments(root.index, call, target.fn, target.owner, target.bound, `${root.index.packageName}: ${label}`, outcome.issues);
      if (spread) outcome.unfollowed.push(`${label} takes ${spread.star}${code ? code.slice(spread.start, spread.end).replace(/^\*+/, "") : "..."}, whose keys were not checked`);
      else outcome.followed += 1;
    }
    if (target.kind === "class") {
      const init = basesOf(root.index, target.cls).map((cls) => cls.methods.get("__init__")).find(Boolean);
      if (init) checkArguments(root.index, call, init, target.cls, true, `${root.index.packageName}: ${label}`, outcome.issues);
      // `Parcel(api_key=...).messages.send(...)`: the call on the new instance is not in script.calls with a followable chain.
      const chained = code ? /^\s*((?:\.\s*[A-Za-z_]\w*)+)\s*\(/.exec(code.slice(call.closeParen + 1))?.[1] : undefined;
      if (chained) outcome.unfollowed.push(`${label}(...)${chained.replace(/\s+/g, "")} is chained on a constructor call and was not followed`);
      return { index: root.index, target: { kind: "instance", cls: target.cls } };
    }
    return { index: root.index, target };
  };
  for (const assignment of script.assignments) {
    if (!assignment.call) continue;
    const resolved = walk(assignment.call);
    if (!resolved) continue;
    const target = resolved.target;
    for (const name of assignment.targets) {
      if (target.kind === "instance") roots.set(name, { index: resolved.index, target });
      if (target.kind === "function" && target.fn.returns) {
        const module = target.owner ? moduleOf(resolved.index, target.owner) : undefined;
        const cls = module ? annotationClass(resolved.index, target.owner, module, target.fn.returns) : undefined;
        if (cls) results.set(name, { index: resolved.index, cls });
      }
    }
  }
  const assigned = new Set(script.assignments.map((assignment) => assignment.call).filter(Boolean));
  for (const call of script.calls) if (!assigned.has(call)) walk(call);
  for (const read of script.reads) {
    const result = results.get(read.base);
    if (!result) continue;
    const chain = basesOf(result.index, result.cls);
    if (chain.some((cls) => cls.dynamic) || !chain.some((cls) => cls.fields.size)) continue;
    const known = new Set(chain.flatMap((cls) => [...cls.fields.keys(), ...cls.methods.keys(), ...cls.attrs.keys()]));
    if (known.has(read.key) || ["get", "items", "keys", "values", "model_dump", "dict", "json", "to_dict"].includes(read.key)) continue;
    const suggestion = nearestName(read.key, [...known].filter((name) => !name.startsWith("_")));
    outcome.issues.push({ kind: "unknown-response-field", severity: "error", message: `${result.index.packageName}: ${read.base}["${read.key}"] is not a field of ${result.cls.name}${suggestion ? `; did you mean ${suggestion}?` : ""}`, found: read.key, expected: suggestion, offset: read.start, line: 0 });
  }
  return outcome;
}

export { readPythonScript };
