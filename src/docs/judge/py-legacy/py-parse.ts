/**
 * Python examples without a Python runtime: a tokenizer plus a reader for
 * imports, simple assignments, call chains, keyword arguments and literal
 * values, each with its source span.
 */

import { splitUrl, type HttpCall } from "../../lower/curl.js";

export type PyTokenType = "name" | "number" | "string" | "op" | "newline";

export interface PyToken {
  type: PyTokenType;
  value: string;
  /** For strings: the decoded text (f-string placeholders kept as `{expr}`). */
  text?: string;
  start: number;
  end: number;
}

export function tokenizePython(code: string): PyToken[] {
  const tokens: PyToken[] = [];
  let depth = 0;
  let i = 0;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "#") {
      while (i < code.length && code[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "\\" && code[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (ch === "\n") {
      if (depth === 0 && tokens.length && tokens.at(-1)!.type !== "newline") tokens.push({ type: "newline", value: "\n", start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const stringStart = /^([rRbBuUfF]{0,2})("""|'''|"|')/.exec(code.slice(i, i + 5));
    if (stringStart && (stringStart[1] === "" || /[A-Za-z]/.test(ch))) {
      const prefix = stringStart[1]!;
      const quote = stringStart[2]!;
      const start = i;
      i += prefix.length + quote.length;
      let text = "";
      const raw = /r/i.test(prefix);
      while (i < code.length && !code.startsWith(quote, i)) {
        if (code[i] === "\\" && !raw && i + 1 < code.length) {
          const next = code[i + 1]!;
          text += next === "n" ? "\n" : next === "t" ? "\t" : next;
          i += 2;
          continue;
        }
        if (quote.length === 1 && code[i] === "\n") break;
        text += code[i];
        i += 1;
      }
      i += quote.length;
      tokens.push({ type: "string", value: code.slice(start, i), text, start, end: i });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < code.length && /[\w]/.test(code[i]!)) i += 1;
      tokens.push({ type: "name", value: code.slice(start, i), start, end: i });
      continue;
    }
    if (/\d/.test(ch) || (ch === "." && /\d/.test(code[i + 1] ?? ""))) {
      const start = i;
      while (i < code.length && /[\w.]/.test(code[i]!)) i += 1;
      tokens.push({ type: "number", value: code.slice(start, i), start, end: i });
      continue;
    }
    const three = code.slice(i, i + 3);
    const two = code.slice(i, i + 2);
    const op = ["**=", "//=", "...", "->"].includes(three) ? three : ["**", "//", "==", "!=", "<=", ">=", "->", ":=", "+=", "-=", "*=", "/="].includes(two) ? two : ch;
    if ("([{".includes(op)) depth += 1;
    if (")]}".includes(op)) depth = Math.max(0, depth - 1);
    tokens.push({ type: "op", value: op, start: i, end: i + op.length });
    i += op.length;
  }
  return tokens;
}

/** Marks a value the reader could not evaluate. Checks skip it. */
export const PY_UNKNOWN = "<expr>";

export interface DictSpans {
  start: number;
  end: number;
  keys: Map<string, { start: number; end: number }>;
  open: boolean;
}

/** Source spans for dict literals, keyed by the parsed object. */
export const dictSpans = new WeakMap<object, DictSpans>();

export interface PyArg {
  name?: string;
  nameStart?: number;
  nameEnd?: number;
  value: unknown;
  start: number;
  end: number;
  star?: "*" | "**";
  /** Set when the value is a bare name, for const lookups. */
  ref?: string;
}

export interface PyCall {
  chain: string[];
  /** Span of each chain segment. */
  chainSpans: { start: number; end: number }[];
  args: PyArg[];
  start: number;
  end: number;
  openParen: number;
  closeParen: number;
}

export interface PyAssignment {
  targets: string[];
  annotation?: string;
  valueStart: number;
  valueEnd: number;
  call?: PyCall;
  value: unknown;
}

export interface PyImport {
  module: string;
  name?: string;
  local: string;
  /** Span of the imported name, for from-imports. */
  start?: number;
  end?: number;
}

export interface PyScript {
  imports: PyImport[];
  assignments: PyAssignment[];
  calls: PyCall[];
  /** `x["key"]`, `x.key` and `x.get("key")` reads, by base name. */
  reads: { base: string; key: string; start: number; end: number }[];
}

function matching(tokens: PyToken[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i += 1) {
    const value = tokens[i]!.value;
    if (tokens[i]!.type === "op" && "([{".includes(value)) depth += 1;
    if (tokens[i]!.type === "op" && ")]}".includes(value)) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

/** Read one expression starting at token `i`. Stops at a top-level `,`, `)`, `]`, `}`, `:` or newline. */
export function readValue(tokens: PyToken[], i: number, consts: Map<string, unknown>): { value: unknown; next: number; ref?: string } {
  const token = tokens[i];
  if (!token) return { value: PY_UNKNOWN, next: i };
  let value: unknown = PY_UNKNOWN;
  let next = i + 1;
  let ref: string | undefined;
  if (token.type === "string") {
    let text = token.text ?? "";
    while (tokens[next]?.type === "string") {
      text += tokens[next]!.text ?? "";
      next += 1;
    }
    value = text;
  } else if (token.type === "number") {
    value = Number(token.value.replace(/_/g, ""));
  } else if (token.type === "op" && token.value === "-" && tokens[i + 1]?.type === "number") {
    value = -Number(tokens[i + 1]!.value);
    next = i + 2;
  } else if (token.type === "name" && ["True", "False", "None"].includes(token.value)) {
    value = token.value === "True" ? true : token.value === "False" ? false : null;
  } else if (token.type === "op" && token.value === "{") {
    const close = matching(tokens, i);
    const out: Record<string, unknown> = {};
    const spans: DictSpans = { start: token.start, end: tokens[close]!.end, keys: new Map(), open: false };
    let k = i + 1;
    while (k < close) {
      if (tokens[k]!.value === "**") {
        spans.open = true;
        k = skipToComma(tokens, k, close);
        continue;
      }
      const keyToken = tokens[k]!;
      const key = readValue(tokens, k, consts);
      if (tokens[key.next]?.value !== ":") {
        k = skipToComma(tokens, k, close);
        continue;
      }
      const item = readValue(tokens, key.next + 1, consts);
      if (typeof key.value === "string" && keyToken.type === "string") {
        out[key.value] = item.value;
        spans.keys.set(key.value, { start: keyToken.start, end: keyToken.end });
      } else spans.open = true;
      k = item.next;
      if (tokens[k]?.value === ",") k += 1;
    }
    value = out;
    dictSpans.set(out, spans);
    next = close + 1;
  } else if (token.type === "op" && (token.value === "[" || token.value === "(")) {
    const close = matching(tokens, i);
    const out: unknown[] = [];
    let k = i + 1;
    while (k < close) {
      const item = readValue(tokens, k, consts);
      out.push(item.value);
      k = item.next === k ? skipToComma(tokens, k, close) : item.next;
      if (tokens[k]?.value === "for") {
        k = close;
        break;
      }
      if (tokens[k]?.value === ",") k += 1;
      else if (k < close) k = skipToComma(tokens, k, close);
    }
    value = out;
    next = close + 1;
  } else if (token.type === "name") {
    let k = i;
    const parts = [token.value];
    while (tokens[k + 1]?.value === "." && tokens[k + 2]?.type === "name") {
      parts.push(tokens[k + 2]!.value);
      k += 2;
    }
    next = k + 1;
    if (tokens[next]?.value === "(") {
      next = matching(tokens, next) + 1;
      if (parts.join(".") === "dict") value = PY_UNKNOWN;
    } else if (parts.length === 1) {
      ref = token.value;
      if (consts.has(token.value)) value = consts.get(token.value);
    }
  }
  // Anything after the primary (operators, subscripts, attribute reads) makes the value unknown.
  let depth = 0;
  let k = next;
  while (k < tokens.length) {
    const t = tokens[k]!;
    if (t.type === "newline" && depth === 0) break;
    if (t.type === "op" && "([{".includes(t.value)) depth += 1;
    if (t.type === "op" && ")]}".includes(t.value)) {
      if (depth === 0) break;
      depth -= 1;
    }
    if (depth === 0 && t.type === "op" && (t.value === "," || t.value === ":" || t.value === "=")) break;
    if (depth === 0 && t.type === "name" && (t.value === "for" || t.value === "if" || t.value === "else")) break;
    k += 1;
  }
  if (k !== next) return { value: PY_UNKNOWN, next: k };
  return { value, next, ref };
}

function skipToComma(tokens: PyToken[], k: number, close: number): number {
  let depth = 0;
  while (k < close) {
    const t = tokens[k]!;
    if (t.type === "op" && "([{".includes(t.value)) depth += 1;
    if (t.type === "op" && ")]}".includes(t.value)) depth -= 1;
    if (depth === 0 && t.value === ",") return k + 1;
    k += 1;
  }
  return close;
}

function readArgs(tokens: PyToken[], open: number, close: number, consts: Map<string, unknown>): PyArg[] {
  const args: PyArg[] = [];
  let k = open + 1;
  while (k < close) {
    const token = tokens[k]!;
    if (token.type === "newline") {
      k += 1;
      continue;
    }
    if (token.type === "op" && (token.value === "*" || token.value === "**")) {
      const item = readValue(tokens, k + 1, consts);
      args.push({ value: item.value, start: token.start, end: tokens[Math.max(item.next - 1, k)]!.end, star: token.value as "*" | "**", ref: item.ref });
      k = item.next;
    } else if (token.type === "name" && tokens[k + 1]?.value === "=" ) {
      const item = readValue(tokens, k + 2, consts);
      args.push({ name: token.value, nameStart: token.start, nameEnd: token.end, value: item.value, start: token.start, end: tokens[Math.max(item.next - 1, k)]!.end, ref: item.ref });
      k = item.next;
    } else {
      const item = readValue(tokens, k, consts);
      if (item.next === k) {
        k = skipToComma(tokens, k, close);
        continue;
      }
      args.push({ value: item.value, start: token.start, end: tokens[item.next - 1]!.end, ref: item.ref });
      k = item.next;
    }
    if (tokens[k]?.value === ",") k += 1;
    else if (k < close) k = skipToComma(tokens, k, close);
  }
  return args;
}

/** Read a whole Python example. */
export function readPythonScript(code: string): PyScript {
  const tokens = tokenizePython(code);
  const consts = new Map<string, unknown>();
  const script: PyScript = { imports: [], assignments: [], calls: [], reads: [] };
  let statementStart = true;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.type === "newline") {
      statementStart = true;
      continue;
    }
    if (statementStart && token.type === "name" && token.value === "import") {
      let k = i + 1;
      while (k < tokens.length && tokens[k]!.type !== "newline") {
        const parts: string[] = [];
        while (tokens[k]?.type === "name") {
          parts.push(tokens[k]!.value);
          if (tokens[k + 1]?.value !== ".") break;
          k += 2;
        }
        k += 1;
        let local = parts[0] ?? "";
        if (tokens[k]?.value === "as") {
          local = tokens[k + 1]?.value ?? local;
          script.imports.push({ module: parts.join("."), local });
          k += 2;
        } else script.imports.push({ module: parts.join("."), local });
        if (tokens[k]?.value === ",") k += 1;
        else break;
      }
      i = k - 1;
      statementStart = false;
      continue;
    }
    if (statementStart && token.type === "name" && token.value === "from") {
      let k = i + 1;
      let module = "";
      while (tokens[k] && tokens[k]!.value !== "import") {
        module += tokens[k]!.value;
        k += 1;
      }
      k += 1;
      while (k < tokens.length && tokens[k]!.type !== "newline") {
        const t = tokens[k]!;
        if (t.type === "name") {
          let local = t.value;
          if (tokens[k + 1]?.value === "as" && tokens[k + 2]) {
            local = tokens[k + 2]!.value;
            k += 2;
          }
          script.imports.push({ module, name: t.value, local, start: t.start, end: t.end });
        }
        k += 1;
      }
      i = k - 1;
      statementStart = false;
      continue;
    }
    if (statementStart && token.type === "name") {
      // NAME [: annotation] = value   or   NAME, NAME = value
      let k = i;
      const targets: string[] = [];
      while (tokens[k]?.type === "name" && (tokens[k + 1]?.value === "," || tokens[k + 1]?.value === "=" || tokens[k + 1]?.value === ":")) {
        targets.push(tokens[k]!.value);
        if (tokens[k + 1]!.value === ",") k += 2;
        else break;
      }
      if (targets.length && (tokens[k + 1]?.value === "=" || tokens[k + 1]?.value === ":")) {
        let annotation: string | undefined;
        let eq = k + 1;
        if (tokens[eq]!.value === ":") {
          let a = eq + 1;
          const parts: string[] = [];
          let depth = 0;
          while (a < tokens.length && tokens[a]!.type !== "newline" && !(depth === 0 && tokens[a]!.value === "=")) {
            if ("([{".includes(tokens[a]!.value)) depth += 1;
            if (")]}".includes(tokens[a]!.value)) depth -= 1;
            parts.push(tokens[a]!.value);
            a += 1;
          }
          annotation = parts.join("");
          eq = a;
        }
        if (tokens[eq]?.value === "=") {
          const valueToken = eq + 1;
          const item = readValue(tokens, valueToken, consts);
          const assignment: PyAssignment = { targets, annotation, valueStart: tokens[valueToken]?.start ?? 0, valueEnd: tokens[Math.max(item.next - 1, valueToken)]?.end ?? 0, value: item.value };
          script.assignments.push(assignment);
          if (targets.length === 1 && item.value !== PY_UNKNOWN) consts.set(targets[0]!, item.value);
          if (item.value === PY_UNKNOWN && item.ref && consts.has(item.ref)) consts.set(targets[0]!, consts.get(item.ref));
          i = eq;
          statementStart = false;
          continue;
        }
      }
    }
    statementStart = false;
    if (token.type === "name" && tokens[i - 1]?.value !== ".") {
      let k = i;
      const chain = [token.value];
      const chainSpans = [{ start: token.start, end: token.end }];
      while (tokens[k + 1]?.value === "." && tokens[k + 2]?.type === "name") {
        chain.push(tokens[k + 2]!.value);
        chainSpans.push({ start: tokens[k + 2]!.start, end: tokens[k + 2]!.end });
        k += 2;
      }
      const after = tokens[k + 1];
      if (after?.value === "(" && !["print", "def", "class", "len", "str", "int", "dict", "list", "isinstance"].includes(chain[0]!) || (after?.value === "(" && chain.length > 1)) {
        const close = matching(tokens, k + 1);
        const call: PyCall = { chain, chainSpans, args: readArgs(tokens, k + 1, close, consts), start: token.start, end: tokens[close]!.end, openParen: tokens[k + 1]!.start, closeParen: tokens[close]!.start };
        script.calls.push(call);
        const assignment = script.assignments.at(-1);
        if (assignment && assignment.valueStart === token.start && !assignment.call) assignment.call = call;
        // await / nested calls inside args are visited by continuing the scan.
      }
      if (chain.length === 2 && after?.value !== "(") {
        script.reads.push({ base: chain[0]!, key: chain[1]!, start: chainSpans[1]!.start, end: chainSpans[1]!.end });
      }
      if (chain.length === 1 && after?.value === "[" && tokens[k + 2]?.type === "string" && tokens[k + 3]?.value === "]") {
        script.reads.push({ base: chain[0]!, key: tokens[k + 2]!.text ?? "", start: tokens[k + 2]!.start, end: tokens[k + 2]!.end });
      }
      if (chain.length === 2 && chain[1] === "get" && after?.value === "(" && tokens[k + 2]?.type === "string") {
        script.reads.push({ base: chain[0]!, key: tokens[k + 2]!.text ?? "", start: tokens[k + 2]!.start, end: tokens[k + 2]!.end });
      }
      i = k;
    }
  }
  // `await client.x()` assignments: the call starts after `await`.
  for (const assignment of script.assignments) {
    if (assignment.call) continue;
    const call = script.calls.find((candidate) => candidate.start >= assignment.valueStart && candidate.end <= assignment.valueEnd && code.slice(assignment.valueStart, candidate.start).trim() === "await");
    if (call) assignment.call = call;
  }
  return script;
}

const HTTP_VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "request"]);

function lineAtOffset(code: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset && i < code.length; i += 1) if (code.charCodeAt(i) === 10) line += 1;
  return line;
}

/** `requests.post(url, json=...)`, `httpx.get(url, params=...)`, and calls on a Session or Client made from them. */
export function pythonHttpCalls(script: PyScript, code: string): HttpCall[] {
  const modules = new Set(script.imports.filter((item) => !item.name && (item.module === "requests" || item.module === "httpx")).map((item) => item.local));
  const clients = new Set<string>();
  for (const assignment of script.assignments) {
    const chain = assignment.call?.chain ?? [];
    if (chain.length === 2 && modules.has(chain[0]!) && /^(Session|Client|AsyncClient|session)$/.test(chain[1]!)) for (const name of assignment.targets) clients.add(name);
  }
  // `with httpx.Client() as client:` is common; accept a bare `client`/`session` too when the module is imported.
  if (modules.size) for (const name of ["client", "session", "http"]) if (!script.assignments.some((assignment) => assignment.targets.includes(name))) clients.add(name);
  const calls: HttpCall[] = [];
  for (const call of script.calls) {
    if (call.chain.length !== 2) continue;
    const [base, verb] = call.chain as [string, string];
    if (!(modules.has(base) || clients.has(base)) || !HTTP_VERBS.has(verb)) continue;
    let args = call.args;
    let method = verb.toUpperCase();
    if (verb === "request") {
      const first = args[0];
      if (!first || typeof first.value !== "string") continue;
      method = first.value.toUpperCase();
      args = args.slice(1);
    }
    const urlArg = args.find((arg) => !arg.name) ?? args.find((arg) => arg.name === "url");
    if (!urlArg || typeof urlArg.value !== "string") continue;
    const parts = splitUrl(urlArg.value);
    const named = (name: string) => args.find((arg) => arg.name === name);
    const params = named("params")?.value;
    if (params && typeof params === "object" && !Array.isArray(params)) {
      for (const [key, value] of Object.entries(params as Record<string, unknown>)) parts.query.push([key, typeof value === "string" ? value : JSON.stringify(value)]);
    }
    const headersValue = named("headers")?.value;
    const headers: [string, string][] = headersValue && typeof headersValue === "object" ? Object.entries(headersValue as Record<string, unknown>).map(([key, value]) => [key, String(value)]) : [];
    let body: HttpCall["body"];
    let bodySpan: HttpCall["spans"]["body"];
    const json = named("json");
    const data = named("data");
    if (json) {
      body = json.value === PY_UNKNOWN ? { kind: "unparsed", text: code.slice(json.start, json.end), reason: "body is built at runtime" } : { kind: "json", value: json.value, text: code.slice(json.start, json.end) };
      const spans = json.value && typeof json.value === "object" ? dictSpans.get(json.value as object) : undefined;
      bodySpan = spans ? { start: spans.start, end: spans.end, quote: "none" } : { start: json.start, end: json.end, quote: "none" };
    } else if (data) {
      if (typeof data.value === "string") body = { kind: "unparsed", text: data.value, reason: "string body" };
      else if (data.value && typeof data.value === "object" && !Array.isArray(data.value)) body = { kind: "form", fields: Object.entries(data.value as Record<string, unknown>).map(([key, value]) => [key, String(value)]) };
    }
    calls.push({
      via: base === "httpx" || modules.has(base) && script.imports.some((item) => item.local === base && item.module === "httpx") ? "httpx" : "requests",
      method,
      methodExplicit: true,
      url: urlArg.value,
      ...parts,
      headers,
      body,
      line: lineAtOffset(code, call.start),
      spans: { url: { start: urlArg.start, end: urlArg.end, quote: "none" }, body: bodySpan, method: { start: call.chainSpans[1]!.start, end: call.chainSpans[1]!.end } },
    });
  }
  return calls;
}
