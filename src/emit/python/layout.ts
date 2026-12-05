/**
 * Where every file of the native Python SDK goes, and the symbols the files
 * share (design-pr6 1.3). A kit module is a kit-relative path without the
 * `src/` root and without `.py` ("harbor/resources/orders"); its file is
 * `src/<module>.py`. A module that has child modules is a package: its file is
 * `<module>/__init__.py` and its symbol module is `<module>/__init__`, which the
 * Python writer imports as the package itself.
 *
 * Every name here is the model's (KitIdentity, ResourceNode, TypeSymbol) or a
 * name the vendored runtime declares.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { external, sym, type Sym } from "../../codegen/sym.js";
import type { ResourceNode } from "../../client/model.js";
import { packageNamesOf } from "../../package-artifacts.js";
import type { EmitContext } from "../pack.js";

/** The root the Python package sits under in a kit (the kernel host imports from it, src/client/manifest.ts). */
export const PY_SRC = "src";
export const PY_TESTS = "tests/python";
const INIT = "__init__";

export interface PyLayout {
  /** The package as a module path: "harbor", or "acme/billing" for a dotted import name. */
  readonly pkg: string;
  /** The dotted import name: "harbor". */
  readonly importName: string;
  /** The vendored runtime package module. */
  readonly runtime: string;
  /** File path of a kit module. */
  fileOf(module: string): string;
  /** The symbol module of a module that may be a package. */
  moduleOf(module: string): string;
  /** A name the vendored runtime package exports. */
  rt(name: string, kind?: Sym["kind"]): Sym;
  /** The resource module of a node, by the Python accessor chain. Undefined for the root and for an omitted node. */
  resourceModule(node: ResourceNode): string | undefined;
}

function dirOf(module: string): string {
  const at = module.lastIndexOf("/");
  return at < 0 ? "" : module.slice(0, at);
}

/** A planned module that is also the parent directory of another planned module becomes a package. */
export function pyLayout(ctx: EmitContext, planned: Iterable<string> = []): PyLayout {
  const names = packageNamesOf(ctx.model.identity);
  const pkg = names.pythonPath;
  const parents = new Set<string>();
  const all = new Set<string>(planned);
  for (const module of all) {
    for (let dir = dirOf(module); dir; dir = dirOf(dir)) parents.add(dir);
  }
  for (const node of walkResources(ctx.model.resources)) {
    const path = node.symbols.python?.path;
    if (!path?.length) continue;
    for (let index = 1; index < path.length; index += 1) parents.add(`${pkg}/resources/${path.slice(0, index).join("/")}`);
  }
  const moduleOf = (module: string): string => (parents.has(module) ? `${module}/${INIT}` : module);
  return {
    pkg,
    importName: names.pythonImport,
    runtime: `${pkg}/_runtime/${INIT}`,
    fileOf: (module) => `${PY_SRC}/${moduleOf(module)}.py`,
    moduleOf,
    rt: (name, kind = "value") => sym(`${pkg}/_runtime/${INIT}`, name, kind),
    resourceModule(node) {
      const path = node.symbols.python?.path;
      if (!path?.length) return undefined;
      return moduleOf(`${pkg}/resources/${path.join("/")}`);
    },
  };
}

/** Depth first, in model order; the root first. */
export function walkResources(root: ResourceNode): ResourceNode[] {
  const out: ResourceNode[] = [];
  const visit = (node: ResourceNode): void => {
    out.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return out;
}

/** typing and typing_extensions names the emitter writes. */
export const T = {
  Any: external("typing", "Any", "both"),
  cast: external("typing", "cast", "value"),
  Dict: external("typing", "Dict", "type"),
  IO: external("typing", "IO", "type"),
  List: external("typing", "List", "type"),
  Literal: external("typing", "Literal", "type"),
  Mapping: external("typing", "Mapping", "type"),
  Optional: external("typing", "Optional", "type"),
  TYPE_CHECKING: external("typing", "TYPE_CHECKING", "value"),
  Tuple: external("typing", "Tuple", "type"),
  Union: external("typing", "Union", "type"),
  overload: external("typing", "overload", "value"),
  NotRequired: external("typing_extensions", "NotRequired", "type"),
  TypedDict: external("typing_extensions", "TypedDict", "both"),
  TypeAlias: external("typing_extensions", "TypeAlias", "type"),
  Unpack: external("typing_extensions", "Unpack", "type"),
  cached_property: external("functools", "cached_property", "value"),
  Field: external("pydantic", "Field", "value"),
  field_validator: external("pydantic", "field_validator", "value"),
  httpx: external("httpx", "Client", "type"),
  httpxAsync: external("httpx", "AsyncClient", "type"),
} as const;

/**
 * Import lines of `used` in a file of `module`, without the `from __future__` line the writer puts first: for an
 * import placed inside a function or under TYPE_CHECKING, where the file's own import block cannot carry it.
 */
export function localImports(writer: { imports(module: string, used: readonly Sym[]): readonly string[] }, module: string, used: readonly Sym[]): string[] {
  return writer.imports(module, used).filter((line, index) => index > 0 && line !== "");
}

const PACKAGE_INIT = "__init__.py";
const CLIENT_MODULE = "_client.py";

/**
 * The file a Python runner loads for a generated kit: the package entry (`src/<pkg>/__init__.py`) when the kit
 * ships the multi-module package (an `__init__.py` beside `_client.py`), else the single-file `sdk.py`. `check`
 * proves the package, which is what the wheel ships. (Moved from src/py-sdk/entry.ts, design-pr6 6.7.)
 */
export function pythonEntryOf(files: Record<string, string>): string {
  const entry = Object.keys(files)
    .filter((path) => path.startsWith(`${PY_SRC}/`) && path.endsWith(`/${PACKAGE_INIT}`) && path.length > PY_SRC.length + PACKAGE_INIT.length + 2)
    .find((path) => files[`${path.slice(0, -PACKAGE_INIT.length)}${CLIENT_MODULE}`] !== undefined);
  return entry ?? "sdk.py";
}

export function pythonEntryPath(dir: string, files: Record<string, string>): string {
  return join(dir, pythonEntryOf(files));
}

/** The same choice made from a kit folder on disk. */
export function pythonEntryInDir(dir: string): string {
  const src = join(dir, PY_SRC);
  const pkg = existsSync(src)
    ? readdirSync(src, { withFileTypes: true }).find((entry) => entry.isDirectory() && existsSync(join(src, entry.name, PACKAGE_INIT)) && existsSync(join(src, entry.name, CLIENT_MODULE)))
    : undefined;
  return pkg ? join(src, pkg.name, PACKAGE_INIT) : join(dir, "sdk.py");
}
