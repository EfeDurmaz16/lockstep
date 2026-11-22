// The dialect engine: run one pack's rules over a source's files. A rule picks the blocks of a file
// (functions, classes, top-level statements, or the whole file), keeps those where every `require`
// pattern and no `exclude` pattern matches, and reads a verb and a path from each with regular
// expressions, or from the helper function the block calls to build its request. Both read: a request
// fact with provenance "dialect", sited at the call that sends it when the rule names that call. Only
// one: an unread site. A file
// above the in-memory limit is read line by line through BlockStream, so a 22 MB generated module is
// read, never skipped.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { asVerb, cleanPath, routeShape, unifyHoles, type HttpVerb } from "../../match/route.js";
import { regionOf, type ProducerOutput } from "../assemble.js";
import { globRegex, type SourceFile } from "../files.js";
import { holeNameOf } from "../lex.js";
import { requestId, segmentsOf, type RequestFact, type SourceRef, type UnreadSite } from "../model.js";
import { cachedRegex, SNIPPET_MAX } from "../text.js";
import { BlockStream, splitBlocks, type Block } from "./blocks.js";
import type { Capture, DialectPack, DialectRule } from "./types.js";

/** Files larger than this are read by the streaming pass. */
export const IN_MEMORY_BYTES = 4 * 1024 * 1024;

/** One piece of a file the rules run over: the whole file, or one chunk of a streamed file. */
interface View {
  blocks: Block[];
  text: string;
  first: number;
}

// ---------------------------------------------------------------------------------------------
// Captured text to a value.

type Piece = { lit: string } | { hole: string };

const LITERAL = /([fFrRbBuU]{0,2}|[A-Za-z_$][\w$.]*)?(`(?:\\[\s\S]|\$\{[^}]*\}|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')/g;

/** The literal text of one quoted string, with `${x}`, `{$x}` and `$x` interpolations written as holes. */
function literalText(quoted: string): string {
  const quote = quoted[0]!;
  const body = quoted.slice(1, -1);
  if (quote === "`") return body.replace(/\$\{([^}]*)\}/g, (_, expression: string) => `{${holeNameOf(expression)}}`);
  if (quote === '"') {
    return body
      .replace(/\{\$([^}]*)\}/g, (_, expression: string) => `{${holeNameOf(expression)}}`)
      .replace(/\$([A-Za-z_]\w*)(?:->\w+)*/g, (_, name: string) => `{${name}}`);
  }
  return body;
}

/**
 * Literals and the operands between them, in order: `"/x/" + id + "/y"`, `'/x/' . $id`, a template
 * string, an f-string. A text with no quote at all is the literal text itself (the rule captured
 * inside the quotes), unless it is a bare identifier or call, which is a hole.
 */
function piecesOf(text: string): Piece[] {
  if (!/["'`]/.test(text)) {
    const trimmed = text.trim();
    // An identifier or a call is a value the rule could not see, not path text.
    return /^[A-Za-z_$][\w$.]*(?:\(.*\))?$/.test(trimmed) && !trimmed.includes("/") ? [{ hole: holeNameOf(trimmed) }] : [{ lit: trimmed }];
  }
  const pieces: Piece[] = [];
  let from = 0;
  const operand = (between: string): void => {
    const rest = between.replace(/^[\s+.,()]*|[\s+.,()]*$/g, "");
    if (rest) pieces.push({ hole: holeNameOf(rest) });
  };
  LITERAL.lastIndex = 0;
  for (let match = LITERAL.exec(text); match; match = LITERAL.exec(text)) {
    operand(text.slice(from, match.index));
    pieces.push({ lit: literalText(match[2]!) });
    from = match.index + match[0].length;
  }
  operand(text.slice(from));
  return pieces;
}

/** Pieces joined as one path; with `slash`, a "/" goes between two pieces that do not already meet at one. */
function joinPieces(pieces: readonly Piece[], slash: boolean): string {
  let out = "";
  const used = new Map<string, number>();
  for (const piece of pieces) {
    let text: string;
    if ("lit" in piece) text = piece.lit;
    else {
      const count = (used.get(piece.hole) ?? 0) + 1;
      used.set(piece.hole, count);
      text = `{${count === 1 ? piece.hole : `${piece.hole}${count}`}}`;
    }
    if (!text) continue;
    if (slash && out && !out.endsWith("/") && !text.startsWith("/")) out += "/";
    out += text;
  }
  return out;
}

/** The arguments of each call in a chain (`.seg("a").seg(b)`), the right-hand sides of indexed assignments (`p[0] = "a"`), or a comma list. */
function joinArgs(text: string): string {
  const assigned = [...text.matchAll(/\[\s*\d+\s*\]\s*=\s*([^\n;]+)/g)];
  if (assigned.length) return joinPieces(assigned.flatMap((match) => argPieces(match[1]!.trim())), true);
  const groups: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const close = text.indexOf(ch, i + 1);
      if (close !== -1) i = close;
      continue;
    }
    if (ch === "(") {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0 && start !== -1) groups.push(text.slice(start, i));
    }
  }
  const lists = groups.length ? groups : [text];
  return joinPieces(lists.flatMap((list) => splitTopLevel(list).flatMap(argPieces)), true);
}

/** One argument: its literals, or one hole. */
function argPieces(argument: string): Piece[] {
  const trimmed = argument.trim();
  if (!trimmed) return [];
  if (!/["'`]/.test(trimmed)) return [{ hole: holeNameOf(trimmed) }];
  return piecesOf(trimmed);
}

function splitTopLevel(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      const close = list.indexOf(ch, i + 1);
      if (close !== -1) i = close;
    } else if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "," && depth === 0) {
      out.push(list.slice(from, i));
      from = i + 1;
    }
  }
  out.push(list.slice(from));
  return out;
}

function transformed(value: string, capture: Capture, groups: readonly string[]): string {
  switch (capture.transform) {
    case undefined:
      return value;
    case "upper":
      return value.toUpperCase();
    case "join-args":
      return groups.length > 1 ? joinPieces(groups.map((lit) => ({ lit })), true) : joinArgs(value);
    case "printf-holes": {
      let n = 0;
      return joinPieces(piecesOf(value), false).replace(/%%|%[-+ 0#]*\d*(?:\.\d+)?[sdvqxXfFt]/g, (token) => (token === "%%" ? "%" : `{arg${(n += 1)}}`));
    }
    case "brace-holes":
      return joinPieces(piecesOf(value), false)
        .replace(/\{[+#./;?&][^}]*\}/g, (token, offset: number) => (token.startsWith("{+") && offset === 0 ? "" : token.startsWith("{+") ? `{${holeNameOf(token.slice(2, -1))}}` : ""))
        .replace(/\{([^}]*)\}/g, (_, inner: string) => `{${/^[A-Za-z_][\w-]*\*?$/.test(inner) ? inner.replace(/\*$/, "") : holeNameOf(inner)}}`);
    case "colon-holes":
      return joinPieces(piecesOf(value), false).replace(/(^|\/):([A-Za-z_]\w*)/g, "$1{$2}");
    case "dollar-holes":
    case "strip-quotes":
      return joinPieces(piecesOf(value), false);
  }
}

function finished(value: string, capture: Capture, groups: readonly string[], stripPrefix?: string): string {
  let text = value;
  if (stripPrefix && text.startsWith(stripPrefix)) text = text.slice(stripPrefix.length);
  text = transformed(text, capture, groups);
  for (const [pattern, replacement] of capture.replace ?? []) text = text.replace(new RegExp(pattern), replacement);
  return capture.map?.[text] ?? text;
}

interface Hit {
  value: string;
  index: number;
  line: number;
}

interface Scope {
  text: string;
  startLine: number;
}

/** Line numbers of offsets that only grow: each call continues from the last one. */
function lineCounter(scope: Scope): (index: number) => number {
  let line = scope.startLine;
  let at = scope.text.indexOf("\n");
  return (index: number): number => {
    while (at !== -1 && at < index) {
      line += 1;
      at = scope.text.indexOf("\n", at + 1);
    }
    return line;
  };
}

/** Every match (or the first) of a capture in its scope, with its line. A capture that never matches gives its default once. */
function captureAll(capture: Capture, scopes: Readonly<Record<"unit" | "file" | "class", Scope>>, all: boolean, stripPrefix?: string): Hit[] {
  const scope = scopes[capture.scope ?? "unit"];
  // "d": group offsets, so a hit's line is where the captured text is, not where the pattern starts.
  const re = cachedRegex(capture.re, all ? "dgm" : "dm");
  const hits: Hit[] = [];
  const lineAt = lineCounter(scope);
  for (let match = re.exec(scope.text); match; match = all ? re.exec(scope.text) : null) {
    if (match[0].length === 0) re.lastIndex += 1;
    const groups = match.slice(1).filter((group): group is string => group !== undefined);
    const at = capture.group !== undefined ? capture.group : match.findIndex((group, index) => index > 0 && group !== undefined);
    const raw = at > 0 ? match[at] : match.length === 1 ? match[0] : undefined;
    if (raw === undefined) continue;
    const index = (at > 0 ? match.indices?.[at]?.[0] : undefined) ?? match.index;
    hits.push({ value: finished(raw, capture, capture.group === undefined ? groups : [raw], stripPrefix), index, line: lineAt(index) });
  }
  if (!hits.length && capture.default !== undefined) hits.push({ value: capture.default, index: -1, line: scopes.unit.startLine });
  return hits;
}

// ---------------------------------------------------------------------------------------------
// Units and rules.

function unitsOf(rule: DialectRule, view: View): Block[] {
  if (rule.unit === "file") {
    const lines = view.text.split("\n").length;
    return [{ kind: "statement", name: "", startLine: view.first, endLine: view.first + lines - 1, text: view.text }];
  }
  return view.blocks.filter((block) => block.kind === rule.unit);
}

/** Selected units that hold no other selected unit: a request read once, by its innermost block. */
function innermost(units: readonly Block[]): Block[] {
  const sorted = [...units].sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  const holder = new Set<Block>();
  const stack: Block[] = [];
  for (const unit of sorted) {
    while (stack.length && stack[stack.length - 1]!.endLine < unit.startLine) stack.pop();
    for (const outer of stack) if (outer.endLine >= unit.endLine) holder.add(outer);
    stack.push(unit);
  }
  return sorted.filter((unit) => !holder.has(unit));
}

function snippetAt(scope: Scope, line: number): string {
  return (scope.text.split("\n")[line - scope.startLine] ?? "").trim().slice(0, SNIPPET_MAX);
}

interface Sink {
  requests: RequestFact[];
  unread: UnreadSite[];
  ids: Set<string>;
}

/**
 * The static prefix of a path cleanPath already accepted: the text before its first hole, no trailing slash.
 * The evaluator's staticPrefix (eval/summaries.ts) starts from a value whose literal part may still carry a
 * host or a query, so it cleans that part itself and needs a letter; the two inputs differ, so the rules do.
 */
function staticPrefix(path: string): string | undefined {
  const prefix = path.split("{", 1)[0]!.replace(/\/+$/, "");
  return prefix && prefix !== "/" ? prefix : undefined;
}

/** Lines of the matches of `send` in the unit, in order. */
function sendLines(pattern: string, unit: Scope): number[] {
  const re = cachedRegex(pattern, "gm");
  const lineAt = lineCounter(unit);
  const lines: number[] = [];
  for (let match = re.exec(unit.text); match; match = re.exec(unit.text)) {
    if (match[0].length === 0) re.lastIndex += 1;
    lines.push(lineAt(match.index));
  }
  return lines;
}

/** The function the unit calls to build its request (rule.helper): same owner first, else the first of that name in the view. */
function helperOf(rule: DialectRule, unit: Block, view: View): Block | undefined {
  const name = cachedRegex(rule.helper!, "m").exec(unit.text)?.[1];
  if (!name) return undefined;
  const named = view.blocks.filter((block) => block.kind === "function" && block.name === name && block !== unit);
  return named.find((block) => block.owner === unit.owner) ?? named[0];
}

function applyRule(rule: DialectRule, view: View, file: SourceFile, sink: Sink): void {
  const needsClass = [rule.verb, rule.path, rule.operationId, rule.impl].some((capture) => capture !== undefined && !("const" in capture) && capture.scope === "class");
  const fileScope: Scope = { text: view.text, startLine: view.first };
  const selected = innermost(
    unitsOf(rule, view).filter((unit) => rule.require.every((pattern) => cachedRegex(pattern, "m").test(unit.text)) && !(rule.exclude ?? []).some((pattern) => cachedRegex(pattern, "m").test(unit.text))),
  );
  for (const unit of selected) {
    const helper = rule.helper ? helperOf(rule, unit, view) : undefined;
    if (rule.helper && !helper) continue;
    const owner = needsClass && unit.owner ? view.blocks.find((block) => block.kind === "class" && block.name === unit.owner!.split(/::|\./).pop() && block.startLine <= unit.startLine && block.endLine >= unit.endLine) : undefined;
    const reads = helper ?? unit;
    const scopes = { unit: { text: reads.text, startLine: reads.startLine }, file: fileScope, class: owner ? { text: owner.text, startLine: owner.startLine } : fileScope };
    const sends = rule.send ? sendLines(rule.send, { text: unit.text, startLine: unit.startLine }) : [];
    const all = rule.multi === true;
    const verbs: Hit[] = "const" in rule.verb ? [{ value: rule.verb.const, index: -1, line: unit.startLine }] : captureAll(rule.verb, scopes, all);
    const paths = captureAll(rule.path, scopes, all, rule.stripPrefix);
    const operationIds = rule.operationId ? captureAll(rule.operationId, scopes, all) : [];
    const impls = rule.impl ? captureAll(rule.impl, scopes, all) : [];
    const count = all ? Math.max(paths.length, "const" in rule.verb ? paths.length : verbs.length) : Math.min(1, Math.max(paths.length, verbs.length));
    for (let k = 0; k < count; k += 1) {
      const named = impls[all ? k : 0]?.value;
      const impl = (named ? (unit.owner ? `${unit.owner}.${named}` : named) : unit.owner ? `${unit.owner}.${unit.name}` : unit.name) || file.rel;
      const verbHit = "const" in rule.verb ? verbs[0] : verbs[k];
      const pathHit = paths[k];
      const verb: HttpVerb | undefined = asVerb(verbHit?.value);
      // A URL fragment ("/x#initiate", Speakeasy's way to tell two operations on one path apart) is never sent.
      const cleaned = pathHit ? cleanPath(unifyHoles(pathHit.value.replace(/#[^/]*$/, ""))) : undefined;
      const lineOf = (hit: Hit | undefined): number => (hit && hit.index >= 0 ? hit.line : unit.startLine);
      const scopeOf = (capture: Capture | { const: HttpVerb }): Scope => ("const" in capture ? scopes.unit : scopes[capture.scope ?? "unit"]);
      if (verb && cleaned) {
        const written = pathHit && pathHit.index >= 0 && (rule.path.scope ?? "unit") === "unit" ? pathHit.line : lineOf(verbHit);
        const sent = sends[all ? k : 0];
        const line = sent ?? (helper ? unit.startLine : written);
        const site: SourceRef = { file: file.rel, line };
        const helperStep = helper ? [{ at: { file: file.rel, line: written }, symbol: helper.owner ? `${helper.owner}.${helper.name}` : helper.name, rule: rule.id }] : [];
        const shape = routeShape(verb, cleaned.path);
        const operationId = operationIds[all ? k : 0]?.value;
        const fact: RequestFact = {
          id: requestId({ site, verb, shape, impl }),
          verb,
          pathTemplate: cleaned.path,
          shape,
          segments: segmentsOf(cleaned.path),
          prefixUnknown: false,
          ...(operationId ? { operationId } : {}),
          query: cleaned.query,
          body: [],
          paramsOpen: true,
          impl,
          site,
          via: [{ at: site, symbol: impl, rule: rule.id }, ...helperStep],
          provenance: { verb: "dialect", path: "dialect", ...(operationId ? { operationId: "dialect" } : {}) },
          alternatives: 1,
          language: file.language,
          region: regionOf(cleaned.path, site),
        };
        if (sink.ids.has(fact.id)) continue;
        sink.ids.add(fact.id);
        sink.requests.push(fact);
        continue;
      }
      if (!verb && !cleaned) continue;
      const known = verb ? verbHit : pathHit;
      const line = lineOf(known);
      const site: SourceRef = { file: file.rel, line };
      const prefix = cleaned ? staticPrefix(cleaned.path) : undefined;
      const scope = verb ? scopeOf(rule.verb) : scopeOf(rule.path);
      sink.unread.push({
        site,
        callee: rule.id,
        impl,
        reason: verb ? "dynamic-path" : "verb-unknown",
        snippet: (known && known.index >= 0 ? snippetAt(scope, line) : unit.text.split("\n", 1)[0]!.trim()).slice(0, SNIPPET_MAX),
        language: file.language,
        region: prefix ? regionOf(prefix, site) : `file:${file.rel}`,
        ...(prefix ? { pathPrefix: prefix } : {}),
      });
    }
  }
}

/** Calls `onLine` for each line of a file, reading 1 MiB at a time. */
function forEachLine(path: string, onLine: (line: string) => void): void {
  const fd = openSync(path, "r");
  const buffer = Buffer.alloc(1 << 20);
  const decoder = new StringDecoder("utf8");
  let rest = "";
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      const text = rest + decoder.write(buffer.subarray(0, read));
      const parts = text.split("\n");
      rest = parts.pop()!;
      for (const part of parts) onLine(part);
    }
    rest += decoder.end();
    if (rest) onLine(rest);
  } finally {
    closeSync(fd);
  }
}

/** Views of one file: the whole file, or its chunks when it is above the in-memory limit. */
function forEachView(file: SourceFile, onView: (view: View) => void): void {
  if (file.bytes > IN_MEMORY_BYTES) {
    const stream = new BlockStream(file.language, (blocks, text, first) => onView({ blocks, text, first }));
    forEachLine(file.path, (line) => stream.push(line));
    stream.end();
    return;
  }
  let text: string;
  try {
    text = readFileSync(file.path, "utf8");
  } catch {
    return;
  }
  onView({ blocks: splitBlocks(text, file.language), text, first: 1 });
}

/** Request facts (provenance "dialect") and unread sites of one pack over a source's files. */
export function runPack(pack: DialectPack, files: readonly SourceFile[]): ProducerOutput {
  const sink: Sink = { requests: [], unread: [], ids: new Set() };
  for (const file of files) {
    const rules = pack.rules.filter((rule) => rule.languages.includes(file.language) && globRegex(rule.files).test(file.rel));
    if (!rules.length) continue;
    forEachView(file, (view) => {
      for (const rule of rules) applyRule(rule, view, file, sink);
    });
  }
  return { producer: "dialect", requests: sink.requests, unread: sink.unread };
}
