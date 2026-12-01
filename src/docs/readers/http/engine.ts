// The engine every raw-HTTP template runs on (design PR 9 section 3.6): RegExp patterns over the snippet
// text, then one unescape step per string kind. No tokenizer for any programming language: the literal
// readers below only know strings, numbers, brackets and the words true, false, null, True, False, None.
import type { JsonValue } from "../../../source/json.js";
import { multipartFields } from "../../lower/curl.js";
import { docValueFromJson, type DocValue, type WireCall } from "../../types.js";
import type { HttpPairPattern, HttpReaderTemplate, HttpUnescape } from "./types.js";


const SIMPLE_ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };

/** Backslash escapes; `keep` lists the escaped characters that stand for themselves. Any other escape is kept as written. */
function unbackslash(text: string, keep: string, controls: boolean): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch !== "\\" || i + 1 >= text.length) {
      out += ch;
      continue;
    }
    const next = text[i + 1]!;
    if (keep.includes(next)) {
      out += next;
      i += 1;
    } else if (controls && next in SIMPLE_ESCAPES) {
      out += SIMPLE_ESCAPES[next]!;
      i += 1;
    } else if (controls && next === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
      out += String.fromCharCode(Number.parseInt(text.slice(i + 2, i + 6), 16));
      i += 5;
    } else if (controls && next === "x" && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 2, i + 4))) {
      out += String.fromCharCode(Number.parseInt(text.slice(i + 2, i + 4), 16));
      i += 3;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Shell words: single and double quotes, backslash escapes outside single quotes, backslash-newline joins lines. */
export function shellWords(text: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      const end = close < 0 ? text.length : close;
      word += text.slice(i + 1, end);
      inWord = true;
      i = end;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j += 1) {
        if (text[j] === "\\" && j + 1 < text.length && '"\\$`'.includes(text[j + 1]!)) j += 1;
        word += text[j];
      }
      inWord = true;
      i = j;
    } else if (ch === "\\" && text[i + 1] === "\n") {
      i += 1;
    } else if (ch === "\\" && i + 1 < text.length) {
      word += text[i + 1];
      inWord = true;
      i += 1;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/**
 * A Python or JavaScript literal (dict or object, list, string, number, boolean, null) as JSON text. Bare object
 * keys are quoted, trailing commas dropped. Undefined when the text holds anything else (a call, a variable).
 */
export function literalToJson(text: string, dialect: "python" | "js"): string | undefined {
  let out = "";
  let i = 0;
  const words: Readonly<Record<string, string>> =
    dialect === "python" ? { True: "true", False: "false", None: "null" } : { true: "true", false: "false", null: "null" };
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || (dialect === "js" && ch === "`")) {
      let j = i + 1;
      let raw = "";
      for (; j < text.length && text[j] !== ch; j += 1) {
        if (text[j] === "\\" && j + 1 < text.length) {
          raw += text[j]! + text[j + 1]!;
          j += 1;
        } else {
          raw += text[j];
        }
      }
      if (j >= text.length) return undefined;
      if (ch === "`" && raw.includes("${")) return undefined;
      out += JSON.stringify(unbackslash(raw, "\\'\"`/", true));
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(i))![0];
      const after = text.slice(i + word.length);
      if (dialect === "js" && /^\s*:/.test(after)) out += JSON.stringify(word);
      else if (word in words) out += words[word];
      else return undefined;
      i += word.length;
      continue;
    }
    if (ch === ",") {
      if (/^,\s*[\]}]/.test(text.slice(i))) {
        i += 1;
        continue;
      }
    }
    if (ch === "#" && dialect === "python") {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (ch === "/" && dialect === "js" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * A Swift array or dictionary literal as JSON text: a bracket whose items are written key: value is a dictionary,
 * any other bracket an array; strings, numbers, true, false and nil. Undefined when the text holds anything else
 * (a variable, a call, string interpolation).
 */
export function swiftLiteralToJson(text: string): string | undefined {
  let i = 0;
  const space = (): void => {
    while (i < text.length) {
      if (/\s/.test(text[i]!)) i += 1;
      else if (text.startsWith("//", i)) i = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i);
      else break;
    }
  };
  const value = (): unknown => {
    space();
    const ch = text[i];
    if (ch === '"') {
      let raw = "";
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j += 1) {
        if (text[j] === "\\" && j + 1 < text.length) {
          if (text[j + 1] === "(") throw new Error("interpolation");
          raw += text[j]! + text[j + 1]!;
          j += 1;
        } else raw += text[j];
      }
      if (j >= text.length) throw new Error("unterminated string");
      i = j + 1;
      return unbackslash(raw, '\\"\'', true);
    }
    if (ch === "[") {
      i += 1;
      space();
      if (text[i] === ":") {
        i += 1;
        space();
        if (text[i] !== "]") throw new Error("bad empty dictionary");
        i += 1;
        return {};
      }
      const items: unknown[] = [];
      const entries: Array<[string, unknown]> = [];
      let dictionary: boolean | undefined;
      for (;;) {
        space();
        if (text[i] === "]") {
          i += 1;
          break;
        }
        const first = value();
        space();
        if (text[i] === ":") {
          if (dictionary === false || typeof first !== "string") throw new Error("mixed literal");
          dictionary = true;
          i += 1;
          entries.push([first, value()]);
        } else {
          if (dictionary === true) throw new Error("mixed literal");
          dictionary = false;
          items.push(first);
        }
        space();
        if (text[i] === ",") i += 1;
        else if (text[i] !== "]") throw new Error("expected , or ]");
      }
      return dictionary ? Object.fromEntries(entries) : items;
    }
    const word = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|nil)/.exec(text.slice(i))?.[0];
    if (!word) throw new Error("not a literal");
    i += word.length;
    return word === "nil" ? null : word === "true" ? true : word === "false" ? false : Number(word);
  };
  try {
    let out = value();
    space();
    // httpsnippet writes an empty body dictionary as `[] as [String : Any]`: at the top, [] is that empty dictionary.
    if (Array.isArray(out) && out.length === 0) out = {};
    return i >= text.length ? JSON.stringify(out) : undefined;
  } catch {
    return undefined;
  }
}

/** Text the client sends, from captured text. Literal modes return JSON text. Undefined when a literal is not plain data. */
export function unescapeText(text: string, mode: HttpUnescape): string | undefined {
  switch (mode) {
    case "c":
      return unbackslash(text, "\\\"'/?", true);
    case "php":
      return unbackslash(text, "\\\"$", true);
    case "php-single":
      return unbackslash(text, "\\'", false);
    case "ruby":
      return unbackslash(text, "\\\"#$'", true);
    case "csharp-verbatim":
      return text.replace(/""/g, '"');
    case "shell-single":
      return text.replace(/'\\''/g, "'");
    case "shell-word":
      return shellWords(text).join(" ");
    case "python-literal":
      return literalToJson(text, "python");
    case "js-literal":
      return literalToJson(text, "js");
    case "swift-literal":
      return swiftLiteralToJson(text);
    case "none":
      return text;
  }
}

function compile(source: string, flags: string): RegExp | undefined {
  try {
    return new RegExp(source, flags);
  } catch {
    return undefined;
  }
}

function definedGroups(match: RegExpExecArray): string[] {
  return match.slice(1).filter((group): group is string => group !== undefined);
}

function firstGroup(match: RegExpExecArray, group: number | undefined): string | undefined {
  return group === undefined ? definedGroups(match)[0] : match[group];
}

function pairs(pattern: HttpPairPattern, code: string): Array<[string, string]> {
  let text = code;
  if (pattern.scope !== undefined) {
    const scope = compile(pattern.scope, "m")?.exec(code);
    if (!scope) return [];
    text = scope[1] ?? "";
  }
  const re = compile(pattern.re, "gm");
  if (!re) return [];
  const out: Array<[string, string]> = [];
  for (const match of text.matchAll(re)) {
    const both = match[pattern.nameGroup] !== undefined;
    const defined = definedGroups(match as RegExpExecArray);
    const rawName = both ? match[pattern.nameGroup]! : defined[0];
    const rawValue = both ? (match[pattern.valueGroup] ?? "") : (defined[1] ?? "");
    if (rawName === undefined) continue;
    const name = pattern.nameMap?.[rawName] ?? unescapeText(rawName, pattern.unescape ?? "c") ?? rawName;
    const value = unescapeText(rawValue, pattern.unescape ?? "c");
    if (value === undefined) continue;
    out.push([name, value]);
  }
  return out;
}

/** Form fields from urlencoded text, or from shell words written name=value (httpie --form). */
function formFields(text: string): Array<[string, string]> {
  const trimmed = text.trim();
  if (!/\s/.test(trimmed)) return [...new URLSearchParams(trimmed)];
  const out: Array<[string, string]> = [];
  for (const word of shellWords(trimmed)) {
    const field = /^([A-Za-z0-9_.[\]-]+)=([\s\S]*)$/.exec(word);
    if (field && !word.startsWith(`${field[1]}==`)) out.push([field[1]!, field[2]!]);
  }
  return out;
}

function bodyOf(
  template: NonNullable<HttpReaderTemplate["body"]>,
  code: string,
  contentType: string | undefined,
): WireCall["body"] | undefined | null {
  const match = compile(template.re, "m")?.exec(code);
  if (!match) return undefined;
  const raw = firstGroup(match, template.group);
  if (raw === undefined) return undefined;
  const matched = template.group ?? match.findIndex((value, index) => index > 0 && value !== undefined);
  const mode = template.groupUnescape?.[matched] ?? template.unescape;
  const literal = mode === "python-literal" || mode === "js-literal" || mode === "swift-literal";
  const text = unescapeText(raw, mode);
  if (text === undefined) return null;
  let parsed: JsonValue | undefined;
  if (literal) {
    try {
      parsed = JSON.parse(text) as JsonValue;
    } catch {
      return null;
    }
  }
  const type = contentType?.toLowerCase() ?? "";
  // A multipart/form-data body given as a list of parts ([{name, value}] or [{name, fileName}], httpsnippet's Swift).
  if (/multipart\/form-data/.test(type) && Array.isArray(parsed) && parsed.every((part) => part !== null && typeof part === "object" && !Array.isArray(part) && typeof (part as Record<string, unknown>).name === "string")) {
    const parts = (parsed as Array<Record<string, JsonValue>>).map((part): [string, string] => [String(part.name), typeof part.fileName === "string" ? `@${part.fileName}` : typeof part.value === "string" ? part.value : JSON.stringify(part.value ?? "")]);
    return { encoding: "multipart", value: { t: "obj", fields: parts.map(([key, value]) => [key, { t: "lit", v: value }]) }, fields: parts.map(([key]) => key) };
  }
  // A multipart/form-data body written out with its boundary: its parts are the fields.
  if (typeof parsed !== "object" || parsed === null) {
    const plain = typeof parsed === "string" ? parsed : text;
    const parts = /multipart\/form-data/.test(type) || /^-{2,}\S+\r?\nContent-Disposition:/i.test(plain.trim()) ? multipartFields(plain) : undefined;
    if (parts) return { encoding: "multipart", value: { t: "obj", fields: parts.map(([key, value]) => [key, { t: "lit", v: value }]) }, fields: parts.map(([key]) => key) };
  }
  const encoding: "json" | "form" | "text" = /json/.test(type)
    ? "json"
    : /x-www-form-urlencoded/.test(type)
      ? "form"
      : type
        ? "text"
        : template.encoding;
  if (encoding === "form") {
    if (parsed !== undefined && parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const fields = Object.entries(parsed).map(([key, value]): [string, DocValue] => [key, docValueFromJson(typeof value === "string" ? value : JSON.stringify(value))]);
      return { encoding, value: { t: "obj", fields }, fields: fields.map(([key]) => key) };
    }
    const form = formFields(typeof parsed === "string" ? parsed : text);
    return { encoding, value: { t: "obj", fields: form.map(([key, value]) => [key, { t: "lit", v: value }]) }, fields: form.map(([key]) => key) };
  }
  if (encoding === "json") {
    let json: JsonValue | undefined = parsed;
    if (json === undefined || typeof json === "string") {
      try {
        json = JSON.parse(typeof json === "string" ? json : text) as JsonValue;
      } catch {
        json = undefined;
      }
    }
    if (json !== undefined) {
      const fields = json !== null && typeof json === "object" && !Array.isArray(json) ? Object.keys(json) : [];
      return { encoding, value: docValueFromJson(json), fields };
    }
  }
  const plain = typeof parsed === "string" ? parsed : text;
  return { encoding: "text", value: { t: "lit", v: plain }, fields: [] };
}

/** The request a snippet in this template's idiom sends, or undefined when the template does not apply or the URL is not read. */
export function runHttpReader(template: HttpReaderTemplate, code: string): WireCall | undefined {
  for (const source of template.require) {
    if (!compile(source, "m")?.test(code)) return undefined;
  }
  const methodMatch = compile(template.method.re, "m")?.exec(code);
  const methodRaw = methodMatch ? firstGroup(methodMatch, template.method.group) : undefined;
  const methodWord = methodRaw === undefined ? template.method.default : (template.method.map?.[methodRaw] ?? methodRaw);
  if (methodWord === undefined) return undefined;
  const method = methodWord.toUpperCase();

  const urlMatch = compile(template.url.re, "m")?.exec(code);
  if (!urlMatch) return undefined;
  const urlRaw = template.url.group === undefined ? definedGroups(urlMatch).join("") : urlMatch[template.url.group];
  if (urlRaw === undefined) return undefined;
  const urlText = unescapeText(urlRaw.trim(), "c") ?? urlRaw;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(urlText) ? urlText : `https://${urlText.replace(/^\/\//, "")}`);
  } catch {
    return undefined;
  }

  const query: WireCall["query"] = [...url.searchParams].map(([name, value]) => [name, { t: "lit", v: value }]);
  if (template.query) for (const [name, value] of pairs(template.query, code)) query.push([name, { t: "lit", v: value }]);
  const headerPairs = template.headers ? pairs(template.headers, code) : [];
  const headers: WireCall["headers"] = headerPairs.map(([name, value]) => [name, { t: "lit", v: value }]);
  const contentType = headerPairs.find(([name]) => name.toLowerCase() === "content-type")?.[1];

  const call: WireCall = {
    kind: "wire",
    method,
    host: url.host,
    path: url.pathname,
    query,
    headers,
    via: `reader:${template.id}`,
    span: { start: 0, end: code.length },
  };
  if (template.body) {
    const body = bodyOf(template.body, code, contentType);
    if (body === null) return undefined;
    if (body) call.body = body;
  }
  if (!call.body && template.multipart) {
    const parts = pairs(template.multipart, code);
    if (parts.length) call.body = { encoding: "multipart", value: { t: "obj", fields: parts.map(([name, value]) => [name, { t: "lit", v: value }]) }, fields: parts.map(([name]) => name) };
  }
  return call;
}
