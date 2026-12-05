/**
 * Source files built from parts (design-pr6 4.6 and 5.10). A file body is a
 * tree of parts: plain strings, numbers, symbols and nested code. Rendering
 * walks the tree once. A symbol renders as the name the file's writer gives
 * it, and is recorded; the import lines are then computed from the recorded
 * symbols only. Indentation and Go column alignment are applied while the
 * tree is written, from structure, never by editing rendered text.
 */
import type { JsonValue } from "../source/json.js";
import type { KitFile } from "../kit/generate.js";
import type { OperationDescriptorData } from "../emit/descriptor.js";
import type { DocBlock } from "./doc.js";
import { CodegenCollision } from "./scope.js";
import type { Sym } from "./sym.js";

export type Part = string | number | Sym | Code | readonly Part[] | undefined | false;
export interface Code { readonly parts: readonly Part[] }

/** The languages a writer serves. The same union as SdkTarget in src/emit/contract.ts (test/codegen-file.test.ts checks it). */
export type WriterLanguage = "ts" | "python" | "go";

export interface LanguageWriter {
  readonly language: WriterLanguage;
  /** "  ", "    ", "\t" */
  readonly indentUnit: string;
  /** The generated-code notice. */
  readonly fileHeader: string;
  /** Blank lines between the import block and the body. */
  readonly blankLinesAfterImports: number;
  /** Import lines for `used` in a file of module `module`: relative paths, type-only imports where the language has them, sorted, grouped. */
  imports(module: string, used: readonly Sym[], pkg?: string): readonly string[];
  /** How `symbol` is spelled inside a file of module `module` (Go qualifies a symbol of another package). */
  ref(symbol: Sym, module: string): string;
  doc(block: DocBlock): Code;
  /** A string literal with correct escaping. */
  string(value: string): string;
  /** A data literal (object, list, number, bool, null) in the language's syntax. */
  literal(value: JsonValue): Code;
  /**
   * The descriptor as a constant in this language. The same data for all three (decision 0.6). `type` is the runtime's
   * descriptor type: TypeScript checks the literal with `satisfies`, Python annotates, Go needs it (a typed literal).
   */
  descriptor(name: string, data: OperationDescriptorData, type?: Sym): Code;
}

// ---------------------------------------------------------------------------------------------------------------------
// Parts

const LAYOUT: unique symbol = Symbol("codegen.layout");

/** What a layout part may do while the file is written. */
export interface LayoutContext {
  readonly writer: LanguageWriter;
  /** Renders a part on its own (symbols are recorded) and returns its text, with no indentation applied. */
  text(part: Part): string;
  /** Writes text at the current position; every line start inside it gets the current indentation. */
  write(text: string): void;
  /** Runs `body` with `levels` more indentation. */
  indented(levels: number, body: () => void): void;
}

interface LayoutCode extends Code { readonly [LAYOUT]: (ctx: LayoutContext) => void }

/** A part whose text is computed while the file is written (indentation, Go alignment). For the writers. */
export function layout(render: (ctx: LayoutContext) => void): Code {
  const part: LayoutCode = { parts: [], [LAYOUT]: render };
  return Object.freeze(part);
}

function isLayout(part: Code): part is LayoutCode {
  return LAYOUT in part;
}

function isSym(part: object): part is Sym {
  return "id" in part && "module" in part && "kind" in part;
}

function isCode(part: object): part is Code {
  return "parts" in part;
}

/** Tagged template. A Sym in a hole registers an import in the file that renders it. Plain strings are emitted as written. */
export function code(strings: TemplateStringsArray, ...parts: Part[]): Code {
  const out: Part[] = [];
  strings.forEach((text, index) => {
    if (text) out.push(text);
    if (index < parts.length) out.push(parts[index]);
  });
  return Object.freeze({ parts: Object.freeze(out) });
}

function kept(items: readonly Part[]): Part[] {
  return items.filter((item) => item !== undefined && item !== false);
}

/** The items with `separator` between them; undefined and false are dropped. */
export function join(items: readonly Part[], separator: string): Code {
  const out: Part[] = [];
  for (const item of kept(items)) {
    if (out.length) out.push(separator);
    out.push(item);
  }
  return Object.freeze({ parts: Object.freeze(out) });
}

/** One item per line; undefined and false are dropped. */
export function lines(items: readonly Part[]): Code {
  return join(items, "\n");
}

/** The body indented by `levels` units of the rendering file's writer. Empty lines stay empty. */
export function indent(body: Part, levels = 1): Code {
  return layout((ctx) => ctx.indented(levels, () => ctx.write(ctx.text(body))));
}

// ---------------------------------------------------------------------------------------------------------------------
// Rendering

class Output {
  private readonly chunks: string[] = [];
  private atLineStart = true;
  private level = 0;
  constructor(private readonly unit: string) {}

  write(text: string): void {
    let start = 0;
    while (start <= text.length) {
      const newline = text.indexOf("\n", start);
      const end = newline < 0 ? text.length : newline;
      if (end > start) {
        if (this.atLineStart && this.level) this.chunks.push(this.unit.repeat(this.level));
        this.chunks.push(text.slice(start, end));
        this.atLineStart = false;
      }
      if (newline < 0) break;
      this.chunks.push("\n");
      this.atLineStart = true;
      start = newline + 1;
    }
  }

  indented(levels: number, body: () => void): void {
    this.level += levels;
    try {
      body();
    } finally {
      this.level -= levels;
    }
  }

  text(): string {
    return this.chunks.join("");
  }
}

class Renderer {
  readonly used = new Map<string, Sym>();
  constructor(readonly writer: LanguageWriter, readonly module: string) {}

  render(part: Part): string {
    const out = new Output(this.writer.indentUnit);
    this.emit(part, out);
    return out.text();
  }

  private emit(part: Part, out: Output): void {
    if (part === undefined || part === false) return;
    if (typeof part === "string") return out.write(part);
    if (typeof part === "number") return out.write(String(part));
    if (Array.isArray(part)) {
      for (const item of part as readonly Part[]) this.emit(item, out);
      return;
    }
    const value = part as Sym | Code;
    if (isSym(value)) {
      this.used.set(value.id, value);
      return out.write(this.writer.ref(value, this.module));
    }
    if (!isCode(value)) throw new Error("codegen: a part is neither text, a symbol nor code");
    if (isLayout(value)) {
      value[LAYOUT]({
        writer: this.writer,
        text: (inner) => this.render(inner),
        write: (text) => out.write(text),
        indented: (levels, body) => out.indented(levels, body),
      });
      return;
    }
    for (const inner of value.parts) this.emit(inner, out);
  }
}

/** Renders a part outside a file: for tests and for literals that hold no symbol. Throws when the part holds a symbol. */
export function renderPart(part: Part, writer: LanguageWriter): string {
  const renderer = new Renderer(writer, "");
  const text = renderer.render(part);
  if (renderer.used.size) throw new Error(`codegen: renderPart cannot import ${[...renderer.used.keys()].join(", ")}`);
  return text;
}

export interface SourceFileOptions {
  readonly path: string;
  readonly module: string;
  readonly writer: LanguageWriter;
  /** Go: the package clause. Python and TypeScript: unused. */
  readonly pkg?: string;
}

export class SourceFile {
  readonly path: string;
  readonly module: string;
  readonly writer: LanguageWriter;
  readonly pkg: string | undefined;
  private readonly parts: Part[] = [];
  private readonly declaredSyms: Sym[] = [];

  constructor(options: SourceFileOptions) {
    this.path = options.path;
    this.module = options.module;
    this.writer = options.writer;
    this.pkg = options.pkg;
    if (options.writer.language === "go" && !options.pkg) throw new Error(`codegen: Go file ${options.path} needs a package clause`);
  }

  add(part: Part): void {
    this.parts.push(part);
  }

  /** Adds a declaration and records its Sym as declared by this file. */
  declare(symbol: Sym, part: Part): void {
    if (symbol.module !== this.module) {
      throw new Error(`codegen: ${symbol.id} cannot be declared in ${this.path} (module ${this.module})`);
    }
    if (this.declaredSyms.some((other) => other.id === symbol.id)) throw new Error(`codegen: ${symbol.id} is declared twice in ${this.path}`);
    this.declaredSyms.push(symbol);
    this.parts.push(part);
  }

  get declared(): readonly Sym[] {
    return this.declaredSyms;
  }

  /** Header, imports (from the Syms seen while rendering, sorted and grouped by the writer), then the body. Deterministic. */
  render(): string {
    const renderer = new Renderer(this.writer, this.module);
    let body = renderer.render(this.parts);
    while (body.endsWith("\n")) body = body.slice(0, -1);
    const used = [...renderer.used.values()].filter((symbol) => symbol.module !== this.module);
    this.checkSpellings(used);
    const importLines = this.writer.imports(this.module, used, this.pkg);
    const blocks: { text: string; after: number }[] = [];
    if (this.writer.fileHeader) blocks.push({ text: this.writer.fileHeader, after: 1 });
    if (this.writer.language === "go") blocks.push({ text: `package ${this.pkg}`, after: 1 });
    if (importLines.length) blocks.push({ text: importLines.join("\n"), after: this.writer.blankLinesAfterImports });
    if (body) blocks.push({ text: body, after: 0 });
    const out: string[] = [];
    blocks.forEach((block, index) => {
      out.push(block.text, "\n");
      if (index < blocks.length - 1) out.push("\n".repeat(block.after));
    });
    return out.join("");
  }

  /** Two different symbols that a file spells the same way would shadow each other: a model bug, never renamed. */
  private checkSpellings(used: readonly Sym[]): void {
    const seen = new Map<string, Sym>();
    for (const symbol of [...this.declaredSyms, ...used]) {
      const spelling = this.writer.ref(symbol, this.module);
      const other = seen.get(spelling);
      if (other && other.id !== symbol.id) throw new CodegenCollision(this.path, spelling, other.id, symbol.id);
      seen.set(spelling, symbol);
    }
  }
}

/** The file as a KitFile. Lazy: render() runs on the first text() and the result is kept. */
export function kitFile(file: SourceFile): KitFile {
  let text: string | undefined;
  return {
    path: file.path,
    text: () => (text ??= file.render()),
  };
}
