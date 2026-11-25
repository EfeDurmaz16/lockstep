// One walker from a tree-sitter syntax tree to ProgramFacts, the same facts the TypeScript frontend
// writes. A NodeMap per language (python.ts, maps/<language>.ts) says what each node type means; the
// walker owns the rest: parsing through the pinned grammars (grammars.ts is the only loader), scopes,
// function and class ids, branch groups, call recording and syntax errors. Statements and
// expressions are both walked with explicit stacks, so nesting depth never reaches the JavaScript
// call stack. A map that throws on one statement costs that statement (an error entry), not the file.
// No child process, no network: the grammar runs in process as WebAssembly.
//
// Conventions every map follows and the evaluator (src/read/eval) relies on:
// - The receiver of a method (Python self or cls, a Go receiver) is { k: "var", name: "self" } and is
//   not a parameter: parameter indexes count the other parameters from 0.
// - A parameter never assigned in its own function reads as { k: "param" }; an assigned one reads as
//   { k: "var" }, like any local.
// - Every call and constructor Expr the walk builds is in `calls` of the function that holds it, in
//   source order; code outside any function goes to a "<module>" function of its file. A struct or
//   record literal (Go `&T{F: v}`) is a { k: "new" } with named args and is not in `calls`.
// - `branch` numbers one conditional (if/elif/else chain, switch, try/except, loop body) and `arm` numbers
//   its arm from 0, as facts.ts describes: every assignment inside the conditional carries both. A loop
//   body is a conditional with one arm (it may run zero times). Nested conditionals number their own.
// - A keyword-splat argument (Python **kwargs) is { spread: true, name: "**" }; a positional splat is
//   { spread: true } with no name.
// - A loop that appends to a name (for s in segs: path += "/" + s) is one assignment of a loopJoin to
//   that name: seed is the name before the loop, each is the appended value with the loop variable as
//   a var, sep is the literal the appended value starts with.
// - ImportIR.from is the module as the source writes it (".core", "stripe._v1_services", "net/http");
//   the evaluator resolves a package file from it.
// - The instance inside a method is { k: "var", name: "self" } in every language: Java and C# `this`,
//   PHP `$this` and Ruby `self` lower to it, and `this.f`, `$this->f`, `@f` to { k: "field", obj: self }.
//   An assignment to self.f inside a method is a field of the class (ClassIR.fields).
// - A namespace or package that holds classes (PHP and C# namespace, Ruby module without code of its
//   own) is opened with cx.namespace: it prefixes the ids of what it holds and owns nothing. A Ruby
//   module that holds methods or constants is a class (cx.defineClass), so FnIR.owner names it.
// - In a class body, a constant or static field is cx.assign(name, value) (ClassIR.constants); an
//   instance field is cx.field(name, { type, value }). Neither is a parameter or a local.
// - A class split over several declarations (a C# partial class, in one file or several) is one
//   ClassIR: declare each part with partial: true and the walker merges the parts by namespace and
//   name (the first part by file and line keeps its id; methods, fields, constants and bases are unioned).
// - With NodeMap.memberNames, a bare name in a method that names a member of the enclosing class (its
//   own, an inherited one by base name, or one of a class it is nested in) and is no parameter or
//   local reads as that member after the walk: { k: "field", obj: self } for the own class and its
//   bases, { k: "field", obj: { k: "var", name: <outer class> } } for an enclosing class. A bare
//   assignment to such a field (C# `_client = client`) becomes an assignment to self.<name>. The
//   callee of a receiverless call is never rewritten (the call graph resolves it as a self-call).
//   Locals are the names NodeMap.localNames lists (every declared local, catch and loop variable),
//   else the names assignedNames lists.
import { basename, dirname } from "node:path";
import type { Node, Parser } from "web-tree-sitter";
import type { LanguageId } from "../../lang.js";
import type { CallGuard, ClassIR, EnumIR, Expr, FnIR, Frontend, ImportIR, ParamIR, ProgramFacts } from "../facts.js";
import { sourceText, type SourceFile } from "../files.js";
import type { SkippedFile, SourceRef } from "../model.js";
import { grammarSkipped, GRAMMAR_PINS, loadGrammar, type WasmPin } from "./grammars.js";
import { CSHARP_MAP } from "./maps/csharp.js";
import { GO_MAP } from "./maps/go.js";
import { JAVA_MAP } from "./maps/java.js";
import { freeze, mergeField, snippet, targetText } from "./maps/kit.js";
import { PHP_MAP } from "./maps/php.js";
import { RUBY_MAP } from "./maps/ruby.js";
import { PYTHON_MAP } from "./python.js";

/** How one expression node type lowers: the child nodes to lower first, then the Expr built from them. */
export interface ExprRule {
  /** Child nodes lowered before `build`, in order. A missing child lowers to unknown. Default: none. */
  kids?(node: Node, cx: LowerCx): ReadonlyArray<Node | null | undefined>;
  build(node: Node, kids: readonly Expr[], cx: LowerCx): Expr;
}

/** How one statement or declaration node type is walked. It lowers its expressions through cx.expr and schedules nested statements through cx.visit. */
export type StmtRule = (node: Node, cx: LowerCx) => void;

/**
 * What one language's node types mean. A statement type with no rule is descended (its named
 * children are walked as statements); an expression type with no rule lowers to unknown after its
 * named children are lowered, so a call inside it is still recorded. New languages are new maps.
 */
export interface NodeMap {
  language: LanguageId;
  statements: Readonly<Record<string, StmtRule>>;
  expressions: Readonly<Record<string, ExprRule>>;
  /** Named node types that hold no code (comments). */
  ignore: ReadonlySet<string>;
  /** Names a function body assigns (not counting nested functions), so a reassigned parameter reads as a local. */
  assignedNames(body: Node, cx: LowerCx): Iterable<string>;
  /**
   * Which bare names in a method may name a member of the class (the convention above): "fields-and-constants"
   * (Java, C#: an unqualified field or constant), "constants" (Ruby: a constant resolves through the enclosing
   * classes and modules). Absent: none (Python, Go, PHP, where a member is always qualified).
   */
  memberNames?: "fields-and-constants" | "constants";
  /** With memberNames: every local a function body declares (not counting nested functions), with or without a value. */
  localNames?(body: Node, cx: LowerCx): Iterable<string>;
  /** Once, after every file is walked: cross-file facts (methods of a type, entry exports, constructors). */
  finish?(facts: ProgramFacts, cx: FinishCx): void;
}

export interface FnSpec {
  name: string;
  /** The whole definition: its first line is FnIR.at, its last line FnIR.endLine. */
  node: Node;
  params: ParamIR[];
  /** Source name of the receiver parameter; references to it read as { k: "var", name: "self" }. */
  receiver?: string;
  /** Class name. Defaults to the class whose body or method is being walked (a closure in a method keeps it). */
  owner?: string;
  visibility: "public" | "private";
  isStatic?: boolean;
  isAsync?: boolean;
  annotations?: FnIR["annotations"];
  /** FnIR.returnType: the return annotation as written. */
  returnType?: string;
  body: Node | null | undefined;
  /** Nodes walked as statements in the function's scope ahead of its body (a C# constructor initializer `: base(x)`). */
  before?: ReadonlyArray<Node | null | undefined>;
  /** The body is one expression (a Python lambda): it is lowered as the return value. */
  bodyIsExpression?: boolean;
}

export interface ClassSpec {
  name: string;
  node: Node;
  bases: string[];
  exported: boolean;
  /** Statements walked in the class scope (Python class body). */
  body?: Node | null;
  /** Declared fields (Go struct fields). */
  fields?: ClassIR["fields"];
  /** One part of a class split over several declarations (C# partial): parts with one qualified name are merged. */
  partial?: boolean;
  /** ClassIR.keywords: class keyword arguments as written (Python `total=False`). */
  keywords?: Record<string, string>;
}

export interface NamespaceSpec {
  /** As written: "Example\\Api", "Example.Api", a Ruby module name. Dots, backslashes and :: separate parts. */
  name: string;
  node: Node;
  /** The declarations it holds: its block, or (a C# file-scoped namespace) the rest of the file. */
  body: Node | ReadonlyArray<Node | null | undefined> | null | undefined;
}

/** The walk as a NodeMap sees it while one statement or expression is lowered. */
export interface LowerCx {
  readonly language: LanguageId;
  /** File being walked, relative to the source root. */
  readonly file: string;
  /** Every file of the language in this lowering, relative to the source root. */
  readonly files: readonly string[];
  /** The class whose body or method is being walked. */
  readonly className: string | undefined;
  readonly inFunction: boolean;
  /** Map-private state for this lowering (shared across files), by key. */
  readonly shared: Map<string, unknown>;
  at(node: Node): SourceRef;
  /** Source text of a node, cut at `max` characters when given. */
  text(node: Node, max?: number): string;
  /** Lowers an expression now. Calls inside it are recorded in the current function. */
  expr(node: Node | null | undefined): Expr;
  ident(name: string, node: Node): Expr;
  unknown(node: Node, why?: string): Expr;
  /** Marks a call or new Expr built by a rule as not a call (a struct literal). Returns it. */
  quiet<E extends Expr>(expr: E): E;
  /** A new conditional: its number, for the arms visit schedules. */
  conditional(): number;
  /**
   * Schedules statements in the current scope, before the next sibling. `arm` puts them in one arm of a
   * conditional; `branch: true` is a conditional of its own with one arm (a loop body). `guards` are the
   * conditions the statements run under (facts.ts CallGuard), added to the enclosing ones for their calls.
   */
  visit(nodes: Node | ReadonlyArray<Node | null | undefined> | null | undefined, options?: { arm?: { branch: number; arm: number }; branch?: boolean; guards?: readonly CallGuard[] }): void;
  /** Records an assignment: in a function an assign, in a class body a class constant, at module level a constant. */
  assign(target: Expr | string, value: Expr, node: Node, options?: { append?: boolean }): void;
  ret(value: Expr): void;
  /** Opens a function and schedules its body. Returns the FnIR id. */
  defineFunction(spec: FnSpec): string;
  /** A function expression: opens it like defineFunction and returns { k: "lambda" }. */
  lambda(spec: Omit<FnSpec, "name" | "visibility">): Expr;
  /** Opens a class and schedules its body. Returns the ClassIR id. */
  defineClass(spec: ClassSpec): string;
  /** Opens a namespace (the convention above) and schedules what it holds. */
  namespace(spec: NamespaceSpec): void;
  /** A field of the class whose body or method is being walked (merged by name). */
  field(name: string, field: { type?: string; value?: Expr }): void;
  addImport(entry: Omit<ImportIR, "file">): void;
  /** The import that binds `local` in the current file. */
  importOf(local: string): ImportIR | undefined;
  addEnum(name: string, members: Record<string, string | number>): void;
  error(node: Node, reason: string): void;
}

export interface FinishCx {
  readonly files: readonly string[];
  readonly shared: Map<string, unknown>;
}

/** What lowering one language produced: the facts and the files it could not read at all. */
export interface LoweredSource {
  facts: ProgramFacts;
  skipped: SkippedFile[];
  /** Set when the grammar is missing: every file of the language is skipped and the language abstains. */
  grammarMissing?: string;
  ms: number;
}

/** NodeMaps by language: one row per language, one file per map; the walker names no language. */
const NODE_MAPS: Readonly<Partial<Record<LanguageId, () => NodeMap>>> = {
  python: () => PYTHON_MAP,
  go: () => GO_MAP,
  java: () => JAVA_MAP,
  php: () => PHP_MAP,
  ruby: () => RUBY_MAP,
  csharp: () => CSHARP_MAP,
};

export function nodeMapFor(language: LanguageId): NodeMap | undefined {
  return NODE_MAPS[language]?.();
}

/** Languages the tree-sitter frontend reads: a NodeMap and a pinned grammar. */
export function treeSitterLanguages(pins: Readonly<Partial<Record<LanguageId, WasmPin>>> = GRAMMAR_PINS): LanguageId[] {
  return (Object.keys(NODE_MAPS) as LanguageId[]).filter((language) => pins[language] !== undefined);
}

const MAX_SYNTAX_ERRORS_PER_FILE = 20;

/** Lowers the files of one language. Never throws for a missing grammar or an unreadable file: both are typed results. */
export async function lowerTree(
  language: LanguageId,
  files: readonly SourceFile[],
  options: { pins?: Readonly<Partial<Record<LanguageId, WasmPin>>>; map?: NodeMap } = {},
): Promise<LoweredSource> {
  const started = Date.now();
  const mine = files.filter((file) => file.language === language);
  const facts = emptyFacts(language, mine);
  const map = options.map ?? nodeMapFor(language);
  if (!map) {
    const detail = `no tree-sitter node map for ${language}`;
    return missing(facts, mine, detail, started, mine.map((file) => ({ file: file.rel, bytes: file.bytes, reason: "grammar-missing" as const })));
  }
  const grammar = await loadGrammar(language, options.pins);
  if (!grammar.ok) return missing(facts, mine, grammar.detail, started, grammarSkipped(mine, grammar));
  const walker = new Walker(map, grammar.parser, facts, mine);
  if (facts.rootPackage !== undefined) walker.shared.set("python.root", facts.rootPackage);
  for (const file of mine) walker.lowerFile(file);
  walker.finish();
  return { facts, skipped: [], ms: Date.now() - started };
}

/** The Frontend contract (facts.ts) on the tree-sitter walker. A missing grammar shows as one error per file. */
export function treeSitterFrontend(language: LanguageId): Frontend {
  return { language, lower: async (files) => (await lowerTree(language, files)).facts };
}

function missing(facts: ProgramFacts, files: readonly SourceFile[], detail: string, started: number, skipped: SkippedFile[]): LoweredSource {
  for (const file of files) facts.errors.push({ file: file.rel, line: 0, reason: `grammar-missing: ${detail}` });
  return { facts, skipped, grammarMissing: detail, ms: Date.now() - started };
}

/** A Python folder that is itself a package (__init__.py at its root, an identifier for a name): that name. */
function rootPackageOf(language: LanguageId, files: readonly SourceFile[]): string | undefined {
  if (language !== "python") return undefined;
  const init = files.find((file) => file.rel === "__init__.py");
  const name = init ? basename(dirname(init.path)) : undefined;
  return name !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : undefined;
}

function emptyFacts(language: LanguageId, files: readonly SourceFile[]): ProgramFacts {
  const rootPackage = rootPackageOf(language, files);
  return {
    ...(rootPackage !== undefined ? { rootPackage } : {}),
    language,
    files: files.map((file) => file.rel),
    fns: [],
    classes: [],
    enums: [],
    imports: [],
    constants: {},
    entry: { names: {}, reexports: [], lazy: {} },
    errors: [],
  };
}

interface FnBuilder {
  ir: FnIR;
  receiver?: string;
  params: Map<string, ParamIR>;
  assigned: Set<string>;
  parent?: FnBuilder;
  /** Start offset of each entry of ir.calls, for the final source-order sort. */
  callStarts: number[];
  /** With NodeMap.memberNames: the locals NodeMap.localNames lists, when the map has the hook. */
  locals?: Set<string>;
  /** The class whose method (or a function inside one) this is. */
  cls?: ClassIR;
}

interface Scope {
  /** Qualified name of the enclosing class or function inside the file ("K", "K.m"), "" at module level. */
  qual: string;
  cls?: ClassIR;
  fn?: FnBuilder;
  branch?: number;
  arm?: number;
  /** The conditions the statements of this scope run under (a function body starts with none). */
  guards?: readonly CallGuard[];
}

type Work = { node: Node; scope: Scope } | { returnOf: Node; scope: Scope };

interface Frame {
  node: Node;
  rule: ExprRule | undefined;
  kids: ReadonlyArray<Node | null | undefined>;
  out: Expr[];
  next: number;
}

interface CompiledMap {
  statements: Map<string, StmtRule>;
  expressions: Map<string, ExprRule>;
}

const compiled = new WeakMap<NodeMap, CompiledMap>();

function compile(map: NodeMap): CompiledMap {
  let found = compiled.get(map);
  if (!found) {
    found = { statements: new Map(Object.entries(map.statements)), expressions: new Map(Object.entries(map.expressions)) };
    compiled.set(map, found);
  }
  return found;
}

class Walker implements LowerCx {
  readonly language: LanguageId;
  readonly files: readonly string[];
  readonly shared = new Map<string, unknown>();
  file = "";
  private source = "";
  private scope: Scope = { qual: "" };
  private pending: Work[] = [];
  private readonly rules: CompiledMap;
  private readonly ids = new Set<string>();
  private readonly builders: FnBuilder[] = [];
  private readonly quietSet = new WeakSet<Expr>();
  private readonly recorded = new WeakSet<Expr>();
  private readonly moduleFns = new Map<string, FnBuilder>();
  private readonly fileImports = new Map<string, Map<string, ImportIR>>();
  private readonly enumsByKey = new Map<string, EnumIR>();
  private readonly partials = new Set<ClassIR>();
  private branches = 0;
  private syntaxErrors = 0;

  constructor(
    private readonly map: NodeMap,
    private readonly parser: Parser,
    private readonly facts: ProgramFacts,
    sources: readonly SourceFile[],
  ) {
    this.language = map.language;
    this.files = sources.map((file) => file.rel);
    this.rules = compile(map);
  }

  get className(): string | undefined {
    return this.scope.cls?.name;
  }

  get inFunction(): boolean {
    return this.scope.fn !== undefined;
  }

  lowerFile(file: SourceFile): void {
    this.file = file.rel;
    this.scope = { qual: "" };
    this.syntaxErrors = 0;
    let source: string;
    try {
      source = sourceText(file);
    } catch (error) {
      this.facts.errors.push({ file: file.rel, line: 0, reason: `unreadable: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    this.source = source;
    let tree;
    try {
      tree = this.parser.parse(source);
    } catch (error) {
      this.facts.errors.push({ file: file.rel, line: 0, reason: `parse failed: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    if (!tree) {
      this.facts.errors.push({ file: file.rel, line: 0, reason: "parse failed: the parser returned no tree" });
      return;
    }
    try {
      const root = tree.rootNode;
      if (root.hasError) this.recordSyntaxErrors(root);
      this.walk(root);
    } finally {
      tree.delete();
      this.source = "";
    }
  }

  finish(): void {
    for (const builder of this.builders) {
      if (builder.ir.calls.length < 2) continue;
      const order = builder.ir.calls.map((call, index) => ({ call, start: builder.callStarts[index] ?? 0, index }));
      order.sort((a, b) => a.start - b.start || a.index - b.index);
      builder.ir.calls = order.map((entry) => entry.call);
    }
    for (const entry of this.enumsByKey.values()) this.facts.enums.push(entry);
    let merged: ReadonlyMap<ClassIR, ClassIR> = new Map();
    this.finishStep("merging partial classes", () => {
      merged = mergePartials(this.facts, this.partials);
    });
    if (this.map.finish) this.finishStep("finish", () => this.map.finish!(this.facts, { files: this.files, shared: this.shared }));
    const mode = this.map.memberNames;
    if (mode) this.finishStep("reading member names", () => readMemberNames(this.facts, this.builders, mode, merged));
  }

  private finishStep(what: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.facts.errors.push({ file: "", line: 0, reason: `lowering failed in ${what}: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  // ---- statements ----

  private walk(root: Node): void {
    const work: Work[] = [];
    // A map with a rule for the root node type walks the file itself (a C# file-scoped namespace holds the rest of the file).
    if (this.rules.statements.has(root.type)) work.push({ node: root, scope: this.scope });
    else pushReversed(work, this.children(root).map((node) => ({ node, scope: this.scope })));
    while (work.length > 0) {
      const item = work.pop()!;
      this.scope = item.scope;
      this.pending = [];
      if ("returnOf" in item) {
        const node = item.returnOf;
        this.guard(node, () => this.ret(this.expr(node)));
      } else {
        this.statement(item.node);
      }
      pushReversed(work, this.pending);
    }
    this.pending = [];
    this.scope = { qual: "" };
  }

  private statement(node: Node): void {
    if (this.map.ignore.has(node.type)) return;
    const rule = this.rules.statements.get(node.type);
    if (rule) {
      this.guard(node, () => rule(node, this));
      return;
    }
    if (this.rules.expressions.has(node.type)) {
      this.guard(node, () => void this.expr(node));
      return;
    }
    this.visit(this.children(node));
  }

  private guard(node: Node, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.error(node, `lowering failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private children(node: Node): Node[] {
    return node.namedChildren.filter((child): child is Node => child !== null && !this.map.ignore.has(child.type));
  }

  conditional(): number {
    return ++this.branches;
  }

  visit(nodes: Node | ReadonlyArray<Node | null | undefined> | null | undefined, options: { arm?: { branch: number; arm: number }; branch?: boolean; guards?: readonly CallGuard[] } = {}): void {
    if (!nodes) return;
    const list = Array.isArray(nodes) ? (nodes as ReadonlyArray<Node | null | undefined>) : [nodes as Node];
    const arm = options.arm ?? (options.branch ? { branch: this.conditional(), arm: 0 } : undefined);
    let scope = arm ? { ...this.scope, branch: arm.branch, arm: arm.arm } : this.scope;
    if (options.guards && options.guards.length > 0) scope = { ...scope, guards: [...(scope.guards ?? []), ...options.guards] };
    for (const node of list) if (node) this.pending.push({ node, scope });
  }

  // ---- expressions ----

  expr(node: Node | null | undefined): Expr {
    if (!node) return { k: "unknown", text: "", at: { file: this.file, line: 0 } };
    const stack: Frame[] = [this.frame(node)];
    let result: Expr | undefined;
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (top.next < top.kids.length) {
        const kid = top.kids[top.next++];
        if (kid) stack.push(this.frame(kid));
        else top.out.push(this.unknown(top.node, "missing"));
        continue;
      }
      stack.pop();
      const built = this.build(top);
      if (stack.length > 0) stack[stack.length - 1]!.out.push(built);
      else result = built;
    }
    return result!;
  }

  private frame(node: Node): Frame {
    const rule = this.map.ignore.has(node.type) ? undefined : this.rules.expressions.get(node.type);
    let kids: ReadonlyArray<Node | null | undefined> = [];
    try {
      kids = rule ? (rule.kids?.(node, this) ?? []) : this.map.ignore.has(node.type) ? [] : this.children(node);
    } catch (error) {
      this.error(node, `lowering failed: ${error instanceof Error ? error.message : String(error)}`);
      return { node, rule: undefined, kids: [], out: [], next: 0 };
    }
    return { node, rule, kids, out: [], next: 0 };
  }

  private build(frame: Frame): Expr {
    let built: Expr;
    try {
      built = frame.rule ? frame.rule.build(frame.node, frame.out, this) : this.unknown(frame.node);
    } catch (error) {
      this.error(frame.node, `lowering failed: ${error instanceof Error ? error.message : String(error)}`);
      built = this.unknown(frame.node, "lowering failed");
    }
    if ((built.k === "call" || built.k === "new") && !this.quietSet.has(built) && !this.recorded.has(built)) {
      this.recorded.add(built);
      const fn = this.scope.fn ?? this.moduleFn();
      const guards = this.scope.fn ? this.scope.guards : undefined;
      fn.ir.calls.push({ expr: built, at: built.at, ...(guards && guards.length > 0 ? { guard: [...guards] } : {}) });
      fn.callStarts.push(frame.node.startIndex);
    }
    return built;
  }

  quiet<E extends Expr>(expr: E): E {
    this.quietSet.add(expr);
    return expr;
  }

  ident(name: string, node: Node): Expr {
    const at = this.at(node);
    for (let fn = this.scope.fn; fn; fn = fn.parent) if (fn.receiver === name) return { k: "var", name: "self", at };
    const fn = this.scope.fn;
    const param = fn?.params.get(name);
    if (fn && param && !fn.assigned.has(name)) return { k: "param", index: param.index, name };
    return { k: "var", name, at };
  }

  unknown(node: Node, why?: string): Expr {
    const text = snippet(this.text(node, 200), 80);
    return { k: "unknown", text: why ? `${why}: ${text}` : text, at: this.at(node) };
  }

  at(node: Node): SourceRef {
    return { file: this.file, line: node.startPosition.row + 1 };
  }

  text(node: Node, max?: number): string {
    const end = max === undefined ? node.endIndex : Math.min(node.endIndex, node.startIndex + max);
    return this.source.slice(node.startIndex, end);
  }

  // ---- facts ----

  assign(target: Expr | string, value: Expr, node: Node, options: { append?: boolean } = {}): void {
    const name = typeof target === "string" ? target : targetText(target);
    if (name === undefined) return;
    const fn = this.scope.fn;
    if (fn) {
      freeze(value);
      const entry: FnIR["assigns"][number] = { target: name, value, at: this.at(node) };
      if (this.scope.branch !== undefined) entry.branch = this.scope.branch;
      if (this.scope.arm !== undefined) entry.arm = this.scope.arm;
      if (options.append) entry.append = true;
      if (this.scope.guards && this.scope.guards.length > 0) entry.guard = [...this.scope.guards];
      fn.ir.assigns.push(entry);
      const cls = this.scope.cls;
      if (cls && name.startsWith("self.") && !name.slice(5).includes(".") && !options.append) {
        const type = paramType(value, fn.params);
        mergeField(cls, name.slice(5), type !== undefined ? { value, type } : { value });
      }
      return;
    }
    if (name.includes(".")) return;
    freeze(value);
    const constants = this.scope.cls ? this.scope.cls.constants : this.facts.constants;
    const key = this.scope.cls ? name : `${this.file}#${name}`;
    const before = constants[key];
    const next: Expr = options.append && before ? { k: "concat", parts: [before, value] } : value;
    constants[key] = before && !options.append ? alternatives(before, next) : next;
  }

  ret(value: Expr): void {
    this.scope.fn?.ir.returns.push(freeze(value));
  }

  defineFunction(spec: FnSpec): string {
    const outer = this.scope;
    // A function written inside a method keeps the method's class: it closes over the same self.
    const owner = spec.owner ?? (outer.fn ? outer.fn.ir.owner : outer.cls?.name);
    const qual = spec.owner !== undefined ? `${spec.owner}.${spec.name}` : outer.qual ? `${outer.qual}.${spec.name}` : spec.name;
    const id = this.uniqueId(`${this.file}#${qual}`);
    const ir: FnIR = {
      id,
      name: spec.name,
      file: this.file,
      at: this.at(spec.node),
      endLine: spec.node.endPosition.row + 1,
      visibility: spec.visibility,
      isStatic: spec.isStatic ?? false,
      isAsync: spec.isAsync ?? false,
      params: spec.params,
      assigns: [],
      calls: [],
      returns: [],
      annotations: spec.annotations ?? [],
    };
    if (owner !== undefined) ir.owner = owner;
    if (spec.returnType !== undefined) ir.returnType = spec.returnType;
    if (spec.receiver !== undefined && spec.receiver !== "self") ir.receiverName = spec.receiver;
    const builder: FnBuilder = { ir, params: new Map(spec.params.map((param) => [param.name, param])), assigned: new Set(), callStarts: [] };
    if (spec.receiver) builder.receiver = spec.receiver;
    if (outer.fn) builder.parent = outer.fn;
    this.facts.fns.push(ir);
    this.builders.push(builder);
    const cls = spec.owner === undefined && !outer.fn ? outer.cls : undefined;
    if (cls) cls.methods.push(id);
    const scope: Scope = { qual, fn: builder };
    const scopeClass = cls ?? (outer.fn ? outer.cls : undefined);
    if (scopeClass) {
      scope.cls = scopeClass;
      builder.cls = scopeClass;
    }
    for (const node of spec.before ?? []) if (node) this.pending.push({ node, scope });
    if (spec.body) {
      if (!spec.bodyIsExpression) {
        const previous = this.scope;
        this.scope = scope;
        try {
          for (const name of this.map.assignedNames(spec.body, this)) builder.assigned.add(name);
          if (this.map.memberNames && this.map.localNames) builder.locals = new Set(this.map.localNames(spec.body, this));
        } finally {
          this.scope = previous;
        }
        this.pending.push({ node: spec.body, scope });
      } else {
        this.pending.push({ returnOf: spec.body, scope });
      }
    }
    return id;
  }

  lambda(spec: Omit<FnSpec, "name" | "visibility">): Expr {
    const id = this.defineFunction({ ...spec, name: `<lambda:${spec.node.startPosition.row + 1}>`, visibility: "private" });
    return { k: "lambda", fn: id };
  }

  defineClass(spec: ClassSpec): string {
    const outer = this.scope;
    const qual = outer.qual ? `${outer.qual}.${spec.name}` : spec.name;
    const id = this.uniqueId(`${this.file}#${qual}`);
    const cls: ClassIR = {
      id,
      name: spec.name,
      file: this.file,
      at: this.at(spec.node),
      bases: spec.bases,
      exported: spec.exported,
      fields: [...(spec.fields ?? [])],
      getters: [],
      constants: {},
      methods: [],
    };
    if (spec.keywords) cls.keywords = spec.keywords;
    this.facts.classes.push(cls);
    if (spec.partial) this.partials.add(cls);
    if (spec.body) this.pending.push({ node: spec.body, scope: { qual, cls } });
    return id;
  }

  namespace(spec: NamespaceSpec): void {
    const parts = spec.name.split(/\\|::|\./).filter(Boolean);
    const outer = this.scope;
    const prefix = parts.join(".");
    const qual = !prefix ? outer.qual : outer.qual ? `${outer.qual}.${prefix}` : prefix;
    const scope: Scope = { qual };
    const list = Array.isArray(spec.body) ? (spec.body as ReadonlyArray<Node | null | undefined>) : spec.body ? [spec.body as Node] : [];
    for (const node of list) if (node) this.pending.push({ node, scope });
  }

  field(name: string, field: { type?: string; value?: Expr }): void {
    if (this.scope.cls) mergeField(this.scope.cls, name, field);
  }

  addImport(entry: Omit<ImportIR, "file">): void {
    const full: ImportIR = { file: this.file, ...entry };
    this.facts.imports.push(full);
    let table = this.fileImports.get(this.file);
    if (!table) {
      table = new Map();
      this.fileImports.set(this.file, table);
    }
    table.set(entry.local, full);
  }

  importOf(local: string): ImportIR | undefined {
    return this.fileImports.get(this.file)?.get(local);
  }

  addEnum(name: string, members: Record<string, string | number>): void {
    const key = `${this.file}#${name}`;
    const found = this.enumsByKey.get(key);
    if (found) Object.assign(found.members, members);
    else this.enumsByKey.set(key, { id: key, name, file: this.file, members: { ...members } });
  }

  error(node: Node, reason: string): void {
    this.facts.errors.push({ file: this.file, line: node.startPosition.row + 1, reason });
  }

  // ---- helpers ----

  private uniqueId(base: string): string {
    let id = base;
    for (let n = 2; this.ids.has(id); n++) id = `${base}~${n}`;
    this.ids.add(id);
    return id;
  }

  private moduleFn(): FnBuilder {
    let fn = this.moduleFns.get(this.file);
    if (!fn) {
      const ir: FnIR = {
        id: this.uniqueId(`${this.file}#<module>`),
        name: "<module>",
        file: this.file,
        at: { file: this.file, line: 1 },
        endLine: this.source.split("\n").length,
        visibility: "private",
        isStatic: false,
        isAsync: false,
        params: [],
        assigns: [],
        calls: [],
        returns: [],
        annotations: [],
      };
      fn = { ir, params: new Map(), assigned: new Set(), callStarts: [] };
      this.moduleFns.set(this.file, fn);
      this.facts.fns.push(ir);
      this.builders.push(fn);
    }
    return fn;
  }

  private recordSyntaxErrors(root: Node): void {
    const stack: Node[] = [root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.isError || node.isMissing) {
        this.syntaxErrors++;
        if (this.syntaxErrors <= MAX_SYNTAX_ERRORS_PER_FILE) {
          const reason = node.isMissing ? `syntax error: missing ${node.type}` : `syntax error near ${JSON.stringify(snippet(this.text(node, 120), 40))}`;
          this.facts.errors.push({ file: this.file, line: node.startPosition.row + 1, reason });
        } else if (this.syntaxErrors === MAX_SYNTAX_ERRORS_PER_FILE + 1) {
          this.facts.errors.push({ file: this.file, line: node.startPosition.row + 1, reason: `syntax error: more than ${MAX_SYNTAX_ERRORS_PER_FILE} in this file, the rest are not listed` });
        }
        if (node.isError) continue;
      }
      if (!node.hasError) continue;
      const kids = node.children;
      for (let i = kids.length - 1; i >= 0; i--) {
        const kid = kids[i];
        if (kid && (kid.hasError || kid.isMissing || kid.isError)) stack.push(kid);
      }
    }
  }
}

function pushReversed(work: Work[], items: readonly Work[]): void {
  for (let i = items.length - 1; i >= 0; i--) work.push(items[i]!);
}

/**
 * The declared type a field takes from a constructor parameter: `self._client = client` with
 * `client: "StripeClient"`, or `self._http = http_client or httpx.Client(...)` with
 * `http_client: Optional[httpx.Client]` (webscraping-ai-python client.py).
 */
function paramType(value: Expr, params: ReadonlyMap<string, ParamIR>): string | undefined {
  if (value.k === "param") return params.get(value.name)?.type;
  if (value.k !== "cond") return undefined;
  for (const branch of value.branches) {
    const type = branch.k === "param" ? params.get(branch.name)?.type : undefined;
    if (type !== undefined) return type;
  }
  return undefined;
}

function alternatives(before: Expr, next: Expr): Expr {
  const branches = before.k === "cond" ? [...before.branches] : [before];
  branches.push(next);
  return { k: "cond", branches };
}

/** The qualified name a class id carries: "a.cs#Ns.Client~2" gives "Ns.Client". */
function qualOf(id: string): string {
  return id.slice(id.indexOf("#") + 1).replace(/~\d+$/, "");
}

/**
 * Merges the parts of each partial class (the convention above) into its first part, in place. Returns each
 * dropped part with the part it was merged into.
 */
function mergePartials(facts: ProgramFacts, partials: ReadonlySet<ClassIR>): Map<ClassIR, ClassIR> {
  const into = new Map<ClassIR, ClassIR>();
  if (partials.size < 2) return into;
  const first = new Map<string, ClassIR>();
  for (const cls of facts.classes) {
    if (!partials.has(cls)) continue;
    const key = qualOf(cls.id);
    const kept = first.get(key);
    if (!kept) {
      first.set(key, cls);
      continue;
    }
    into.set(cls, kept);
    for (const base of cls.bases) if (!kept.bases.includes(base)) kept.bases.push(base);
    for (const field of cls.fields) mergeField(kept, field.name, field);
    for (const [name, value] of Object.entries(cls.constants)) if (!Object.hasOwn(kept.constants, name)) kept.constants[name] = value;
    kept.getters.push(...cls.getters);
    kept.methods.push(...cls.methods);
    if (cls.exported) kept.exported = true;
    if (cls.lazyTable && !kept.lazyTable) kept.lazyTable = cls.lazyTable;
  }
  if (into.size) facts.classes = facts.classes.filter((cls) => !into.has(cls));
  return into;
}

const MAX_BASE_HOPS = 8;

/** Bare member names in methods read as the members they name (NodeMap.memberNames, the convention above). */
function readMemberNames(facts: ProgramFacts, builders: readonly FnBuilder[], mode: NonNullable<NodeMap["memberNames"]>, merged: ReadonlyMap<ClassIR, ClassIR>): void {
  const byName = new Map<string, ClassIR[]>();
  const byId = new Map<string, ClassIR>();
  for (const cls of facts.classes) {
    byId.set(cls.id, cls);
    const list = byName.get(cls.name) ?? [];
    list.push(cls);
    byName.set(cls.name, list);
  }
  const holds = (cls: ClassIR, name: string): boolean =>
    Object.hasOwn(cls.constants, name) || (mode === "fields-and-constants" && cls.fields.some((field) => field.name === name));
  const answers = new Map<string, boolean>();
  /** The class or a base (by its last name, the same file first) holds the member. */
  const inHierarchy = (cls: ClassIR, name: string): boolean => {
    const key = `${cls.id}|${name}`;
    const known = answers.get(key);
    if (known !== undefined) return known;
    const answer = searchHierarchy(cls, name);
    answers.set(key, answer);
    return answer;
  };
  const searchHierarchy = (cls: ClassIR, name: string): boolean => {
    const seen = new Set<ClassIR>();
    const queue: Array<{ cls: ClassIR; hops: number }> = [{ cls, hops: 0 }];
    while (queue.length) {
      const { cls: one, hops } = queue.shift()!;
      if (seen.has(one)) continue;
      seen.add(one);
      if (holds(one, name)) return true;
      if (hops >= MAX_BASE_HOPS) continue;
      for (const base of one.bases) {
        const simple = base.replace(/<.*$/s, "").split(/\\|::|\./).pop() ?? base;
        const candidates = byName.get(simple) ?? [];
        const pick = candidates.find((item) => item.file === one.file) ?? candidates[0];
        if (pick) queue.push({ cls: pick, hops: hops + 1 });
      }
    }
    return false;
  };
  /** The enclosing classes of a class, nearest first, by the qualified name in its id. */
  const enclosing = (cls: ClassIR): ClassIR[] => {
    const out: ClassIR[] = [];
    const file = cls.id.slice(0, cls.id.indexOf("#"));
    const parts = qualOf(cls.id).split(".");
    for (let n = parts.length - 1; n > 0; n--) {
      const outer = byId.get(`${file}#${parts.slice(0, n).join(".")}`);
      if (outer) out.push(outer);
    }
    return out;
  };
  const visited = new WeakSet<Expr>();
  for (const builder of builders) {
    const found = builder.cls;
    if (!found) continue;
    const cls = merged.get(found) ?? found;
    const bound = new Set<string>();
    for (let fn: FnBuilder | undefined = builder; fn; fn = fn.parent) {
      for (const name of fn.params.keys()) bound.add(name);
      for (const name of fn.locals ?? fn.assigned) bound.add(name);
      if (!fn.locals) for (const assign of fn.ir.assigns) if (!assign.target.includes(".")) bound.add(assign.target);
    }
    const outers = enclosing(cls);
    const resolve = (name: string): Expr | undefined => {
      if (name === "self" || bound.has(name)) return undefined;
      if (inHierarchy(cls, name)) return { k: "var", name: "self", at: { file: cls.file, line: 0 } };
      const outer = outers.find((item) => holds(item, name));
      return outer ? { k: "var", name: outer.name, at: { file: outer.file, line: 0 } } : undefined;
    };
    // A bare assignment to a field of the class (C# `_client = client`) is an assignment to self.<name>.
    if (mode === "fields-and-constants" && builder.locals) {
      for (const assign of builder.ir.assigns) {
        if (assign.target.includes(".") || bound.has(assign.target) || !inHierarchy(cls, assign.target)) continue;
        const name = assign.target;
        assign.target = `self.${name}`;
        if (assign.append) continue;
        const type = paramType(assign.value, builder.params);
        mergeField(cls, name, type !== undefined ? { value: assign.value, type } : { value: assign.value });
      }
    }
    const stack: Expr[] = [];
    for (const assign of builder.ir.assigns) {
      stack.push(assign.value);
      for (const guard of assign.guard ?? []) stack.push(guard.test);
    }
    for (const call of builder.ir.calls) {
      stack.push(call.expr);
      for (const guard of call.guard ?? []) stack.push(guard.test);
    }
    pushAll(stack, builder.ir.returns);
    while (stack.length) {
      const expr = stack.pop()!;
      if (visited.has(expr)) continue;
      visited.add(expr);
      switch (expr.k) {
        case "var": {
          const obj = resolve(expr.name);
          if (obj) {
            const at = expr.at;
            const changed = expr as unknown as { k: string; obj?: Expr; name: string; at: SourceRef };
            changed.k = "field";
            changed.obj = { ...obj, at } as Expr;
            changed.at = at;
          }
          break;
        }
        case "concat":
          pushAll(stack, expr.parts);
          break;
        case "fmt":
          stack.push(expr.template);
          for (const arg of expr.args) stack.push(arg.value);
          break;
        case "field":
          stack.push(expr.obj);
          break;
        case "call":
          // A receiverless call stays a call by name: the call graph binds it to a method of the class.
          if (expr.callee.k !== "var") stack.push(expr.callee);
          for (const arg of expr.args) stack.push(arg.value);
          break;
        case "new":
          for (const arg of expr.args) stack.push(arg.value);
          break;
        case "cond":
          pushAll(stack, expr.branches);
          if (expr.test) stack.push(expr.test);
          break;
        case "obj":
          for (const entry of expr.entries) stack.push(entry.value);
          pushAll(stack, expr.spreads);
          break;
        case "arr":
          pushAll(stack, expr.items);
          break;
        case "loopJoin":
          stack.push(expr.seed, expr.each, expr.over);
          break;
        default:
          break;
      }
    }
  }
}

/** Appends without spreading into call arguments (a 50,000-term concat would pass the argument limit). */
function pushAll<T>(stack: T[], items: readonly T[]): void {
  for (const item of items) stack.push(item);
}
