/**
 * Name scopes (design-pr6 4.6 and decision 0.3). A scope records the names a
 * file, class or function declares. A second declaration of a taken or
 * reserved name throws CodegenCollision. Nothing is ever renamed or suffixed:
 * names come from the model, and a clash is a model bug to report.
 */
import { sym, type Sym } from "./sym.js";

export class CodegenCollision extends Error {
  readonly scope: string;
  readonly name: string;
  readonly first: string;
  readonly second: string;
  /** `name` is the colliding identifier (design 4.6), so Error.name does not say the class; use instanceof. */
  constructor(scope: string, name: string, first: string, second: string) {
    super(`codegen collision: "${name}" is declared twice in ${scope}: first by ${first}, then by ${second}`);
    this.scope = scope;
    this.name = name;
    this.first = first;
    this.second = second;
  }
}

interface Entry { readonly symbol: Sym; readonly origin: string }

export class Scope {
  readonly label: string;
  private readonly parent: Scope | undefined;
  private readonly reserved: ReadonlySet<string>;
  private readonly entries = new Map<string, Entry>();

  constructor(label: string, options: { parent?: Scope; reserved?: Iterable<string> } = {}) {
    this.label = label;
    this.parent = options.parent;
    this.reserved = new Set(options.reserved ?? []);
  }

  /** Records `name` in this scope. Throws CodegenCollision when the name is taken here or reserved. Never renames. */
  declare(name: string, module: string, kind: Sym["kind"], origin: string): Sym {
    const taken = this.entries.get(name);
    if (taken) throw new CodegenCollision(this.label, name, taken.origin, origin);
    const reservedBy = this.reservedBy(name);
    if (reservedBy) throw new CodegenCollision(this.label, name, `a reserved name of ${reservedBy}`, origin);
    const symbol = sym(module, name, kind);
    this.entries.set(name, { symbol, origin });
    return symbol;
  }

  /** Whether `name` is declared or reserved here or in an enclosing scope. */
  has(name: string): boolean {
    return this.entries.has(name) || this.reservedBy(name) !== undefined || (this.parent?.has(name) ?? false);
  }

  /** The names declared in this scope, in declaration order. */
  names(): readonly string[] {
    return [...this.entries.keys()];
  }

  /** Reserved names hold in nested scopes too (a runtime member name cannot be a method name of any subclass). */
  private reservedBy(name: string): string | undefined {
    if (this.reserved.has(name)) return this.label;
    return this.parent?.reservedBy(name);
  }
}
