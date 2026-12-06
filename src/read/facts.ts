// The program facts a language frontend lowers source into: functions with their parameters,
// assignments, calls and returns as small expressions, classes, enums, imports and the entry
// exports. Types only; the evaluator (src/read/eval) and the client graph (src/read/graph) read
// them, and each frontend (src/read/frontends) writes them.
import type { LanguageId } from "../lang.js";
import type { SourceFile } from "./files.js";
import type { SourceRef } from "./model.js";

export type Expr =
  | { k: "lit"; v: string; at: SourceRef }
  | { k: "num"; v: number }
  | { k: "bool"; v: boolean }
  | { k: "null" }
  | { k: "concat"; parts: Expr[] }
  | { k: "fmt"; style: "printf" | "brace" | "percent" | "template"; template: Expr; args: Arg[] }
  /**
   * A local or the instance. `this`, `self`, `$this` and `super` are var nodes. The tree-sitter walker writes a
   * Python self or cls and a Go receiver as var "self" and leaves it out of `params`; the TypeScript frontend
   * writes a parameter the function reassigns as var, never as param.
   */
  | { k: "var"; name: string; at: SourceRef }
  | { k: "param"; index: number; name: string }
  /** this.x, self.x, a.b, Enum.MEMBER */
  | { k: "field"; obj: Expr; name: string; at: SourceRef }
  | { k: "call"; callee: Expr; args: Arg[]; at: SourceRef }
  | { k: "new"; type: string; args: Arg[]; at: SourceRef }
  /**
   * a ? b : c, a || b, a ?? b, if/elif assignments. Optional, for a frontend that records them: `test` is the
   * condition of `test ? branches[0] : branches[1]`; `short` marks `a || b` ("or") and `a ?? b` ("nullish"),
   * whose first branch wins when it is known to be truthy or present. Without them every branch is an alternative.
   */
  | { k: "cond"; branches: Expr[]; test?: Expr; short?: "or" | "nullish" }
  | { k: "obj"; entries: Array<{ key: string; value: Expr }>; spreads: Expr[] }
  | { k: "arr"; items: Expr[] }
  /** for s in segs: path += "/" + s */
  | { k: "loopJoin"; seed: Expr; each: Expr; over: Expr; sep: string }
  /** FnIR.id of a function expression */
  | { k: "lambda"; fn: string }
  | { k: "unknown"; text: string; at: SourceRef };

/**
 * A condition a call runs under: `test` equals one of `eq`, or with `negate` none of them. A frontend
 * records it only for a comparison of a name or a field chain against string literals (`if method == "GET"`,
 * `case "POST":`, and the earlier arms of an else-if chain, negated), so a transport that branches on the
 * caller's verb sends only the branch the caller's literal selects. Without a guard the call may always run.
 */
export interface CallGuard {
  test: Expr;
  eq: string[];
  negate?: boolean;
}

export interface Arg {
  name?: string;
  value: Expr;
  spread?: boolean;
}

/** A destructured parameter is named "$<index>"; its bindings are assigns that read fields of it. */
export interface ParamIR {
  name: string;
  index: number;
  default?: Expr;
  /** Declared optional with no default (TypeScript `name?: T`). */
  optional?: true;
  variadic: boolean;
  keyword: boolean;
  type?: string;
}

export interface FnIR {
  /** "<rel file>#Owner.name" (a counter suffix for overloads) */
  id: string;
  name: string;
  owner?: string;
  file: string;
  at: SourceRef;
  endLine: number;
  visibility: "public" | "private";
  isStatic: boolean;
  isAsync: boolean;
  params: ParamIR[];
  /**
   * In source order. Assignments inside a conditional carry `branch`, in one of two encodings:
   * - with `arm`: `branch` numbers the conditional and `arm` numbers its arm (the tree-sitter walker);
   * - without `arm`: `branch` numbers the arm, unique in the function, and assignments to one name in arms
   *   that follow each other with no plain assignment to the name between them are arms of one conditional
   *   (the TypeScript frontend, which also writes `T = T` in an arm that leaves T alone).
   * Each arm starts from the value the name had before the conditional. When only one arm assigns a name,
   * that earlier value stays an alternative (an `if` with no `else`, a loop body that may not run).
   * `guard` (optional): the conditions the assignment runs under, as on a call (CallGuard), so an arm a
   * caller's literal rules out (`if method == "GET": req = Request(url)`) assigns nothing.
   */
  assigns: Array<{ target: string; value: Expr; at: SourceRef; branch?: number; append?: boolean; arm?: number; seq?: number; guard?: CallGuard[] }>;
  /**
   * The name the body uses for its own instance when it is not this, self or $this (a Go method receiver
   * such as `c` in `func (c *Client) Get()`). Optional; this, self and $this are the instance in any method.
   */
  selfName?: string;
  /**
   * `seq` (optional, on calls and assigns alike): the order the frontend recorded them in, which is the
   * order they run in. Two events on one line (`const url = a; send(url)`) are ordered by it when both have one.
   */
  calls: Array<{ expr: Extract<Expr, { k: "call" | "new" }>; at: SourceRef; seq?: number; guard?: CallGuard[] }>;
  returns: Expr[];
  /** @GET("x"), [HttpGet("x")], #[Route] */
  annotations: Array<{ name: string; args: Arg[]; at: SourceRef }>;
  /** The return annotation as written (Python `-> T`), when the frontend records one. Signature text only. */
  returnType?: string;
  /**
   * The receiver parameter's source name when it is not self (a Python classmethod's `cls`). Signature text
   * only: the walker already lowers references to it as `self`, so the evaluator never reads this (see selfName).
   */
  receiverName?: string;
}

export interface ClassIR {
  id: string;
  name: string;
  file: string;
  at: SourceRef;
  bases: string[];
  /** Class keyword arguments as written (Python `total=False`, `metaclass=M`). Signature text only. */
  keywords?: Record<string, string>;
  exported: boolean;
  /** this.x = new X(this), self.v1 = V1Services(...), a typed field declaration. */
  fields: Array<{ name: string; value?: Expr; type?: string }>;
  getters: Array<{ name: string; returns: Expr[] }>;
  constants: Record<string, Expr>;
  /** A string-keyed service table plus the loader that reads it (stripe-python _subservices and __getattr__). */
  lazyTable?: { table: Expr; loader: string };
  /** FnIR.id */
  methods: string[];
}

export interface EnumIR {
  id: string;
  name: string;
  file: string;
  members: Record<string, string | number>;
}

/** imported "*" for a namespace, "default" for a default */
export interface ImportIR {
  file: string;
  local: string;
  /**
   * The package file the import resolves to, as a rel path, when the frontend resolved it (the TypeScript
   * frontend); otherwise the specifier as written ("./x.js", ".core", "stripe._v1_services", a Go import path).
   * The evaluator's program index reads both.
   */
  from: string;
  imported: string;
  /**
   * A re-export (`export { X } from "./x"`, `export * from "./x"`): the file hands the name on without
   * binding it locally. A star re-export has local "*" and imported "*". Optional; absent is an import.
   */
  reexport?: boolean;
}

/** Export name to a class, function or enum id, a constant key "<rel file>#NAME", or "<rel file>#*" for `export * as ns`. */
export interface EntryExports {
  names: Record<string, string>;
  reexports: string[];
  lazy: Record<string, string>;
}

export interface ProgramFacts {
  language: LanguageId;
  files: string[];
  fns: FnIR[];
  classes: ClassIR[];
  enums: EnumIR[];
  imports: ImportIR[];
  /** "<rel file>#NAME" to value */
  constants: Record<string, Expr>;
  entry: EntryExports;
  errors: Array<{ file: string; line: number; reason: string }>;
  /**
   * The import name of the read folder itself when it is a Python package (an __init__.py at its root, as
   * `adapt` reads an installed package folder): `from mailish import request` inside it names request.py.
   * Optional; absent for every other folder and language.
   */
  rootPackage?: string;
}

export interface Frontend {
  language: LanguageId;
  lower(files: readonly SourceFile[]): Promise<ProgramFacts>;
}
