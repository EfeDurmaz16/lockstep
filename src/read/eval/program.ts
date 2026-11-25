// Lookups over one ProgramFacts that the evaluator and the call graph share: functions by id and
// name, classes and enums by name as a file sees them (its own definitions, then its imports, then a
// name defined once in the package), members through base classes, import specifiers resolved to
// files of the package, and the dotted text of a callee. Built once per ProgramFacts and cached.
import { posix } from "node:path";
import type { Arg, ClassIR, EnumIR, Expr, FnIR, ImportIR, ProgramFacts } from "../facts.js";
import { clip } from "../text.js";

/** Names a body uses for its own instance when the frontend did not set FnIR.selfName. */
const SELF_NAMES = new Set(["this", "self", "$this"]);
/** Names that stand for the enclosing class in a static call: static::x(), cls.x(). */
const CLASS_SELF_NAMES = new Set(["static", "cls"]);
const SOURCE_EXTENSION = /\.(d\.ts|tsx?|mts|cts|jsx?|mjs|cjs|py|go|rb|php|java|cs)$/;
const MAX_REEXPORT_HOPS = 4;
const MAX_BASE_HOPS = 8;
/** Languages whose package is a folder: a bare name means the declaration of the file's own folder first. */
const FOLDER_PACKAGES: ReadonlySet<string> = new Set(["go", "java"]);
const MAX_BASES = 512;

export interface ProgramIndex {
  readonly facts: ProgramFacts;
  readonly fnById: ReadonlyMap<string, FnIR>;
  readonly classById: ReadonlyMap<string, ClassIR>;
  /** Every function with this name, methods included. */
  fnsNamed(name: string): readonly FnIR[];
  /** The class a method belongs to. */
  classOf(fn: FnIR): ClassIR | undefined;
  classByName(name: string, fromFile: string): ClassIR | undefined;
  enumByName(name: string, fromFile: string): EnumIR | undefined;
  /** A method of the class or of a base class. */
  /**
   * A method of the class or a base by name. With `args`, the overload whose parameters accept them (C# and
   * Java overloads share a name: executeHttpRequest(path, params, method) and executeHttpRequest(path, body)).
   */
  methodOf(cls: ClassIR, name: string, args?: readonly Arg[]): FnIR | undefined;
  fieldOf(cls: ClassIR, name: string): { cls: ClassIR; field: ClassIR["fields"][number] } | undefined;
  constantOf(cls: ClassIR, name: string): { cls: ClassIR; expr: Expr } | undefined;
  getterOf(cls: ClassIR, name: string): { cls: ClassIR; getter: ClassIR["getters"][number] } | undefined;
  /** Base classes, nearest first. */
  basesOf(cls: ClassIR): ClassIR[];
  importOf(file: string, local: string): ImportIR | undefined;
  importsOf(file: string): readonly ImportIR[];
  /** Files of the package an import specifier names, seen from `fromFile`. */
  moduleFiles(fromFile: string, specifier: string): string[];
  /** True when the import names code of this package (a relative specifier or one that resolves to its files). */
  isPackageImport(imp: ImportIR): boolean;
  /** A function with no owner defined in this file. */
  moduleFn(file: string, name: string): FnIR | undefined;
  /** The function an imported name binds to, following re-exports. */
  importedFn(file: string, local: string): FnIR | undefined;
  /** A member of a namespace import (`import * as ns`, a Go package, a Python module). */
  namespaceMember(file: string, local: string, member: string): { fn?: FnIR; cls?: ClassIR; enumIR?: EnumIR; constant?: { file: string; expr: Expr } } | undefined;
  /** A module constant this file defines or imports. */
  constantNamed(file: string, name: string): { file: string; expr: Expr } | undefined;
  /** The stand-in function used to evaluate class-level and module-level expressions of a file. */
  stubFn(file: string, owner?: string): FnIR;
}

const cache = new WeakMap<ProgramFacts, ProgramIndex>();

/** The lookup index of one ProgramFacts, built on first use. */
export function programIndex(facts: ProgramFacts): ProgramIndex {
  let index = cache.get(facts);
  if (!index) {
    index = buildIndex(facts);
    cache.set(facts, index);
  }
  return index;
}

/** typeName of each text once: the evaluator asks for the same declared types many times. Emptied when it grows large. */
const TYPE_NAMES = new Map<string, string | undefined>();
const TYPE_NAMES_MAX = 100_000;

/**
 * A type text reduced to its class name: `*Client`, `Client<T>`, `pkg.Client`, `Optional[Client]`, `Client | undefined`.
 * The lookup name; the facts keep the declared text itself (frontends/maps/kit.ts typeTextOf).
 */
export function typeName(text: string | undefined): string | undefined {
  if (!text) return undefined;
  if (TYPE_NAMES.has(text)) return TYPE_NAMES.get(text);
  const name = typeNameOf(text);
  if (TYPE_NAMES.size >= TYPE_NAMES_MAX) TYPE_NAMES.clear();
  TYPE_NAMES.set(text, name);
  return name;
}

function typeNameOf(text: string): string | undefined {
  let name = text.trim();
  const optional = /^(?:Optional|typing\.Optional)\[(.+)\]$/.exec(name);
  if (optional) name = optional[1]!;
  name = name.split("|").map((part) => part.trim()).find((part) => part && part !== "undefined" && part !== "null" && part !== "None") ?? "";
  name = name.replace(/^[*&]+/, "").replace(/^(?:readonly|const)\s+/, "");
  const generic = name.search(/[<[]/);
  if (generic > 0) name = name.slice(0, generic);
  name = name.replace(/\?$/, "");
  const last = name.split(/::|\\|\./).pop() ?? "";
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(last) ? last : undefined;
}

/** The dotted text of a callee or receiver: `this._client.get`, `strings.ToUpper`, `fetch`. Undefined for anything else. */
export function dottedText(expr: Expr): string | undefined {
  if (expr.k === "var" || expr.k === "param") return expr.name;
  if (expr.k !== "field") return undefined;
  // Names from the last to the first, joined once at the end.
  const names: string[] = [];
  let at: Expr = expr;
  for (let hops = 0; hops < 32; hops += 1) {
    if (at.k === "field") {
      names.push(at.name);
      at = at.obj;
      continue;
    }
    if (at.k === "var" || at.k === "param") {
      names.push(at.name);
      return names.reverse().join(".");
    }
    return undefined;
  }
  return undefined;
}

/** The last name of a receiver expression: `http` for this.http, `axios` for axios. */
export function lastName(expr: Expr): string | undefined {
  if (expr.k === "field") return expr.name;
  if (expr.k === "var" || expr.k === "param") return expr.name;
  return undefined;
}

/** True when the expression is the function's own instance: this, self, $this or FnIR.selfName. */
export function isSelfExpr(expr: Expr, fn: FnIR): boolean {
  if (expr.k !== "var" && expr.k !== "param") return false;
  if (fn.selfName !== undefined && expr.name === fn.selfName) return true;
  return SELF_NAMES.has(expr.name) && (fn.owner !== undefined || expr.name === "this");
}

/** True when the expression names the enclosing class in a static call: the class name, static, cls. */
export function isClassSelfExpr(expr: Expr, fn: FnIR): boolean {
  if (expr.k !== "var" && expr.k !== "param") return false;
  if (fn.owner === undefined) return false;
  return expr.name === fn.owner || expr.name === fn.owner.split(".").pop() || CLASS_SELF_NAMES.has(expr.name);
}

/** True for `super`, whose methods are looked up in the base classes only. */
export function isSuperExpr(expr: Expr): boolean {
  return (expr.k === "var" || expr.k === "param") && (expr.name === "super" || expr.name === "parent");
}

/**
 * The overload of a name that accepts the arguments: as many positional arguments as it has parameters (or
 * a variadic one), every parameter without a default given, and a parameter for every named argument. The
 * first candidate when none accepts them, or when no arguments are known.
 */
export function overloadFor(candidates: readonly FnIR[], args: readonly Arg[] | undefined): FnIR | undefined {
  if (candidates.length <= 1 || !args || args.some((arg) => arg.spread)) return candidates[0];
  const positional = args.filter((arg) => arg.name === undefined).length;
  const names = args.flatMap((arg) => (arg.name === undefined ? [] : [arg.name]));
  const accepts = (fn: FnIR): boolean => {
    const variadic = fn.params.some((param) => param.variadic);
    if (positional > fn.params.length && !variadic) return false;
    if (!names.every((name) => fn.params.some((param) => param.name === name))) return false;
    return fn.params.every((param, at) => at < positional || param.default !== undefined || param.variadic || names.includes(param.name));
  };
  const fits = candidates.filter(accepts);
  return fits.find((fn) => fn.params.length === positional + names.length) ?? fits[0] ?? candidates[0];
}

/** True when an ImportIR's specifier is `want`, `node:want` or a subpath of it. */
export function fromMatches(from: string, want: string): boolean {
  const bare = from.startsWith("node:") ? from.slice(5) : from;
  const target = want.startsWith("node:") ? want.slice(5) : want;
  return bare === target || bare.startsWith(`${target}/`);
}

function isRelative(specifier: string): boolean {
  return specifier.startsWith(".") || specifier.startsWith("/");
}

function stemOf(file: string): string {
  return file.replace(SOURCE_EXTENSION, "");
}

function buildIndex(facts: ProgramFacts): ProgramIndex {
  const fnById = new Map<string, FnIR>();
  const fnsByName = new Map<string, FnIR[]>();
  const moduleFns = new Map<string, FnIR>();
  for (const fn of facts.fns) {
    fnById.set(fn.id, fn);
    const list = fnsByName.get(fn.name);
    if (list) list.push(fn);
    else fnsByName.set(fn.name, [fn]);
    if (fn.owner === undefined && !moduleFns.has(`${fn.file}#${fn.name}`)) moduleFns.set(`${fn.file}#${fn.name}`, fn);
  }
  const classById = new Map<string, ClassIR>();
  const classesByName = new Map<string, ClassIR[]>();
  const classByMethod = new Map<string, ClassIR>();
  for (const cls of facts.classes) {
    classById.set(cls.id, cls);
    const list = classesByName.get(cls.name);
    if (list) list.push(cls);
    else classesByName.set(cls.name, [cls]);
    for (const id of cls.methods) if (!classByMethod.has(id)) classByMethod.set(id, cls);
  }
  // Methods by owner, for classes whose ClassIR.methods a frontend left empty.
  const fnsByOwner = new Map<string, FnIR[]>();
  const publicModuleFns = new Map<string, FnIR[]>();
  for (const fn of facts.fns) {
    if (fn.owner !== undefined) {
      const key = `${fn.file}#${fn.owner}`;
      const list = fnsByOwner.get(key);
      if (list) list.push(fn);
      else fnsByOwner.set(key, [fn]);
    } else if (fn.visibility === "public") {
      const list = publicModuleFns.get(fn.file);
      if (list) list.push(fn);
      else publicModuleFns.set(fn.file, [fn]);
    }
  }
  const enumsByName = new Map<string, EnumIR[]>();
  for (const item of facts.enums) {
    const list = enumsByName.get(item.name);
    if (list) list.push(item);
    else enumsByName.set(item.name, [item]);
  }
  const importsByFile = new Map<string, ImportIR[]>();
  for (const imp of facts.imports) {
    const list = importsByFile.get(imp.file);
    if (list) list.push(imp);
    else importsByFile.set(imp.file, [imp]);
  }
  const files = new Set<string>(facts.files);
  for (const fn of facts.fns) files.add(fn.file);
  for (const cls of facts.classes) files.add(cls.file);
  for (const item of facts.enums) files.add(item.file);
  const stems = new Map<string, string[]>();
  const dirs = new Map<string, string[]>();
  for (const file of files) {
    const stem = stemOf(file);
    const list = stems.get(stem);
    if (list) list.push(file);
    else stems.set(stem, [file]);
    const dir = posix.dirname(file);
    const inDir = dirs.get(dir);
    if (inDir) inDir.push(file);
    else dirs.set(dir, [file]);
  }

  // Every trailing run of segments of a stem or a folder ("b/c" and "c" of "a/b/c"), to the files under it: a
  // bare specifier is matched by suffix, and scanning every stem for every import was quadratic (cloudflare-go).
  // A stem a/x/__init__ also answers for a/x (a Python package). Lists keep the order of the map they come from.
  const bySuffix = (map: ReadonlyMap<string, string[]>, init: boolean): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const [key, list] of map) {
      const keys = new Set<string>();
      for (const path of init && key.endsWith("/__init__") ? [key, key.slice(0, -"/__init__".length)] : [key]) {
        const parts = path.split("/");
        for (let start = 0; start < parts.length; start += 1) keys.add(parts.slice(start).join("/"));
      }
      for (const suffix of keys) {
        const known = out.get(suffix);
        if (known) known.push(...list);
        else out.set(suffix, [...list]);
      }
    }
    return out;
  };
  const stemSuffixes = bySuffix(stems, true);
  const dirSuffixes = bySuffix(dirs, false);

  const importByLocal = new Map<string, Map<string, ImportIR>>();
  for (const [file, list] of importsByFile) {
    const byLocal = new Map<string, ImportIR>();
    for (const imp of list) if (!byLocal.has(imp.local)) byLocal.set(imp.local, imp);
    importByLocal.set(file, byLocal);
  }
  const importOf = (file: string, local: string): ImportIR | undefined => importByLocal.get(file)?.get(local);
  /** Files a file re-exports wholesale (export * from "./x"). */
  const starsOf = (file: string): ImportIR[] => (importsByFile.get(file) ?? []).filter((imp) => imp.reexport === true && imp.local === "*");

  const moduleFiles = (fromFile: string, specifier: string): string[] => {
    // A frontend may write the resolved file itself (the TypeScript frontend does).
    if (files.has(specifier)) return [specifier];
    const found = new Set<string>();
    const addTarget = (target: string, packageDir: boolean): void => {
      const clean = posix.normalize(target).replace(/^\.\//, "").replace(/\/$/, "");
      const withoutJs = clean.replace(/\.(m|c)?js$/, "");
      for (const stem of [clean, withoutJs, `${withoutJs}/index`, `${withoutJs}/__init__`]) for (const file of stems.get(stem) ?? []) found.add(file);
      if (packageDir) for (const file of dirs.get(withoutJs) ?? []) found.add(file);
    };
    if (isRelative(specifier)) {
      if (/^\.+[A-Za-z_]/.test(specifier) || /^\.+$/.test(specifier)) {
        // Python: from .core import x, from ..utils.http import y
        const dots = /^\.+/.exec(specifier)![0].length;
        let base = posix.dirname(fromFile);
        for (let up = 1; up < dots; up += 1) base = posix.dirname(base);
        const rest = specifier.slice(dots).replace(/\./g, "/");
        addTarget(rest ? posix.join(base, rest) : base, true);
      } else {
        addTarget(posix.join(posix.dirname(fromFile), specifier), true);
      }
      return [...found];
    }
    // A bare specifier names the package's own files only when its last two segments match a folder or
    // a module path (a Go import path, a Python dotted module). One segment ("axios") is a library, except
    // in Python, where `import resend` inside resend-python names the package's own top-level package (its
    // __init__ at the root or under src/), never a module of that name deeper in the tree. In JavaScript one
    // segment is an npm package and in Go it is the standard library.
    const segments = (specifier.includes("/") ? stemOf(specifier).split("/") : specifier.split(".")).filter(Boolean);
    if (segments.length === 1 && facts.language === "python") {
      const roots = segments[0] === facts.rootPackage ? ["__init__"] : [`${segments[0]}/__init__`, `src/${segments[0]}/__init__`];
      for (const stem of roots) for (const file of stems.get(stem) ?? []) found.add(file);
      return [...found];
    }
    // mailish.request inside the folder that is the mailish package: request.py at the root.
    if (facts.language === "python" && facts.rootPackage !== undefined && segments[0] === facts.rootPackage && !specifier.includes("/")) {
      const inner = segments.slice(1).join("/");
      for (const stem of [inner, `${inner}/__init__`]) for (const file of stems.get(stem) ?? []) found.add(file);
      if (found.size) return [...found];
    }
    if (segments.length < 2) return [];
    const matching = (path: string): void => {
      for (const index of [stemSuffixes, dirSuffixes]) for (const file of index.get(path) ?? []) found.add(file);
    };
    // A Python dotted module names its whole path (src/ layouts by suffix): stripe.treasury._x is
    // stripe/treasury/_x.py, never stripe/test_helpers/treasury/_x.py. Only when the whole name matches
    // nothing do its last two segments decide, as for a Go import path.
    if (!specifier.includes("/")) matching(segments.join("/"));
    if (found.size === 0) matching(segments.slice(-2).join("/"));
    return [...found];
  };

  const moduleFn = (file: string, name: string): FnIR | undefined => moduleFns.get(`${file}#${name}`);

  const importedFn = (file: string, local: string, hops = 0): FnIR | undefined => {
    const imp = importOf(file, local);
    if (!imp || imp.imported === "*" || hops > MAX_REEXPORT_HOPS) return undefined;
    for (const target of moduleFiles(file, imp.from)) {
      if (imp.imported === "default") {
        const named = moduleFn(target, local);
        if (named) return named;
        const publicFns = publicModuleFns.get(target) ?? [];
        if (publicFns.length === 1) return publicFns[0];
        continue;
      }
      const direct = moduleFn(target, imp.imported);
      if (direct) return direct;
      const onward = importedFn(target, imp.imported, hops + 1) ?? starFn(target, imp.imported, hops + 1);
      if (onward) return onward;
    }
    return undefined;
  };

  /** A function a file hands on through export * from "./x". */
  const starFn = (file: string, name: string, hops: number): FnIR | undefined => {
    if (hops > MAX_REEXPORT_HOPS) return undefined;
    for (const star of starsOf(file)) {
      for (const target of moduleFiles(file, star.from)) {
        const found = moduleFn(target, name) ?? importedFn(target, name, hops + 1) ?? starFn(target, name, hops + 1);
        if (found) return found;
      }
    }
    return undefined;
  };

  const uniqueByName = <T>(byName: Map<string, T[]>, name: string, fileOf: (item: T) => string, fromFile: string, hops: number, viaImport: (target: string, imported: string, hops: number) => T | undefined): T | undefined => {
    const all = byName.get(name) ?? [];
    const own = all.find((item) => fileOf(item) === fromFile);
    if (own) return own;
    const imp = importOf(fromFile, name);
    if (imp && imp.imported !== "*" && hops <= MAX_REEXPORT_HOPS) {
      for (const target of moduleFiles(fromFile, imp.from)) {
        const hit = viaImport(target, imp.imported === "default" ? name : imp.imported, hops + 1);
        if (hit) return hit;
      }
    }
    if (hops > 0 && hops <= MAX_REEXPORT_HOPS) {
      // Reached through an import of this file: names it re-exports with export * count too.
      for (const star of starsOf(fromFile)) {
        for (const target of moduleFiles(fromFile, star.from)) {
          const hit = viaImport(target, name, hops + 1);
          if (hit) return hit;
        }
      }
    }
    // Go and Java: a package is its folder. A bare name of the file's own package needs no import, and an
    // explicit import (above) wins over it: stripe-go event_notification.go's `client *Client` is
    // stripe_client.go's Client, not account.Client; coinbase prime-sdk-java has two
    // GetPortfolioCounterpartyIdRequest classes, one per package.
    if (FOLDER_PACKAGES.has(facts.language) && all.length > 1 && !name.includes(".")) {
      const folder = posix.dirname(fromFile);
      const local = all.filter((item) => posix.dirname(fileOf(item)) === folder);
      if (local.length === 1) return local[0];
    }
    return all.length === 1 ? all[0] : undefined;
  };

  const classByName = (raw: string, fromFile: string, hops = 0): ClassIR | undefined => {
    const name = typeName(raw);
    if (!name) return undefined;
    // A module-qualified name (rest.RESTClientObject) names the class of that module, even when packages of the
    // same SDK each define one (hubspot-api-python: one RESTClientObject per API package).
    const dotted = hops === 0 ? /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(raw.trim()) : null;
    const member = dotted ? namespaceMember(fromFile, dotted[1]!, dotted[2]!)?.cls : undefined;
    if (member) return member;
    // A nested class of a library class (Java `Request.Builder` with okhttp3.Request imported) is the library's,
    // never a package class that shares its last name (a generated SDK's many nested Builder classes).
    const head = /^([A-Za-z_$][\w$]*)\.[A-Za-z_$]/.exec(raw.trim())?.[1];
    const headImport = head !== undefined ? importOf(fromFile, head) : undefined;
    if (headImport && !isRelative(headImport.from) && moduleFiles(fromFile, headImport.from).length === 0) return undefined;
    return uniqueByName(classesByName, name, (cls) => cls.file, fromFile, hops, (target, imported, next) => {
      const there = (classesByName.get(imported) ?? []).find((cls) => cls.file === target);
      return there ?? classByName(imported, target, next);
    });
  };

  const enumByName = (raw: string, fromFile: string, hops = 0): EnumIR | undefined => {
    const name = typeName(raw);
    if (!name) return undefined;
    return uniqueByName(enumsByName, name, (item) => item.file, fromFile, hops, (target, imported, next) => {
      const there = (enumsByName.get(imported) ?? []).find((item) => item.file === target);
      return there ?? enumByName(imported, target, next);
    });
  };

  const basesOf = (cls: ClassIR): ClassIR[] => {
    const out: ClassIR[] = [];
    const seen = new Set<string>([cls.id]);
    // MAX_BASE_HOPS bounds the depth of the chain, MAX_BASES its breadth: okta-python's Client mixes in 116
    // API classes, and a cap on the count alone dropped every mixin after the eighth.
    const queue = [...cls.bases.map((base) => ({ base, file: cls.file, hop: 1 }))];
    while (queue.length && out.length < MAX_BASES) {
      const next = queue.shift()!;
      const found = qualifiedClass(next.base, next.file);
      if (!found || seen.has(found.id)) continue;
      seen.add(found.id);
      out.push(found);
      if (next.hop < MAX_BASE_HOPS) for (const base of found.bases) queue.push({ base, file: found.file, hop: next.hop + 1 });
    }
    return out;
  };

  const ownMethods = (cls: ClassIR): FnIR[] => {
    const listed = cls.methods.map((id) => fnById.get(id)).filter((fn): fn is FnIR => fn !== undefined);
    if (listed.length) return listed;
    return fnsByOwner.get(`${cls.file}#${cls.name}`) ?? [];
  };

  const inHierarchy = <T>(cls: ClassIR, pick: (one: ClassIR) => T | undefined): T | undefined => {
    const own = pick(cls);
    if (own !== undefined) return own;
    for (const base of basesOf(cls)) {
      const found = pick(base);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  const classOf = (fn: FnIR): ClassIR | undefined => {
    if (fn.owner === undefined) return undefined;
    const byMethod = classByMethod.get(fn.id);
    if (byMethod) return byMethod;
    const owner = fn.owner.split(".").pop() ?? fn.owner;
    return (classesByName.get(owner) ?? []).find((cls) => cls.file === fn.file) ?? classByName(owner, fn.file);
  };

  const constantNamed = (file: string, name: string, hops = 0): { file: string; expr: Expr } | undefined => {
    const own = Object.hasOwn(facts.constants, `${file}#${name}`) ? facts.constants[`${file}#${name}`] : undefined;
    if (own) return { file, expr: own };
    const imp = importOf(file, name);
    if (!imp || imp.imported === "*" || hops > MAX_REEXPORT_HOPS) return undefined;
    for (const target of moduleFiles(file, imp.from)) {
      const found = constantNamed(target, imp.imported === "default" ? name : imp.imported, hops + 1);
      if (found) return found;
    }
    return undefined;
  };

  type Member = { fn?: FnIR; cls?: ClassIR; enumIR?: EnumIR; constant?: { file: string; expr: Expr } };
  /** What a module exposes under a name: its own definition, or one it imports or re-exports (export *, export { x } from). */
  const moduleMember = (target: string, member: string, hops: number): Member | undefined => {
    const fn = moduleFn(target, member);
    if (fn) return { fn };
    const cls = (classesByName.get(member) ?? []).find((item) => item.file === target);
    if (cls) return { cls };
    const enumIR = (enumsByName.get(member) ?? []).find((item) => item.file === target);
    if (enumIR) return { enumIR };
    const constant = Object.hasOwn(facts.constants, `${target}#${member}`) ? facts.constants[`${target}#${member}`] : undefined;
    if (constant) return { constant: { file: target, expr: constant } };
    if (hops >= MAX_REEXPORT_HOPS) return undefined;
    const onward = importOf(target, member);
    if (onward && onward.imported !== "*") {
      for (const next of moduleFiles(target, onward.from)) {
        const found = moduleMember(next, onward.imported === "default" ? member : onward.imported, hops + 1);
        if (found) return found;
      }
    }
    for (const star of starsOf(target)) {
      for (const next of moduleFiles(target, star.from)) {
        const found = moduleMember(next, member, hops + 1);
        if (found) return found;
      }
    }
    return undefined;
  };

  const namespaceMember = (file: string, local: string, member: string): Member | undefined => {
    const imp = importOf(file, local);
    if (!imp) return undefined;
    // Python `from hubspot.crm.contacts import rest`: the name is the module hubspot.crm.contacts.rest itself.
    const modules = imp.imported === "*" || imp.imported === "default" ? [imp.from] : facts.language === "python" ? [`${imp.from}.${imp.imported}`] : [];
    for (const module of modules) {
      for (const target of moduleFiles(file, module)) {
        const found = moduleMember(target, member, 0);
        if (found) return found;
      }
    }
    return undefined;
  };

  /** API.Completions through `import * as API`: the namespace decides, even when two classes share the name. */
  const classMemo = new Map<string, ClassIR | null>();
  function qualifiedClass(name: string, fromFile: string): ClassIR | undefined {
    const key = `${name}\u0000${fromFile}`;
    const known = classMemo.get(key);
    if (known !== undefined) return known ?? undefined;
    const found = qualifiedClassOf(name, fromFile);
    classMemo.set(key, found ?? null);
    return found;
  }
  function qualifiedClassOf(name: string, fromFile: string): ClassIR | undefined {
    const dotted = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(name.trim().replace(/<.*$/s, ""));
    const member = dotted ? namespaceMember(fromFile, dotted[1]!, dotted[2]!) : undefined;
    return member?.cls ?? classByName(name, fromFile);
  }

  const stubs = new Map<string, FnIR>();
  const stubFn = (file: string, owner?: string): FnIR => {
    const key = `${file}#${owner ?? ""}`;
    let stub = stubs.get(key);
    if (!stub) {
      stub = {
        id: `${file}#${owner ? `${owner}.` : ""}<init>`,
        name: "<init>",
        ...(owner ? { owner } : {}),
        file,
        at: { file, line: 1 },
        endLine: 1,
        visibility: "private",
        isStatic: false,
        isAsync: false,
        params: [],
        assigns: [],
        calls: [],
        returns: [],
        annotations: [],
      };
      stubs.set(key, stub);
    }
    return stub;
  };

  return {
    facts,
    fnById,
    classById,
    fnsNamed: (name) => fnsByName.get(name) ?? [],
    classOf,
    classByName: (name, fromFile) => qualifiedClass(name, fromFile),
    enumByName: (name, fromFile) => enumByName(name, fromFile),
    methodOf: (cls, name, args) => inHierarchy(cls, (one) => overloadFor(ownMethods(one).filter((fn) => fn.name === name), args)),
    fieldOf: (cls, name) => inHierarchy(cls, (one) => {
      const field = one.fields.find((item) => item.name === name);
      return field ? { cls: one, field } : undefined;
    }),
    constantOf: (cls, name) => inHierarchy(cls, (one) => (Object.hasOwn(one.constants, name) ? { cls: one, expr: one.constants[name]! } : undefined)),
    getterOf: (cls, name) => inHierarchy(cls, (one) => {
      const getter = one.getters.find((item) => item.name === name);
      return getter ? { cls: one, getter } : undefined;
    }),
    basesOf,
    importOf,
    importsOf: (file) => importsByFile.get(file) ?? [],
    moduleFiles,
    isPackageImport: (imp) => isRelative(imp.from) || moduleFiles(imp.file, imp.from).length > 0,
    moduleFn,
    importedFn: (file, local) => importedFn(file, local),
    namespaceMember,
    constantNamed: (file, name) => constantNamed(file, name),
    stubFn,
  };
}

/** Source-like text of an expression for an unread site's snippet, at most `max` characters. */
export function exprText(expr: Expr, max = 160): string {
  const out: string[] = [];
  let length = 0;
  const push = (text: string): boolean => {
    out.push(text);
    length += text.length;
    return length < max;
  };
  const walk = (node: Expr, depth: number): boolean => {
    if (depth > 8) return push("...");
    switch (node.k) {
      case "lit":
        return push(JSON.stringify(node.v));
      case "num":
        return push(String(node.v));
      case "bool":
        return push(String(node.v));
      case "null":
        return push("null");
      case "var":
      case "param":
        return push(node.name);
      case "field":
        return walk(node.obj, depth + 1) && push(`.${node.name}`);
      case "concat":
        for (let i = 0; i < node.parts.length; i += 1) if ((i > 0 && !push(" + ")) || !walk(node.parts[i]!, depth + 1)) return false;
        return true;
      case "fmt":
        return push("format(") && walk(node.template, depth + 1) && push(node.args.length ? ", ...)" : ")");
      case "call":
      case "new": {
        if (node.k === "new" ? !push(`new ${node.type}`) : !walk(node.callee, depth + 1)) return false;
        if (!push("(")) return false;
        for (let i = 0; i < node.args.length; i += 1) {
          const arg = node.args[i]!;
          if ((i > 0 && !push(", ")) || (arg.spread && !push("...")) || (arg.name !== undefined && !push(`${arg.name}=`)) || !walk(arg.value, depth + 1)) return false;
        }
        return push(")");
      }
      case "cond":
        return push("(") && node.branches.every((branch, i) => (i === 0 || push(" | ")) && walk(branch, depth + 1)) && push(")");
      case "obj":
        return push(`{${node.entries.map((entry) => entry.key).join(", ")}${node.spreads.length ? ", ..." : ""}}`);
      case "arr":
        return push(`[${node.items.length}]`);
      case "loopJoin":
        return push("join(") && walk(node.over, depth + 1) && push(")");
      case "lambda":
        return push("(...) => ...");
      case "unknown":
        return push(node.text);
    }
  };
  walk(expr, 0);
  return clip(out.join(""), max);
}
