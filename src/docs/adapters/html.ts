// The one HTML reader every docs adapter shares (design PR 9 section 4.3, DECISIONS.md 2026-12-01: parse5 is
// the one HTML reader). This is the only file that imports parse5. It turns a page into a small element tree
// that keeps every script element with its text, decodes entities exactly once (parse5 decodes text and
// attribute values; each node keeps the offsets of its raw source, which is the offset map back to the page),
// and answers the questions adapters ask: elements by class or tag, text with `<br>` as a newline, the heading
// path above an element, the language of a `pre`. It never fetches and never runs a script.
import type { DefaultTreeAdapterTypes } from "parse5";

type Parse5 = typeof import("parse5");
let parse5: Parse5 | undefined;

/**
 * Loads parse5. It loads only when a page is HTML: a run over Markdown pages never needs it (about 10 ms of every
 * docs-check start). Every entry point awaits this before it parses (docs/model.ts buildDocsModel, routes-view
 * extractDocs). parse5 is an ES module only, and loading it from synchronous code would need require(esm), which
 * Node 22.0 to 22.11 lack (package.json allows node >= 22), so parseHtml never loads it itself.
 */
export async function htmlParserReady(): Promise<void> {
  parse5 ??= await import("parse5");
}

function parser(): Parse5 {
  if (!parse5) throw new Error("the HTML reader is not loaded: await htmlParserReady() before parsing HTML");
  return parse5;
}

export interface HtmlElement {
  kind: "element";
  tag: string;
  attrs: Readonly<Record<string, string>>;
  children: HtmlNode[];
  parent?: HtmlElement;
  /** Zero-based offsets of the element's raw source in the page, start tag to end tag. */
  start: number;
  end: number;
  /** One-based line of the start tag in the page. */
  line: number;
}

export interface HtmlText {
  kind: "text";
  /** Decoded once. For a script or style element this is the raw text, which HTML never decodes. */
  text: string;
  parent?: HtmlElement;
  start: number;
  end: number;
  line: number;
}

export type HtmlNode = HtmlElement | HtmlText;

export interface HtmlPage {
  root: HtmlElement;
  text: string;
  /** One-based line of a zero-based offset in the page. */
  lineAt(offset: number): number;
}

type P5Node = DefaultTreeAdapterTypes.Node;
type P5Element = DefaultTreeAdapterTypes.Element;

function isP5Element(node: P5Node): node is P5Element {
  return "tagName" in node;
}

/** Parses a page. Malformed markup is read the way a browser reads it; nothing is dropped, scripts included. */
export function parseHtml(text: string): HtmlPage {
  const document = parser().parse(text, { sourceCodeLocationInfo: true });
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineAt = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const root: HtmlElement = { kind: "element", tag: "#document", attrs: {}, children: [], start: 0, end: text.length, line: 1 };
  const convert = (from: P5Node, into: HtmlElement): void => {
    const children = isP5Element(from) && from.tagName === "template" ? (from as DefaultTreeAdapterTypes.Template).content.childNodes : "childNodes" in from ? from.childNodes : [];
    for (const child of children) {
      if (child.nodeName === "#text") {
        const textNode = child as DefaultTreeAdapterTypes.TextNode;
        const loc = textNode.sourceCodeLocation;
        const start = loc?.startOffset ?? into.start;
        into.children.push({ kind: "text", text: textNode.value, parent: into, start, end: loc?.endOffset ?? start, line: loc?.startLine ?? lineAt(start) });
        continue;
      }
      if (!isP5Element(child)) continue;
      const loc = child.sourceCodeLocation;
      const start = loc?.startOffset ?? into.start;
      const attrs: Record<string, string> = {};
      for (const attr of child.attrs) if (!(attr.name in attrs)) attrs[attr.name] = attr.value;
      const element: HtmlElement = { kind: "element", tag: child.tagName, attrs, children: [], parent: into, start, end: loc?.endOffset ?? start, line: loc?.startLine ?? lineAt(start) };
      into.children.push(element);
      convert(child, element);
    }
  };
  convert(document, root);
  return { root, text, lineAt };
}

/** Every element under `root` in document order, `root` excluded. */
export function elements(root: HtmlElement): HtmlElement[] {
  const out: HtmlElement[] = [];
  const stack: HtmlNode[] = [...root.children].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (node.kind !== "element") continue;
    out.push(node);
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i]!);
  }
  return out;
}

export function classList(element: HtmlElement): string[] {
  return (element.attrs.class ?? "").split(/\s+/).filter(Boolean);
}

/** True when the class attribute holds `name` as a whole token. */
export function hasClass(element: HtmlElement, name: string): boolean {
  return classList(element).includes(name);
}

export function closest(element: HtmlElement, test: (candidate: HtmlElement) => boolean): HtmlElement | undefined {
  for (let node: HtmlElement | undefined = element.parent; node; node = node.parent) if (test(node)) return node;
  return undefined;
}

export function isInside(element: HtmlElement, ancestor: HtmlElement): boolean {
  for (let node: HtmlElement | undefined = element.parent; node; node = node.parent) if (node === ancestor) return true;
  return false;
}

/** Elements a reader does not see in a code block: copy buttons and their "Copied" notes. */
function hidden(element: HtmlElement): boolean {
  return element.tag === "button" || element.attrs["aria-hidden"] === "true" || element.attrs["data-mdast"] === "ignore";
}

/** Text of an element as a reader sees it: `<br>` is a newline, buttons and aria-hidden parts are left out. */
export function textOf(element: HtmlElement): string {
  let out = "";
  const visit = (node: HtmlNode): void => {
    if (node.kind === "text") {
      out += node.text;
      return;
    }
    if (node.tag === "br") {
      out += "\n";
      return;
    }
    if (node !== element && hidden(node)) return;
    for (const child of node.children) visit(child);
  };
  visit(element);
  return out;
}

/** The raw text of a script element, which HTML never decodes. */
export function scriptText(script: HtmlElement): string {
  return script.children.map((child) => (child.kind === "text" ? child.text : "")).join("");
}

/** Every script element of the page with its text. Scripts are read, never deleted. */
export function scripts(page: HtmlPage): Array<{ element: HtmlElement; attrs: Readonly<Record<string, string>>; text: string; line: number }> {
  return elements(page.root)
    .filter((element) => element.tag === "script")
    .map((element) => ({ element, attrs: element.attrs, text: scriptText(element), line: element.line }));
}

const HEADING = /^h([1-6])$/;

/**
 * The heading path above each element, computed in one pass in document order. A heading closes every
 * heading of its level or deeper. The heading's own text is read with textOf, so anchor links inside it
 * keep their words and lose their markup.
 */
export function headingPaths(page: HtmlPage): Map<HtmlElement, string[]> {
  const out = new Map<HtmlElement, string[]>();
  const stack: Array<{ level: number; text: string }> = [];
  for (const element of elements(page.root)) {
    out.set(element, stack.map((entry) => entry.text));
    const match = HEADING.exec(element.tag);
    if (!match) continue;
    const level = Number(match[1]);
    while (stack.length && stack.at(-1)!.level >= level) stack.pop();
    // Anchor links add a zero-width space (Docusaurus hash-link, MEASURED); it is not part of the heading.
    const text = textOf(element).replace(/[\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
    if (text) stack.push({ level, text });
  }
  return out;
}

/** The language a `pre` declares, from `language-x`, `lang-x` or `data-language`/`data-lang` on the pre, its code, or a container. */
export function codeLanguage(pre: HtmlElement): string {
  const candidates: HtmlElement[] = [pre];
  const code = pre.children.find((child): child is HtmlElement => child.kind === "element" && child.tag === "code");
  if (code) candidates.push(code);
  for (let node = pre.parent, depth = 0; node && depth < 3; node = node.parent, depth += 1) candidates.push(node);
  for (const element of candidates) {
    const data = element.attrs["data-language"] ?? element.attrs["data-lang"];
    if (data) return data.toLowerCase();
    for (const name of classList(element)) {
      const match = /^(?:language|lang)-([\w+#.-]+)$/.exec(name);
      if (match && match[1]) return match[1].toLowerCase();
    }
  }
  return "";
}

/** The code text of a `pre`: entities decoded, highlighter markup gone, one leading newline and trailing blanks trimmed. */
export function preCode(pre: HtmlElement): string {
  return textOf(pre).replace(/^\n/, "").replace(/\s+$/, "");
}

/** Text with whitespace runs folded, for comparing two renderings of one block. */
export function foldedText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The JSON object that starts at the first `{` after `marker` in a script, found by bracket depth outside
 * strings and parsed with JSON.parse. Undefined when the marker is absent or the object does not parse.
 */
export function jsonObjectAfter(script: string, marker: string): Record<string, unknown> | undefined {
  const at = script.indexOf(marker);
  if (at < 0) return undefined;
  const open = script.indexOf("{", at + marker.length);
  if (open < 0) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = open; i < script.length; i += 1) {
    const ch = script[i];
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const value: unknown = JSON.parse(script.slice(open, i + 1));
          return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}
