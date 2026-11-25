/**
 * A symbol the writer can reference (design-pr6 4.6). Generated code never
 * spells another module's name as plain text: it puts a Sym in a code hole,
 * and the file that renders it imports it. Imports therefore come only from
 * symbols that were rendered, so an unused import cannot be emitted.
 */

export interface Sym {
  /** `${module}#${name}`. */
  readonly id: string;
  readonly name: string;
  /**
   * The module that declares it, as a kit-relative path without extension ("sdk/models/orders"), or "ext:<package>" for
   * an import from outside. For Go the module is the declaring file; its directory is the package.
   */
  readonly module: string;
  readonly kind: "type" | "value" | "both";
}

const EXTERNAL = "ext:";

function make(module: string, name: string, kind: Sym["kind"]): Sym {
  if (!name) throw new Error("codegen: a symbol needs a name");
  if (!module || module === EXTERNAL) throw new Error(`codegen: symbol ${name} needs a module`);
  return Object.freeze({ id: `${module}#${name}`, name, module, kind });
}

/** A symbol declared by a kit module. */
export function sym(module: string, name: string, kind: Sym["kind"]): Sym {
  if (module.startsWith(EXTERNAL)) throw new Error(`codegen: ${module} is an external module; use external()`);
  return make(module, name, kind);
}

/** A symbol imported from a package outside the kit ("node:fs", "httpx", "net/http"). */
export function external(pkg: string, name: string, kind: Sym["kind"]): Sym {
  return make(`${EXTERNAL}${pkg}`, name, kind);
}

export function isExternal(symbol: Sym): boolean {
  return symbol.module.startsWith(EXTERNAL);
}

/** The package of an external symbol. */
export function externalPackage(symbol: Sym): string {
  if (!isExternal(symbol)) throw new Error(`codegen: ${symbol.id} is not external`);
  return symbol.module.slice(EXTERNAL.length);
}
