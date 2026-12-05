/**
 * The Python writer (design-pr6 4.6, 5.10 and 5.14). Imports are relative
 * inside the kit package and grouped the way isort groups them:
 * `from __future__ import annotations` first, then the standard library,
 * third party, and local. One method tree renders as a sync and an async
 * method by structure (pyMethod): `async def` and the return type are chosen
 * by the mode, and the body is built by the method for that mode. No text of
 * one form is rewritten into the other.
 */
import type { OperationDescriptorData } from "../../emit/descriptor.js";
import type { JsonValue } from "../../source/json.js";
import { isEmptyDoc, proseLines, type DocBlock } from "../doc.js";
import { code, indent, join, layout, lines, type Code, type LanguageWriter, type Part } from "../file.js";
import { external, externalPackage, isExternal, type Sym } from "../sym.js";
import { compareText, definedEntries, INLINE_WIDTH, numberText, pathSegments } from "./shared.js";

/**
 * A Python string literal. Allowed escaping (no-text-patching list): JSON.stringify builds the literal from the value;
 * every JSON escape (\" \\ \b \f \n \r \t \uXXXX) means the same in a Python str literal.
 */
export function pyString(value: string): string {
  return JSON.stringify(value);
}

function inlineLiteral(value: JsonValue): string {
  if (value === null) return "None";
  if (typeof value === "string") return pyString(value);
  if (typeof value === "number") return numberText(value);
  if (typeof value === "boolean") return value ? "True" : "False";
  if (Array.isArray(value)) return `[${value.map(inlineLiteral).join(", ")}]`;
  return `{${definedEntries(value).map(([key, item]) => `${pyString(key)}: ${inlineLiteral(item)}`).join(", ")}}`;
}

function pyLiteral(value: JsonValue): Code {
  const inline = inlineLiteral(value);
  if (inline.length <= INLINE_WIDTH || value === null || typeof value !== "object") return code`${inline}`;
  if (Array.isArray(value)) return code`[\n${indent(lines(value.map((item) => code`${pyLiteral(item)},`)))}\n]`;
  return code`{\n${indent(lines(definedEntries(value).map(([key, item]) => code`${pyString(key)}: ${pyLiteral(item)},`)))}\n}`;
}

/**
 * The rows of a descriptor literal (design G6-08 budget): a value whose line fits LINE_WIDTH stays inline; otherwise
 * it opens a block whose entries are packed into rows as wide as the line allows, the way callPart packs arguments,
 * and an entry that still does not fit opens its own block. `prefix` and `suffix` are counted in the width.
 */
function packedLiteral(prefix: string, value: JsonValue, suffix: string, depth: number): string[] {
  const pad = "    ".repeat(depth);
  const inline = `${pad}${prefix}${inlineLiteral(value)}${suffix}`;
  if (inline.length <= LINE_WIDTH || value === null || typeof value !== "object") return [inline];
  const inner = "    ".repeat(depth + 1);
  const entries: [string, JsonValue][] = Array.isArray(value)
    ? value.map((item): [string, JsonValue] => ["", item])
    : definedEntries(value).map(([key, item]): [string, JsonValue] => [`${pyString(key)}: `, item]);
  const rows: string[] = [];
  let row = "";
  for (const [key, item] of entries) {
    const entry = packedLiteral(key, item, ",", depth + 1);
    if (entry.length > 1) {
      if (row) rows.push(row);
      row = "";
      rows.push(...entry);
      continue;
    }
    const text = entry[0]!.slice(inner.length);
    if (row && row.length + 1 + text.length > LINE_WIDTH) {
      rows.push(row);
      row = "";
    }
    row = row ? `${row} ${text}` : `${inner}${text}`;
  }
  if (row) rows.push(row);
  return Array.isArray(value) ? [`${pad}${prefix}[`, ...rows, `${pad}]${suffix}`] : [`${pad}${prefix}{`, ...rows, `${pad}}${suffix}`];
}

/**
 * Docstring text. Allowed escaping (no-text-patching list): a backslash is doubled, and a quote next to another quote
 * or at the very end is escaped, so prose can never close the docstring early.
 */
function docstringText(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!;
    if (ch === "\\") out += "\\\\";
    else if (ch === "\"" && (text[index - 1] === "\"" || text[index + 1] === "\"" || index === text.length - 1)) out += "\\\"";
    else out += ch;
  }
  return out;
}

function pyDoc(block: DocBlock): Code {
  if (isEmptyDoc(block)) return code``;
  const body: string[] = [];
  const paragraph = (text: readonly string[]): void => {
    if (!text.length) return;
    if (body.length) body.push("");
    body.push(...text);
  };
  const section = (title: string, items: readonly string[]): void => {
    if (items.length) paragraph([`${title}:`, ...items.map((item) => (item ? `    ${item}` : ""))]);
  };
  const flat = (text: string): string => proseLines(text).map((line) => line.trim()).join(" ");
  if (block.summary) paragraph(proseLines(block.summary));
  if (block.description) paragraph(proseLines(block.description));
  if (block.route) paragraph([`${block.route.method.toUpperCase()} ${block.route.path}`]);
  section("Args", (block.params ?? []).map((param) => `${param.name}: ${flat(param.text)}`));
  if (block.returns) section("Returns", proseLines(block.returns));
  section("Raises", (block.throws ?? []).map((item) => `${item.name}: ${flat(item.text)}`));
  if (block.example) section("Example", proseLines(block.example.code));
  if (block.see) paragraph([`See ${flat(block.see)}`]);
  if (block.deprecated !== undefined) section("Deprecated", [block.deprecated === true ? "Do not use." : flat(block.deprecated)]);
  const text = body.map(docstringText);
  if (text.length === 1) return code`"""${text[0]!}"""`;
  return lines([`"""${text[0]!}`, ...text.slice(1), `"""`]);
}

/** Top-level module names of the standard library that a kit can import (Python 3.9 and later). */
const STANDARD_LIBRARY: ReadonlySet<string> = new Set([
  "__future__", "abc", "argparse", "array", "asyncio", "base64", "binascii", "bisect", "builtins", "calendar", "cgi",
  "codecs", "collections", "concurrent", "contextlib", "contextvars", "copy", "csv", "dataclasses", "datetime",
  "decimal", "difflib", "email", "enum", "errno", "fnmatch", "fractions", "functools", "gc", "getpass", "glob", "gzip",
  "hashlib", "heapq", "hmac", "html", "http", "importlib", "inspect", "io", "ipaddress", "itertools", "json", "keyword",
  "logging", "math", "mimetypes", "numbers", "operator", "os", "pathlib", "pickle", "platform", "pprint", "queue",
  "random", "re", "secrets", "select", "shlex", "shutil", "signal", "socket", "ssl", "stat", "string", "struct",
  "subprocess", "sys", "tempfile", "textwrap", "threading", "time", "timeit", "traceback", "types", "typing",
  "unicodedata", "unittest", "urllib", "uuid", "warnings", "weakref", "zipfile", "zlib", "zoneinfo",
]);

/** `from <module> import` for a kit module, relative to the importing module's package. `__init__` is the package itself. */
function relativeModule(from: string, to: string): string {
  const fromDir = pathSegments(from).slice(0, -1);
  const target = pathSegments(to);
  if (target[target.length - 1] === "__init__") target.pop();
  let common = 0;
  while (common < fromDir.length && common < target.length && fromDir[common] === target[common]) common += 1;
  const rest = target.slice(common);
  return `${".".repeat(fromDir.length - common + 1)}${rest.join(".")}`;
}

const PY_HEADER = "# Generated by Lockstep. Do not edit by hand.";
const LINE_WIDTH = 88;

export interface PyWriterOptions { readonly header?: string }

export function pyWriterFor(options: PyWriterOptions = {}): LanguageWriter {
  const writer: LanguageWriter = {
    language: "python",
    indentUnit: "    ",
    fileHeader: options.header ?? PY_HEADER,
    blankLinesAfterImports: 2,
    ref: (symbol) => symbol.name,
    imports(module, used) {
      const groups = { standard: new Map<string, Set<string>>(), third: new Map<string, Set<string>>(), local: new Map<string, Set<string>>() };
      for (const symbol of used) {
        let from: string;
        let group: keyof typeof groups;
        if (isExternal(symbol)) {
          from = externalPackage(symbol);
          const top = from.includes(".") ? from.slice(0, from.indexOf(".")) : from;
          group = STANDARD_LIBRARY.has(top) ? "standard" : "third";
        } else {
          from = relativeModule(module, symbol.module);
          group = "local";
        }
        const names = groups[group].get(from) ?? new Set<string>();
        names.add(symbol.name);
        groups[group].set(from, names);
      }
      const render = (map: Map<string, Set<string>>): string[] => [...map.keys()].sort(compareText).flatMap((from) => {
        const names = [...map.get(from)!].sort(compareText);
        const one = `from ${from} import ${names.join(", ")}`;
        return one.length <= LINE_WIDTH ? [one] : [`from ${from} import (`, ...names.map((name) => `    ${name},`), ")"];
      });
      const out = ["from __future__ import annotations"];
      for (const group of [groups.standard, groups.third, groups.local]) {
        const block = render(group);
        if (block.length) out.push("", ...block);
      }
      return out;
    },
    doc: pyDoc,
    string: pyString,
    literal: pyLiteral,
    descriptor(name: string, data: OperationDescriptorData, type?: Sym): Code {
      const prefix = type ? `${name}: ${type.name} = ` : `${name} = `;
      const rows = packedLiteral(prefix, data as unknown as JsonValue, "", 0);
      const value = lines([rows[0]!.slice(prefix.length), ...rows.slice(1)]);
      return type ? code`${name}: ${type} = ${value}` : code`${name} = ${value}`;
    },
  };
  return Object.freeze(writer);
}

export const pyWriter: LanguageWriter = pyWriterFor();

// ---------------------------------------------------------------------------------------------------------------------
// One method tree, two renders

export interface PyParam { name: string; type: Part; default?: Part; keywordOnly: boolean }

export interface PyMethod {
  name: string;
  params: readonly PyParam[];
  returns: { sync: Part; async: Part };
  doc: DocBlock;
  /** The async render's docstring when it differs (a shorter twin of `doc`); `doc` otherwise. */
  asyncDoc?: DocBlock;
  overloads?: readonly PyMethod[];
  /** The body with the runtime call. `await` and the async client are chosen by the render mode, not by text replacement. */
  body(mode: "sync" | "async"): Code;
  decorators?: readonly Part[];
}

const OVERLOAD = external("typing", "overload", "value");

function signature(method: PyMethod, mode: "sync" | "async", tail: string): Code {
  let keywordStarted = false;
  const params: Part[] = ["self"];
  for (const param of method.params) {
    if (param.keywordOnly && !keywordStarted) {
      params.push("*");
      keywordStarted = true;
    } else if (!param.keywordOnly && keywordStarted) {
      throw new Error(`codegen: ${method.name}: positional parameter ${param.name} after a keyword-only one`);
    }
    params.push(param.default === undefined ? code`${param.name}: ${param.type}` : code`${param.name}: ${param.type} = ${param.default}`);
  }
  const head = `${mode === "async" ? "async " : ""}def ${method.name}(`;
  const returns = mode === "async" ? method.returns.async : method.returns.sync;
  return layout((ctx) => {
    const one = ctx.text(code`${head}${join(params, ", ")}) -> ${returns}${tail}`);
    if (!one.includes("\n") && one.length <= LINE_WIDTH - 4) return ctx.write(one);
    ctx.write(ctx.text(code`${head}\n${indent(lines(params.map((param) => code`${param},`)))}\n) -> ${returns}${tail}`));
  });
}

/** The method in one mode: overload stubs, decorators, the signature, the docstring and the body. */
export function pyMethod(method: PyMethod, mode: "sync" | "async"): Code {
  const out: Part[] = [];
  for (const overload of method.overloads ?? []) {
    out.push(...(overload.decorators ?? []).map((decorator) => code`@${decorator}`), code`@${OVERLOAD}`, signature(overload, mode, ": ..."));
  }
  out.push(...(method.decorators ?? []).map((decorator) => code`@${decorator}`), signature(method, mode, ":"));
  const block = mode === "async" ? method.asyncDoc ?? method.doc : method.doc;
  const doc = isEmptyDoc(block) ? undefined : indent(pyDoc(block));
  out.push(doc, indent(method.body(mode)));
  return lines(out);
}
