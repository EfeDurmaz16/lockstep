// The Python SDK index docs-check reads (src/docs/judge/py-legacy/py-sdk.ts PySdkIndex), built from the
// ProgramFacts of the Python frontend: the one tree-sitter walker, no python3 and no second tokenizer.
// docs-check follows `client.emails.send(...)` or `resend.Emails.send(params)` through it to a def and
// checks the arguments, the TypedDict keys and the result fields.
//
// How facts map to the index:
// - A module per file in facts.files: "<package>.<dotted rel>", with __init__ dropped. A one-file read
//   (`single`) is the module named `packageName`.
// - Classes by id ("<rel>#Outer.Inner"): a class whose id prefix is another class is nested in it; one
//   inside a function is left out. Bases are the frontend's (a subscript base is its value: Generic[T] is
//   Generic). `total=False` comes from the class keywords (ClassIR.keywords).
// - ClassIR.fields splits in two. A class-body annotation (`to: str`, `x: int = 0`) leaves a type that is not
//   a parameter's: a field, required when it has no default (no class constant of the name) and the class is
//   total, unless NotRequired or Required says otherwise. A value assigned through self in a method (and not a
//   class default) is an attribute, typed by its constructor (`self.v1 = V1(...)`), else by its declared or
//   parameter type, else "". `x: T` in the body plus `self.x = ...` is both, as it was in the line parser.
//   Annotation text is folded to one line.
// - A class or module constant that is a dotted name (`Attachments = Attachments`) is an alias (also when an earlier
//   `x = None` makes it one of two values); a call of
//   TypedDict("Name", {...}, total=False) is a functional TypedDict class.
// - Methods keep the last definition of a name (overload stubs are skipped by the frontend). A method that
//   is not a staticmethod gets its receiver back as the first parameter, by its source name
//   (FnIR.receiverName, else self), because the frontend leaves it out of params and docs-check drops it
//   by name. A stub (x.pyi) next to x.py is the module read.
// - Imports are { module, name } with relative specifiers resolved against the importing module.
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { PyClass, PyFunction, PyModule, PyParam, PySdkIndex } from "../../docs/judge/py-legacy/py-sdk.js";
import { dottedText } from "../eval/program.js";
import type { ClassIR, Expr, FnIR, ImportIR, ProgramFacts } from "../facts.js";
import { listSourceFiles } from "../files.js";
import { lowerTree } from "../frontends/treesitter.js";

export interface PyIndexWhere {
  /** Absolute folder (or file, with `single`) the facts were lowered from; PyFunction.file and PyClass.file join it. */
  root?: string;
  /** Import name of the package. Default: facts.rootPackage, else "". */
  packageName?: string;
  /** The read was one file: it is the module named packageName. */
  single?: boolean;
}

/** `NotRequired[...]` and `Required[...]` decide a TypedDict field; otherwise the class's `total` does. */
function fieldRequired(annotation: string, total: boolean): boolean {
  if (/^(typing\.|typing_extensions\.)?NotRequired\[/.test(annotation)) return false;
  if (/^(typing\.|typing_extensions\.)?Required\[/.test(annotation)) return true;
  return total;
}

/** The absolute module a relative import specifier names, from module `current` (a package when it is an __init__). */
function resolveRelative(current: string, spec: string, isPackage: boolean): string {
  if (!spec.startsWith(".")) return spec;
  const dots = /^\.+/.exec(spec)![0].length;
  const rest = spec.slice(dots);
  const parts = current.split(".");
  const base = isPackage ? parts : parts.slice(0, -1);
  const up = base.slice(0, base.length - (dots - 1));
  return [...up, ...(rest ? rest.split(".") : [])].join(".");
}

function isInit(rel: string): boolean {
  return /(^|\/)__init__\.pyi?$/.test(rel);
}

function moduleNameOf(packageName: string, rel: string, single: boolean): string {
  if (single) return packageName;
  const parts = rel.replace(/\.pyi?$/, "").split("/");
  if (parts.at(-1) === "__init__") parts.pop();
  return [packageName, ...parts].filter((part) => part.length > 0).join(".");
}

/** "<rel>#Outer.Inner~2" to "Outer.Inner". */
function qualOf(id: string): string {
  return id.slice(id.indexOf("#") + 1).replace(/~\d+$/, "");
}

/** Annotation text on one line, as docs-check matches it: `Literal[\n  "a",\n]` is `Literal[ "a", ]`. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A constant that names something else: a dotted name, or the one dotted name among the values of `x = None` then `x = y`. */
function aliasOf(expr: Expr): string | undefined {
  if (expr.k !== "cond") return dottedText(expr);
  const names = new Set<string>();
  for (const branch of expr.branches) {
    if (branch.k === "null") continue;
    const name = dottedText(branch);
    if (name === undefined) return undefined;
    names.add(name);
  }
  return names.size === 1 ? [...names][0] : undefined;
}

/** The annotation text an Expr was lowered from (a value of a functional TypedDict), as best the Expr keeps it. */
function annotationText(expr: Expr): string {
  if (expr.k === "unknown") return oneLine(expr.text);
  if (expr.k === "lit") return JSON.stringify(expr.v);
  if (expr.k === "null") return "None";
  return dottedText(expr) ?? "";
}

/** A class with no members yet (docs-check/py-sdk.ts uses it too). */
function emptyClass(name: string, module: string, file: string, line: number): PyClass {
  return { name, module, bases: [], fields: new Map(), methods: new Map(), attrs: new Map(), classes: new Map(), aliases: new Map(), total: true, dynamic: false, file, line };
}

/** `Name = TypedDict("Name", {"from": str}, total=False)`. */
function functionalTypedDict(name: string, value: Expr, module: string, file: string): PyClass | undefined {
  if (value.k !== "call") return undefined;
  const callee = dottedText(value.callee);
  if (callee === undefined || !/^(typing\.|typing_extensions\.)?TypedDict$/.test(callee)) return undefined;
  const positional = value.args.filter((arg) => arg.name === undefined && !arg.spread);
  const fields = positional[1]?.value;
  if (positional[0]?.value.k !== "lit" || fields?.k !== "obj") return undefined;
  const total = value.args.find((arg) => arg.name === "total")?.value;
  const cls = emptyClass(name, module, file, value.at.line);
  cls.bases = ["TypedDict"];
  cls.total = !(total?.k === "bool" && !total.v);
  for (const entry of fields.entries) {
    const annotation = annotationText(entry.value);
    cls.fields.set(entry.key, { annotation, required: fieldRequired(annotation, cls.total) });
  }
  return cls;
}

function paramsOf(fn: FnIR, method: boolean): PyParam[] {
  const decorators = new Set(fn.annotations.map((annotation) => annotation.name));
  const params: PyParam[] = [];
  if (method && !decorators.has("staticmethod")) params.push({ name: fn.receiverName ?? "self", kind: "positional", hasDefault: false });
  for (const param of fn.params) {
    const kind: PyParam["kind"] = param.variadic ? (param.keyword ? "kwargs" : "varargs") : param.keyword ? "keyword" : "positional";
    const entry: PyParam = { name: param.name, kind, hasDefault: param.default !== undefined };
    if (param.type !== undefined) entry.annotation = oneLine(param.type);
    params.push(entry);
  }
  return params;
}

function functionOf(fn: FnIR, method: boolean, path: string): PyFunction {
  const out: PyFunction = { name: fn.name, params: paramsOf(fn, method), decorators: fn.annotations.map((annotation) => annotation.name), file: path, line: fn.at.line };
  if (fn.returnType !== undefined) out.returns = oneLine(fn.returnType);
  return out;
}

/** The type an attribute set through self is read as: its constructor, else its declared or parameter type. */
function attrType(value: Expr | undefined, type: string | undefined): string {
  if (value?.k === "new") return value.type;
  if (value?.k === "call") {
    const callee = dottedText(value.callee);
    if (callee !== undefined) return callee;
  }
  return type === undefined ? "" : oneLine(type);
}

function importEntry(entry: ImportIR, module: string, isPackage: boolean): { module: string; name?: string } {
  const absolute = resolveRelative(module, entry.from, isPackage);
  if (entry.imported !== "*") return { module: absolute, name: entry.imported };
  // `import a.b` binds a (module a); `import a.b as c` and `from . import sub` bind the module itself.
  if (!entry.from.startsWith(".") && entry.local === entry.from.split(".")[0]) return { module: entry.local };
  return { module: absolute };
}

/** The docs-check index of a Python package, from the facts the Python frontend lowered it to. */
export function pySdkIndexFrom(facts: ProgramFacts, where: PyIndexWhere = {}): PySdkIndex {
  const packageName = where.packageName ?? facts.rootPackage ?? "";
  const root = where.root ?? "";
  const single = where.single === true && facts.files.length === 1;
  const pathOf = (rel: string): string => (single || !root ? root || rel : join(root, rel));
  const modules = new Map<string, PyModule>();
  const byFile = new Map<string, PyModule>();
  const files = new Set(facts.files);
  for (const rel of facts.files) {
    // A stub (x.pyi) next to its module (x.py) is the one read, as a type checker reads it.
    if (rel.endsWith(".py") && files.has(`${rel}i`)) continue;
    const name = moduleNameOf(packageName, rel, single);
    const module = modules.get(name) ?? { name, file: pathOf(rel), classes: new Map(), functions: new Map(), imports: new Map(), aliases: new Map() };
    modules.set(name, module);
    byFile.set(rel, module);
  }
  const fns = new Map(facts.fns.map((fn) => [fn.id, fn as FnIR]));

  // Classes, outer before inner (an outer class's id is a prefix of its inner ones and is defined first).
  const classes = new Map<string, PyClass>();
  for (const ir of facts.classes as ClassIR[]) {
    const module = byFile.get(ir.file);
    if (!module) continue;
    const qual = qualOf(ir.id);
    const dot = qual.lastIndexOf(".");
    const parent = dot === -1 ? undefined : classes.get(`${ir.file}#${qual.slice(0, dot)}`);
    if (dot !== -1 && !parent) continue;
    const cls = emptyClass(ir.name, module.name, pathOf(ir.file), ir.at.line);
    cls.bases = [...ir.bases];
    if (ir.keywords?.total === "False") cls.total = false;
    for (const field of ir.fields) {
      // A type next to a value that is not a parameter came from a class-body annotation: `x: T` then `self.x = ...`.
      const annotated = field.type !== undefined && field.value?.k !== "param";
      const defaulted = Object.hasOwn(ir.constants, field.name);
      if (annotated || (field.type !== undefined && field.value === undefined)) {
        const annotation = oneLine(field.type!);
        cls.fields.set(field.name, { annotation, required: !defaulted && fieldRequired(annotation, cls.total) });
      }
      if (field.value !== undefined && !defaulted) cls.attrs.set(field.name, attrType(field.value, field.type));
    }
    for (const id of ir.methods) {
      const fn = fns.get(id);
      if (!fn) continue;
      cls.methods.set(fn.name, functionOf(fn, true, pathOf(fn.file)));
      if (fn.name === "__getattr__") cls.dynamic = true;
    }
    for (const [name, value] of Object.entries(ir.constants)) {
      if (cls.fields.has(name)) continue;
      const typed = functionalTypedDict(name, value, module.name, cls.file);
      if (typed) {
        typed.parent = cls;
        cls.classes.set(name, typed);
        continue;
      }
      const alias = aliasOf(value);
      if (alias !== undefined) cls.aliases.set(name, alias);
    }
    if (parent) {
      cls.parent = parent;
      parent.classes.set(cls.name, cls);
    } else module.classes.set(cls.name, cls);
    classes.set(ir.id.replace(/~\d+$/, ""), cls);
  }

  for (const fn of facts.fns as FnIR[]) {
    const module = byFile.get(fn.file);
    if (!module || fn.owner !== undefined || fn.name.startsWith("<") || qualOf(fn.id).includes(".")) continue;
    module.functions.set(fn.name, functionOf(fn, false, pathOf(fn.file)));
  }

  for (const [key, value] of Object.entries(facts.constants)) {
    const hash = key.lastIndexOf("#");
    const module = byFile.get(key.slice(0, hash));
    if (!module) continue;
    const name = key.slice(hash + 1);
    const typed = functionalTypedDict(name, value, module.name, module.file);
    if (typed) {
      module.classes.set(name, typed);
      continue;
    }
    const alias = aliasOf(value);
    if (alias !== undefined) module.aliases.set(name, alias);
  }

  for (const entry of facts.imports) {
    const module = byFile.get(entry.file);
    if (!module || entry.local === "*" || entry.reexport) continue;
    module.imports.set(entry.local, importEntry(entry, module.name, isInit(entry.file)));
  }

  return { packageName, root, modules };
}

const SKIP_PY_DIRS = new Set(["tests", "test", "examples", "docs", "__pycache__", ".venv", "venv", "node_modules", "build", "dist"]);

function isPackageDir(dir: string): boolean {
  return existsSync(join(dir, "__init__.py")) || existsSync(join(dir, "__init__.pyi"));
}

/**
 * The importable package under an SDK folder, as docs-check indexes it: the folder itself when it holds an
 * __init__.py, else the package folder in it (under src/ too, `packageOverride` first), else its one module
 * file, else its sdk.py. A file path is a one-file module.
 */
export function pythonPackageRoot(path: string, packageOverride?: string): { root: string; packageName: string; single: boolean } {
  const dir = resolve(path);
  if (existsSync(dir) && statSync(dir).isFile()) return { root: dir, packageName: packageOverride ?? basename(dir).replace(/\.pyi?$/, ""), single: true };
  if (isPackageDir(dir)) return { root: dir, packageName: packageOverride ?? basename(dir), single: false };
  const candidates = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !SKIP_PY_DIRS.has(entry.name) && !entry.name.startsWith(".") && isPackageDir(join(dir, entry.name)))
    .map((entry) => entry.name);
  const src = join(dir, "src");
  if (!candidates.length && existsSync(src)) return pythonPackageRoot(src, packageOverride);
  const singleFiles = readdirSync(dir).filter((file) => /\.pyi?$/.test(file) && file !== "setup.py");
  if (!candidates.length && singleFiles.length === 1) return pythonPackageRoot(join(dir, singleFiles[0]!), packageOverride);
  if (!candidates.length && singleFiles.includes("sdk.py")) return { root: join(dir, "sdk.py"), packageName: packageOverride ?? "sdk", single: true };
  const chosen = packageOverride && candidates.includes(packageOverride) ? packageOverride : candidates[0];
  if (!chosen) throw new Error(`no Python package (a folder with __init__.py) found in ${path}`);
  return { root: join(dir, chosen), packageName: packageOverride ?? chosen, single: false };
}

/** The docs-check index of a Python SDK folder: its package lowered by the Python frontend, then pySdkIndexFrom. */
export async function pySdkIndexOf(path: string, packageOverride?: string): Promise<PySdkIndex> {
  const where = pythonPackageRoot(path, packageOverride);
  const listed = listSourceFiles(where.root, { languages: ["python"] }).files.filter((file) => !file.rel.split("/").slice(0, -1).some((part) => SKIP_PY_DIRS.has(part) || part.startsWith(".")));
  const lowered = await lowerTree("python", listed);
  if (lowered.grammarMissing) throw new Error(`the Python grammar is not available: ${lowered.grammarMissing}`);
  return pySdkIndexFrom(lowered.facts, where);
}
