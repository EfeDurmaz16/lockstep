/**
 * The Go writer (design-pr6 4.6, 5.10 and risk 4). Output must be gofmt-clean
 * without running gofmt, so column alignment is computed from structure: the
 * struct, const and keyed-literal builders emit the same cells go/printer
 * emits, and a small copy of text/tabwriter's column algorithm (padding 1,
 * spaces, DiscardEmptyColumns) pads them. Sections end where go/printer
 * writes a formfeed: around multi-line elements, and in keyed literals where
 * the key-size ratio rule (go/printer exprList) says so.
 */
import { posix } from "node:path";
import type { OperationDescriptorData } from "../../emit/descriptor.js";
import type { JsonValue } from "../../source/json.js";
import { isEmptyDoc, proseLines, type DocBlock } from "../doc.js";
import { code, indent, join, layout, lines, type Code, type LanguageWriter, type LayoutContext, type Part } from "../file.js";
import { CodegenCollision } from "../scope.js";
import { externalPackage, isExternal, sym, type Sym } from "../sym.js";
import { compareText, definedEntries, dirOf, INLINE_WIDTH, numberText, runeWidth } from "./shared.js";

// ---------------------------------------------------------------------------------------------------------------------
// Strings

/**
 * A Go interpreted string literal. Allowed escaping (no-text-patching list): this builds a literal from a value code
 * point by code point; it never edits emitted code. A lone surrogate has no Go literal and throws.
 */
export function goString(value: string): string {
  let out = "\"";
  for (const ch of value) {
    const point = ch.codePointAt(0)!;
    if (ch === "\"") out += "\\\"";
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (point < 0x20 || point === 0x7f) out += `\\x${point.toString(16).padStart(2, "0")}`;
    else if (point === 0xfeff) out += "\\ufeff";
    else if (point >= 0xd800 && point <= 0xdfff) throw new Error("codegen: a lone surrogate has no Go string literal");
    else out += ch;
  }
  return `${out}"`;
}

/** A struct tag: a raw string, or an interpreted one when the tag holds a backquote. */
function goTag(tag: string): string {
  return tag.includes("`") ? goString(tag) : `\`${tag}\``;
}

// ---------------------------------------------------------------------------------------------------------------------
// Alignment: text/tabwriter's column algorithm over cells

/** A cell that a tab terminates. `htab`: go/printer wrote '\t' (never discarded), else '\v'. */
interface Cell { readonly text: string; readonly htab?: boolean }
/** One output line: terminated cells, then the last cell, which is never padded. */
interface Row { readonly cells: readonly Cell[]; readonly last: string }

/** text/tabwriter.format: a column block is a run of lines that have a terminated cell in that column. */
function tabwrite(rows: readonly Row[]): string[] {
  const out: string[] = [];
  const widths: number[] = [];
  const writeLines = (line0: number, line1: number): void => {
    for (let index = line0; index < line1; index += 1) {
      const row = rows[index]!;
      let text = "";
      row.cells.forEach((cell, column) => {
        text += cell.text;
        const width = widths[column];
        if (width !== undefined) text += " ".repeat(Math.max(0, width - runeWidth(cell.text)));
      });
      text += row.last;
      out.push(text.trimEnd());
    }
  };
  const format = (start: number, end: number): void => {
    const column = widths.length;
    let line0 = start;
    for (let line = start; line < end; line += 1) {
      if (column >= rows[line]!.cells.length) continue;
      writeLines(line0, line);
      line0 = line;
      let width = 0;
      let discardable = true;
      for (; line < end; line += 1) {
        const cells = rows[line]!.cells;
        if (column >= cells.length) break;
        const cell = cells[column]!;
        width = Math.max(width, runeWidth(cell.text) + 1);
        if (cell.text || cell.htab) discardable = false;
      }
      widths.push(discardable ? 0 : width);
      format(line0, line);
      widths.pop();
      line0 = line;
    }
    writeLines(line0, end);
  };
  format(0, rows.length);
  return out;
}

/** What an aligned block is made of: rows aligned within a section, raw text, and section breaks (formfeeds). */
type Item = { readonly row: Row } | { readonly raw: string } | { readonly brk: true };

/** Writes items one per line. Rows between two breaks (or raw items) are aligned together. */
function writeAligned(ctx: LayoutContext, items: readonly Item[]): void {
  let section: Row[] = [];
  let first = true;
  const line = (text: string): void => {
    ctx.write(first ? text : `\n${text}`);
    first = false;
  };
  const flush = (): void => {
    for (const text of tabwrite(section)) line(text);
    section = [];
  };
  for (const item of items) {
    if ("row" in item) section.push(item.row);
    else if ("raw" in item) {
      flush();
      line(item.raw);
    } else flush();
  }
  flush();
}

/**
 * A row whose cells may span lines (a nested struct type, a composite value). The first line joins the current
 * section with the multi-line cell as its last cell; the inner lines are written as they are; the closing line, with
 * the cells after it, is a section of its own (go/printer writes a formfeed after a multi-line element).
 */
function rowItems(cells: readonly (Cell & { readonly last?: boolean })[], breakBefore: boolean): Item[] {
  const at = cells.findIndex((cell) => cell.text.includes("\n"));
  const plain = (list: readonly Cell[]): Row => ({ cells: list.slice(0, -1), last: list[list.length - 1]!.text });
  if (at < 0) return [...(breakBefore ? [{ brk: true as const }] : []), { row: plain(cells) }];
  const cell = cells[at]!;
  const head = cell.text.slice(0, cell.text.indexOf("\n"));
  const tailStart = cell.text.lastIndexOf("\n");
  const middle = cell.text.slice(head.length + 1, tailStart);
  const tail = cell.text.slice(tailStart + 1);
  const items: Item[] = [];
  if (breakBefore) items.push({ brk: true });
  items.push({ row: { cells: cells.slice(0, at), last: head } }, { brk: true });
  if (middle) items.push({ raw: middle });
  const rest = [{ ...cell, text: tail }, ...cells.slice(at + 1)];
  items.push({ row: plain(rest) }, { brk: true });
  return items;
}

function docText(ctx: LayoutContext, doc: DocBlock | undefined): string | undefined {
  if (!doc || isEmptyDoc(doc)) return undefined;
  return ctx.text(goWriter.doc(doc));
}

export interface GoStructField { name: string; type: Part; tag?: string; comment?: string; doc?: DocBlock }

/** `type Name struct { ... }`, aligned the way go/printer's fieldList and tabwriter align it. */
export function goStruct(name: string, fields: readonly GoStructField[]): Code {
  return code`type ${name} ${goStructType(fields)}`;
}

/** A struct type literal (`struct{}` when empty), for a declaration or a field's inline type. */
export function goStructType(fields: readonly GoStructField[]): Code {
  return layout((ctx) => {
    if (!fields.length) return ctx.write("struct{}");
    ctx.write("struct {");
    const items: Item[] = [];
    let previousMultiline = false;
    for (const field of fields) {
      const doc = docText(ctx, field.doc);
      if (doc) items.push({ raw: doc });
      const type = ctx.text(field.type);
      const cells: Cell[] = [{ text: field.name }, { text: type }];
      if (field.tag !== undefined) cells.push({ text: "" }, { text: goTag(field.tag), htab: field.comment !== undefined });
      if (field.comment !== undefined) cells.push({ text: `// ${field.comment}` });
      items.push(...rowItems(cells, previousMultiline));
      previousMultiline = type.includes("\n");
    }
    ctx.indented(1, () => {
      ctx.write("\n");
      writeAligned(ctx, items);
    });
    ctx.write("\n}");
  });
}

export interface GoConstRow { name: string; value: Part; comment?: string }

/** `const ( ... )` of one type ("" for untyped constants), aligned the way go/printer's valueSpec aligns a group. */
export function goConstBlock(type: string, rows: readonly GoConstRow[]): Code {
  if (!rows.length) throw new Error("codegen: an empty const block");
  return layout((ctx) => {
    const items: Item[] = [];
    let previousMultiline = false;
    for (const row of rows) {
      const value = ctx.text(row.value);
      const cells: Cell[] = [{ text: row.name }];
      if (type) cells.push({ text: type });
      cells.push({ text: `= ${value}` });
      if (row.comment !== undefined) {
        if (!type) cells.push({ text: "" });
        cells.push({ text: `// ${row.comment}` });
      }
      items.push(...rowItems(cells, previousMultiline));
      previousMultiline = value.includes("\n");
    }
    ctx.write("const (");
    ctx.indented(1, () => {
      ctx.write("\n");
      writeAligned(ctx, items);
    });
    ctx.write("\n)");
  });
}

export interface GoKeyedRow { key: string; value: Part }

/** UTF-8 length: go/printer's nodeSize counts bytes. */
function byteLength(text: string): number {
  let size = 0;
  for (const ch of text) {
    const point = ch.codePointAt(0)!;
    size += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return size;
}

/**
 * `Type{ key: value, ... }` one element per line. go/printer aligns the values of consecutive single-line pairs and
 * starts a new section when a key is long next to its neighbors (the 2.5 ratio against the geometric mean, keys over
 * 40 bytes) or when an element spans lines. A list of one pair is not aligned. `type` undefined elides the type.
 */
export function goKeyed(type: Part, rows: readonly GoKeyedRow[]): Code {
  return layout((ctx) => {
    const head = ctx.text(type);
    if (!rows.length) return ctx.write(`${head}{}`);
    const items: Item[] = [];
    let lnsum = 0;
    let count = 0;
    let size = 0;
    rows.forEach((row, index) => {
      const value = ctx.text(row.value);
      const multiline = value.includes("\n");
      const prevSize = size;
      size = multiline ? 0 : byteLength(row.key);
      let newSection = true;
      if (prevSize > 0 && size > 0) {
        if (count === 0 || (prevSize <= 40 && size <= 40)) newSection = false;
        else {
          const ratio = size / Math.exp(lnsum / count);
          newSection = 2.5 * ratio <= 1 || 2.5 <= ratio;
        }
      }
      if (index > 0 && newSection) {
        items.push({ brk: true });
        lnsum = 0;
        count = 0;
      }
      if (multiline || rows.length === 1) items.push(...rowItems([{ text: `${row.key}: ${value},` }], false));
      else items.push({ row: { cells: [{ text: `${row.key}:` }], last: `${value},` } });
      if (size > 0) {
        lnsum += Math.log(size);
        count += 1;
      }
    });
    ctx.write(`${head}{`);
    ctx.indented(1, () => {
      ctx.write("\n");
      writeAligned(ctx, items);
    });
    ctx.write("\n}");
  });
}

/** `Type{ a, b }` one element per line (no alignment: go/printer aligns only key-value pairs). */
function goList(type: Part, elements: readonly Part[]): Code {
  if (!elements.length) return code`${type}{}`;
  return code`${type}{\n${indent(lines(elements.map((element) => code`${element},`)))}\n}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Literals

function inlineLiteral(value: JsonValue): string {
  if (value === null) return "nil";
  if (typeof value === "string") return goString(value);
  if (typeof value === "number") return numberText(value);
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[]any{${value.map(inlineLiteral).join(", ")}}`;
  return `map[string]any{${definedEntries(value).map(([key, item]) => `${goString(key)}: ${inlineLiteral(item)}`).join(", ")}}`;
}

function goLiteral(value: JsonValue): Code {
  const inline = inlineLiteral(value);
  if (inline.length <= INLINE_WIDTH || value === null || typeof value !== "object") return code`${inline}`;
  if (Array.isArray(value)) return goList("[]any", value.map(goLiteral));
  return goKeyed("map[string]any", definedEntries(value).map(([key, item]) => ({ key: goString(key), value: goLiteral(item) })));
}

// ---------------------------------------------------------------------------------------------------------------------
// The descriptor as a typed runtime.Operation literal

/**
 * How OperationDescriptorData maps onto the Go runtime's types (4.12). Every present field is written, absent ones are
 * left out, so the literal reads back to the same data. Three data fields are split because Go has no union:
 * response (Response kind plus StreamFlag), auth (Auth or NoAuth) and deprecated (Deprecated plus DeprecationMessage).
 * Type names are resolved in the package of the Operation type.
 */
export const GO_DESCRIPTOR_TYPES = Object.freeze({
  operation: "Operation", param: "Param", body: "Body", slot: "Slot", page: "PageSpec", step: "PageStep",
  idempotency: "Idempotency", ptr: "Ptr", graphql: "GraphQL",
} as const);

function goValuePath(path: readonly (string | number)[]): string {
  return `[]any{${path.map((item) => (typeof item === "number" ? numberText(item) : goString(item))).join(", ")}}`;
}

function goStrings(values: readonly string[]): string {
  return `[]string{${values.map(goString).join(", ")}}`;
}

function goStringMap(map: Readonly<Record<string, string>>): Code {
  return goKeyed("map[string]string", Object.keys(map).sort(compareText).map((key) => ({ key: goString(key), value: goString(map[key]!) })));
}

function goDescriptor(name: string, data: OperationDescriptorData, type: Sym | undefined): Code {
  if (!type) throw new Error("codegen: a Go descriptor needs the runtime Operation type");
  const t = (key: keyof typeof GO_DESCRIPTOR_TYPES): Sym => sym(type.module, GO_DESCRIPTOR_TYPES[key], key === "ptr" ? "value" : "type");
  const slot = (value: { in: string; name: string }): Code => code`&${t("slot")}{In: ${goString(value.in)}, Name: ${goString(value.name)}}`;
  const rows: GoKeyedRow[] = [];
  const row = (key: string, value: Part): void => {
    rows.push({ key, value });
  };
  row("ID", goString(data.id));
  row("Key", goString(data.key));
  row("Method", goString(data.method));
  row("Path", goString(data.path));
  if (data.fields.length) {
    row("Fields", goList(code`[]${t("param")}`, data.fields.map((field) => {
      const parts: Part[] = [`Wire: ${goString(field.wire)}`, `In: ${goString(field.in)}`];
      if (field.style !== undefined) parts.push(`Style: ${goString(field.style)}`);
      if (field.explode !== undefined) parts.push(code`Explode: ${t("ptr")}(${String(field.explode)})`);
      return code`{${join(parts, ", ")}}`;
    })));
  } else row("Fields", code`[]${t("param")}{}`);
  if (data.body) {
    const body: GoKeyedRow[] = [
      { key: "Encoding", value: goString(data.body.encoding) },
      { key: "ContentType", value: goString(data.body.contentType) },
    ];
    if (data.body.files) body.push({ key: "Files", value: goStrings(data.body.files) });
    row("Body", goKeyed(code`&${t("body")}`, body));
  }
  row("Response", goString(data.response.kind));
  if (data.response.kind === "jsonOrSse") row("StreamFlag", slot(data.response.flag));
  if (data.accept !== undefined) row("Accept", goString(data.accept));
  if (data.page) {
    const step = data.page.step;
    const stepRows: GoKeyedRow[] = [{ key: "Kind", value: goString(step.kind) }];
    const add = (key: string, value: Part): void => {
      stepRows.push({ key, value });
    };
    if ("param" in step) add("Param", slot(step.param));
    if (step.kind === "cursor") {
      add("Next", goValuePath(step.next));
      if (step.done) add("Done", goValuePath(step.done));
    } else if (step.kind === "afterId") {
      add("ID", goValuePath(step.id));
      add("HasMore", goValuePath(step.hasMore));
    } else if (step.kind === "page") {
      add("Start", numberText(step.start));
      if (step.current) add("Current", goValuePath(step.current));
      if (step.totalPages) add("TotalPages", goValuePath(step.totalPages));
      if (step.next) add("Next", goValuePath(step.next));
    } else if (step.kind === "offset") {
      if (step.total) add("Total", goValuePath(step.total));
    } else if (step.kind === "nextUrl") add("Next", goValuePath(step.next));
    const pageRows: GoKeyedRow[] = [{ key: "Step", value: goKeyed(t("step"), stepRows) }, { key: "Items", value: goValuePath(data.page.items) }];
    if (data.page.limit) pageRows.push({ key: "Limit", value: slot(data.page.limit) });
    row("Page", goKeyed(code`&${t("page")}`, pageRows));
  }
  row("Retry", goString(data.retry));
  if (data.idempotency) {
    row("Idempotency", goKeyed(code`&${t("idempotency")}`, [
      { key: "Header", value: goString(data.idempotency.header) },
      { key: "Mint", value: String(data.idempotency.mint) },
    ]));
  }
  if (data.auth === "none") row("NoAuth", "true");
  else if (data.auth) row("Auth", `[][]string{${data.auth.map((all) => `{${all.map(goString).join(", ")}}`).join(", ")}}`);
  if (data.dispatch?.query) row("DispatchQuery", goStringMap(data.dispatch.query));
  if (data.dispatch?.headers) row("DispatchHeaders", goStringMap(data.dispatch.headers));
  if (data.errorStatuses) {
    row("ErrorStatuses", `[]any{${data.errorStatuses.map((status) => (typeof status === "number" ? numberText(status) : goString(status))).join(", ")}}`);
  }
  if (data.deprecated !== undefined) {
    row("Deprecated", "true");
    if (data.deprecated !== true) row("DeprecationMessage", goString(data.deprecated));
  }
  if (data.renamedFrom) row("RenamedFrom", goStrings(data.renamedFrom));
  if (data.graphql) {
    row("GraphQL", goKeyed(code`&${t("graphql")}`, [
      { key: "Document", value: goString(data.graphql.document) },
      { key: "Field", value: goString(data.graphql.field) },
    ]));
  }
  if (data.logicalError) row("LogicalError", goString(data.logicalError));
  return code`var ${name} = ${goKeyed(code`&${type}`, rows)}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Doc comments

/**
 * `//` lines in gofmt's canonical doc comment form (Go 1.19): paragraphs separated by `//`, a list item as
 * `//   - `, a code block as `//<tab>`, and a `Deprecated:` paragraph. Prose lines are left-trimmed so that prose never
 * turns into a list or a code block by accident.
 */
/** The line with a full stop when it ends in a letter or digit. */
function sentence(line: string): string {
  const last = [...line].pop() ?? "";
  return /[\p{L}\p{N}]/u.test(last) ? `${line}.` : line;
}

function goDoc(block: DocBlock): Code {
  if (isEmptyDoc(block)) return code``;
  const paragraphs: string[][] = [];
  const prose = (text: string | undefined): void => {
    if (!text) return;
    const out = proseLines(text).map((line) => line.trimStart());
    if (out.length) paragraphs.push(out);
  };
  prose(block.summary);
  prose(block.description);
  if (block.route) paragraphs.push([`${block.route.method.toUpperCase()} ${block.route.path}`]);
  if (block.params?.length) {
    paragraphs.push(["Parameters:"]);
    paragraphs.push(block.params.map((param) => `  - ${param.name}: ${proseLines(param.text).map((line) => line.trim()).join(" ")}`));
  }
  if (block.returns) prose(`Returns ${block.returns}`);
  if (block.throws?.length) {
    paragraphs.push(["Errors:"]);
    paragraphs.push(block.throws.map((item) => `  - ${item.name}: ${proseLines(item.text).map((line) => line.trim()).join(" ")}`));
  }
  if (block.example) {
    paragraphs.push(["Example:"]);
    paragraphs.push(proseLines(block.example.code).map((line) => (line ? `\t${line}` : "")));
  }
  if (block.see) prose(`See ${block.see}`);
  if (block.deprecated !== undefined) {
    paragraphs.push([block.deprecated === true ? "Deprecated: do not use." : `Deprecated: ${proseLines(block.deprecated).map((line) => line.trim()).join(" ")}`]);
  }
  const out: string[] = [];
  paragraphs.forEach((paragraph, index) => {
    if (index) out.push("//");
    // gofmt turns a later one-line paragraph with no punctuation into a `# heading`; a full stop keeps it prose.
    if (index && paragraph.length === 1) paragraph = [sentence(paragraph[0]!)];
    for (const line of paragraph) {
      if (!line) out.push("//");
      else out.push(line.startsWith("\t") ? `//${line}` : `// ${line}`);
    }
  });
  return lines(out);
}

// ---------------------------------------------------------------------------------------------------------------------
// The writer

export interface GoLayout {
  /** The kit's Go module path (go.mod `module`). Needed for an import of a kit package. */
  readonly modulePath?: string;
  /** The kit-relative directory that is the module root. */
  readonly root: string;
  /** Package names that differ from their directory's last segment, by kit-relative directory. */
  readonly packageNames?: Readonly<Record<string, string>>;
  readonly header?: string;
}

const GO_HEADER = "// Code generated by Lockstep. DO NOT EDIT.";

/** The package name an import path implies: its last segment, or the one before a major version suffix (`/v2`). */
function lastSegment(path: string): string {
  const last = path.slice(path.lastIndexOf("/") + 1);
  const major = last.length > 1 && last[0] === "v" && [...last.slice(1)].every((ch) => ch >= "0" && ch <= "9");
  return major && path.includes("/") ? lastSegment(path.slice(0, path.lastIndexOf("/"))) : last;
}

function isStandard(path: string): boolean {
  const first = path.slice(0, path.includes("/") ? path.indexOf("/") : path.length);
  return !first.includes(".");
}

export function goWriterFor(goLayout: GoLayout): LanguageWriter {
  const packageOf = (dir: string): string => goLayout.packageNames?.[dir] ?? lastSegment(dir);
  const importOf = (symbol: Sym): { path: string; name: string } => {
    if (isExternal(symbol)) {
      const path = externalPackage(symbol);
      return { path, name: lastSegment(path) };
    }
    const dir = dirOf(symbol.module);
    if (goLayout.modulePath === undefined) {
      throw new Error(`codegen: ${symbol.id} is in another Go package; the writer needs the module path (goWriterFor)`);
    }
    const relative = posix.relative(goLayout.root, dir);
    if (relative.startsWith("..")) throw new Error(`codegen: ${symbol.id} is outside the Go module root ${goLayout.root}`);
    return { path: relative ? `${goLayout.modulePath}/${relative}` : goLayout.modulePath, name: packageOf(dir) };
  };
  const writer: LanguageWriter = {
    language: "go",
    indentUnit: "\t",
    fileHeader: goLayout.header ?? GO_HEADER,
    blankLinesAfterImports: 1,
    ref(symbol, module) {
      if (!isExternal(symbol) && dirOf(symbol.module) === dirOf(module)) return symbol.name;
      return `${importOf(symbol).name}.${symbol.name}`;
    },
    imports(module, used) {
      const byPath = new Map<string, string>();
      const byName = new Map<string, string>();
      for (const symbol of used) {
        if (!isExternal(symbol) && dirOf(symbol.module) === dirOf(module)) continue;
        const target = importOf(symbol);
        const other = byName.get(target.name);
        if (other !== undefined && other !== target.path) throw new CodegenCollision(module, target.name, other, target.path);
        byName.set(target.name, target.path);
        byPath.set(target.path, target.name);
      }
      if (!byPath.size) return [];
      const spec = (path: string): string => {
        const name = byPath.get(path)!;
        return name === lastSegment(path) ? `\t${goString(path)}` : `\t${name} ${goString(path)}`;
      };
      const paths = [...byPath.keys()].sort(compareText);
      const standard = paths.filter(isStandard).map(spec);
      const others = paths.filter((path) => !isStandard(path)).map(spec);
      return ["import (", ...standard, ...(standard.length && others.length ? [""] : []), ...others, ")"];
    },
    doc: goDoc,
    string: goString,
    literal: goLiteral,
    descriptor: goDescriptor,
  };
  return Object.freeze(writer);
}

/** The Go writer for a kit whose Go module root is `go`. A kit package import needs goWriterFor with the module path. */
export const goWriter: LanguageWriter = goWriterFor({ root: "go" });
