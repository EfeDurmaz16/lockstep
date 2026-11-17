/**
 * A small POSIX-ish shell reader: enough to pull curl and CLI invocations out
 * of docs blocks with the exact character span of every word, so a fix can be
 * written back into the example.
 */

export type Quote = "none" | "single" | "double" | "ansi" | "mixed";

export interface ShellWord {
  value: string;
  /** Offsets of the raw word in the source, quotes included. */
  start: number;
  end: number;
  quote: Quote;
}

export interface ShellCommand {
  words: ShellWord[];
  /** 0-based line of the first word inside the block. */
  line: number;
}

function ansiEscape(next: string): string {
  switch (next) {
    case "n":
      return "\n";
    case "t":
      return "\t";
    case "r":
      return "\r";
    case "\\":
      return "\\";
    case "'":
      return "'";
    case '"':
      return '"';
    default:
      return `\\${next}`;
  }
}

function lineOf(code: string, offset: number): number {
  let line = 0;
  for (let i = 0; i < offset; i += 1) if (code.charCodeAt(i) === 10) line += 1;
  return line;
}

/** Split a shell block into commands of words. `|`, `;`, `&&`, `||` and newlines end a command. */
export function parseShell(code: string): ShellCommand[] {
  const commands: ShellCommand[] = [];
  let words: ShellWord[] = [];
  let i = 0;
  const finish = () => {
    if (words.length) commands.push({ words, line: lineOf(code, words[0]!.start) });
    words = [];
  };
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "\\" && code[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (ch === "\\" && code[i + 1] === "\r" && code[i + 2] === "\n") {
      i += 3;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      finish();
      i += 1;
      continue;
    }
    if (ch === "|" || ch === "&") {
      finish();
      i += code[i + 1] === ch ? 2 : 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(code[i - 1]!))) {
      while (i < code.length && code[i] !== "\n") i += 1;
      continue;
    }
    if (!words.length && ch === "$" && code[i + 1] === " ") {
      i += 2;
      continue;
    }
    if (!words.length && ch === ">" && code[i + 1] === " ") {
      i += 2;
      continue;
    }
    const start = i;
    let value = "";
    const quotes = new Set<Quote>();
    while (i < code.length) {
      const c = code[i]!;
      if (c === "\\" && code[i + 1] === "\n") {
        i += 2;
        continue;
      }
      if (/\s/.test(c) || c === ";" || c === "|" || c === "&") break;
      if (c === "$" && code[i + 1] === "'") {
        quotes.add("ansi");
        i += 2;
        while (i < code.length && code[i] !== "'") {
          if (code[i] === "\\" && i + 1 < code.length) {
            value += ansiEscape(code[i + 1]!);
            i += 2;
            continue;
          }
          value += code[i];
          i += 1;
        }
        i += 1;
        continue;
      }
      if (c === "'") {
        quotes.add("single");
        i += 1;
        while (i < code.length && code[i] !== "'") {
          value += code[i];
          i += 1;
        }
        i += 1;
        continue;
      }
      if (c === '"') {
        quotes.add("double");
        i += 1;
        while (i < code.length && code[i] !== '"') {
          if (code[i] === "\\" && /["\\$`\n]/.test(code[i + 1] ?? "")) {
            if (code[i + 1] !== "\n") value += code[i + 1];
            i += 2;
            continue;
          }
          value += code[i];
          i += 1;
        }
        i += 1;
        continue;
      }
      if (c === "$" && code[i + 1] === "(") {
        let depth = 0;
        while (i < code.length) {
          value += code[i];
          if (code[i] === "(") depth += 1;
          if (code[i] === ")") {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          }
          i += 1;
        }
        continue;
      }
      if (c === "\\" && i + 1 < code.length) {
        value += code[i + 1];
        i += 2;
        continue;
      }
      value += c;
      i += 1;
    }
    const quote: Quote = quotes.size === 0 ? "none" : quotes.size === 1 ? [...quotes][0]! : "mixed";
    words.push({ value, start, end: i, quote });
  }
  finish();
  return commands;
}

export type HttpBody =
  | { kind: "json"; value: unknown; text: string }
  | { kind: "form"; fields: [string, string][] }
  | { kind: "unparsed"; text: string; reason: string };

export interface Span {
  start: number;
  end: number;
  quote?: Quote;
}

/** One HTTP request found in an example: from curl, a raw HTTP block, fetch, axios, requests or httpx. */
export interface HttpCall {
  via: "curl" | "http" | "fetch" | "axios" | "requests" | "httpx";
  method: string;
  methodExplicit: boolean;
  url: string;
  /** Lowercased host, or undefined when the URL starts with a placeholder or a bare path. */
  host?: string;
  hostKind: "absolute" | "placeholder" | "relative";
  path: string;
  query: [string, string][];
  headers: [string, string][];
  body?: HttpBody;
  /** 0-based line inside the block. */
  line: number;
  spans: { method?: Span; url?: Span; body?: Span; command?: Span };
  /** jq paths the example pipes the response through, such as `.data[0].id`. */
  responsePaths?: { path: string[]; start: number; end: number }[];
}

const CURL_VALUE_FLAGS = new Set([
  "-o", "--output", "-w", "--write-out", "-A", "--user-agent", "-e", "--referer", "-b", "--cookie", "-c", "--cookie-jar",
  "--connect-timeout", "-m", "--max-time", "--retry", "--retry-delay", "--retry-max-time", "-x", "--proxy", "--cacert",
  "--cert", "--key", "-E", "-r", "--range", "-K", "--config", "--limit-rate", "--resolve", "--interface", "-z",
  "--time-cond", "--oauth2-bearer", "--aws-sigv4", "-U", "--proxy-user",
]);

const PLACEHOLDER_HOST = /^(\$\{?[A-Za-z_][\w]*\}?|\{\{[^}]+\}\}|<[^>]+>|\{[^}]+\}|%[A-Z_]+%|YOUR_[A-Z_]+|\[[^\]]+\])/;

export function splitUrl(raw: string): Pick<HttpCall, "host" | "hostKind" | "path" | "query"> {
  let rest = raw.trim();
  let host: string | undefined;
  let hostKind: HttpCall["hostKind"] = "relative";
  const scheme = /^https?:\/\//i.exec(rest);
  if (scheme) {
    rest = rest.slice(scheme[0].length);
    const slash = rest.search(/[/?#]/);
    const authority = slash === -1 ? rest : rest.slice(0, slash);
    rest = slash === -1 ? "/" : rest.slice(slash);
    if (PLACEHOLDER_HOST.test(authority)) hostKind = "placeholder";
    else {
      host = authority.replace(/^[^@]*@/, "").toLowerCase();
      hostKind = "absolute";
    }
  } else {
    const placeholder = PLACEHOLDER_HOST.exec(rest);
    if (placeholder) {
      hostKind = "placeholder";
      rest = rest.slice(placeholder[0].length);
    } else if (/^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(rest)) {
      const slash = rest.indexOf("/");
      host = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
      rest = slash === -1 ? "/" : rest.slice(slash);
      hostKind = "absolute";
    }
  }
  const hash = rest.indexOf("#");
  if (hash !== -1) rest = rest.slice(0, hash);
  const q = rest.indexOf("?");
  const pathPart = q === -1 ? rest : rest.slice(0, q);
  const queryPart = q === -1 ? "" : rest.slice(q + 1);
  const query: [string, string][] = [];
  for (const pair of queryPart.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = eq === -1 ? pair : pair.slice(0, eq);
    const value = eq === -1 ? "" : pair.slice(eq + 1);
    try {
      query.push([decodeURIComponent(key), decodeURIComponent(value.replace(/\+/g, " "))]);
    } catch {
      query.push([key, value]);
    }
  }
  return { host, hostKind, path: pathPart || "/", query };
}

export function parseBodyText(text: string, contentType?: string): HttpBody {
  const trimmed = text.trim();
  if (trimmed.startsWith("@")) return { kind: "unparsed", text, reason: "body read from a file" };
  if (/json/i.test(contentType ?? "") || /^[[{]/.test(trimmed)) {
    try {
      return { kind: "json", value: JSON.parse(trimmed), text };
    } catch (error) {
      return { kind: "unparsed", text, reason: `body is not valid JSON (${error instanceof Error ? error.message.split("\n")[0] : "parse error"})` };
    }
  }
  const fields: [string, string][] = [];
  for (const pair of trimmed.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    fields.push(eq === -1 ? [pair, ""] : [pair.slice(0, eq), pair.slice(eq + 1)]);
  }
  return { kind: "form", fields };
}

function header(headers: [string, string][], name: string): string | undefined {
  return headers.find(([key]) => key.toLowerCase() === name)?.[1];
}

/** jq filters such as `.data[0].id` or `'.object'` after a pipe. */
function jqPaths(code: string, command: ShellCommand, all: ShellCommand[]): HttpCall["responsePaths"] {
  const index = all.indexOf(command);
  const next = all[index + 1];
  if (!next || next.words[0]?.value !== "jq") return undefined;
  const between = code.slice(command.words.at(-1)!.end, next.words[0]!.start);
  if (!between.includes("|")) return undefined;
  const out: NonNullable<HttpCall["responsePaths"]> = [];
  for (const word of next.words.slice(1)) {
    if (word.value.startsWith("-")) continue;
    const match = /^\.([A-Za-z_][\w]*(?:\[\d*\])?(?:\.[A-Za-z_][\w]*(?:\[\d*\])?)*)$/.exec(word.value.trim());
    if (!match) continue;
    out.push({ path: match[1]!.split(".").map((part) => part.replace(/\[\d*\]$/, "")), start: word.start, end: word.end });
  }
  return out.length ? out : undefined;
}

/** Every curl invocation in a shell block. */
export function parseCurlCalls(code: string): HttpCall[] {
  const commands = parseShell(code);
  const calls: HttpCall[] = [];
  for (const command of commands) {
    let at = 0;
    while (at < command.words.length && /^[A-Za-z_][\w]*=/.test(command.words[at]!.value)) at += 1;
    if (command.words[at]?.value === "sudo") at += 1;
    if (command.words[at]?.value !== "curl") continue;
    const words = command.words.slice(at + 1);
    let method: string | undefined;
    let methodSpan: Span | undefined;
    let url: ShellWord | undefined;
    const headers: [string, string][] = [];
    const data: ShellWord[] = [];
    let json = false;
    let get = false;
    let head = false;
    let upload = false;
    const form: [string, string][] = [];
    for (let k = 0; k < words.length; k += 1) {
      const word = words[k]!;
      const value = word.value;
      const take = (): ShellWord | undefined => {
        k += 1;
        return words[k];
      };
      if (value === "-X" || value === "--request") {
        const next = take();
        if (next) {
          method = next.value.toUpperCase();
          methodSpan = { start: next.start, end: next.end, quote: next.quote };
        }
        continue;
      }
      if (/^-X[A-Za-z]+$/.test(value)) {
        method = value.slice(2).toUpperCase();
        methodSpan = { start: word.start + 2, end: word.end };
        continue;
      }
      if (value.startsWith("--request=")) {
        method = value.slice(10).toUpperCase();
        methodSpan = { start: word.start + 10, end: word.end };
        continue;
      }
      if (value === "-H" || value === "--header") {
        const next = take();
        if (next) {
          const colon = next.value.indexOf(":");
          if (colon > 0) headers.push([next.value.slice(0, colon).trim(), next.value.slice(colon + 1).trim()]);
        }
        continue;
      }
      if (/^-H.+/.test(value)) {
        const raw = value.slice(2);
        const colon = raw.indexOf(":");
        if (colon > 0) headers.push([raw.slice(0, colon).trim(), raw.slice(colon + 1).trim()]);
        continue;
      }
      if (["-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode"].includes(value)) {
        const next = take();
        if (next) data.push(next);
        continue;
      }
      if (/^--data(-raw|-binary|-ascii|-urlencode)?=/.test(value)) {
        const eq = value.indexOf("=");
        data.push({ ...word, value: value.slice(eq + 1) });
        continue;
      }
      if (/^-d.+/.test(value)) {
        data.push({ ...word, value: value.slice(2), start: word.start + 2 });
        continue;
      }
      if (value === "--json") {
        const next = take();
        if (next) data.push(next);
        json = true;
        continue;
      }
      if (value === "-F" || value === "--form" || value === "--form-string") {
        const next = take();
        if (next) {
          const eq = next.value.indexOf("=");
          form.push(eq === -1 ? [next.value, ""] : [next.value.slice(0, eq), next.value.slice(eq + 1)]);
        }
        continue;
      }
      if (value === "-u" || value === "--user") {
        const next = take();
        if (next) headers.push(["Authorization", `Basic ${next.value}`]);
        continue;
      }
      if (value === "--url") {
        const next = take();
        if (next) url = next;
        continue;
      }
      if (value === "-G" || value === "--get") {
        get = true;
        continue;
      }
      if (value === "-I" || value === "--head") {
        head = true;
        continue;
      }
      if (value === "-T" || value === "--upload-file") {
        take();
        upload = true;
        continue;
      }
      if (CURL_VALUE_FLAGS.has(value)) {
        take();
        continue;
      }
      if (value.startsWith("-") && value.length > 1) {
        // Bundled short flags like -sSL carry no value we read; a trailing X takes one.
        if (/^-[a-zA-Z]*X$/.test(value)) {
          const next = take();
          if (next) {
            method = next.value.toUpperCase();
            methodSpan = { start: next.start, end: next.end, quote: next.quote };
          }
        }
        continue;
      }
      if (!url) url = word;
    }
    if (!url) continue;
    const parts = splitUrl(url.value);
    let body: HttpBody | undefined;
    let bodySpan: Span | undefined;
    if (data.length && !get) {
      const text = data.map((word) => word.value).join("&");
      body = data.length === 1 ? parseBodyText(text, json ? "application/json" : header(headers, "content-type")) : parseBodyText(text, header(headers, "content-type"));
      bodySpan = { start: data[0]!.start, end: data[0]!.end, quote: data[0]!.quote };
    } else if (data.length && get) {
      for (const word of data) for (const [key, value] of parseBodyText(word.value).kind === "form" ? (parseBodyText(word.value) as { fields: [string, string][] }).fields : []) parts.query.push([key, value]);
    } else if (form.length) {
      body = { kind: "form", fields: form };
    }
    const inferred = head ? "HEAD" : get ? "GET" : data.length || form.length || json ? "POST" : upload ? "PUT" : "GET";
    calls.push({
      via: "curl",
      method: method ?? inferred,
      methodExplicit: method !== undefined,
      url: url.value,
      ...parts,
      headers,
      body,
      line: command.line,
      spans: {
        method: methodSpan,
        url: { start: url.start, end: url.end, quote: url.quote },
        body: bodySpan,
        command: { start: command.words[at]!.start, end: command.words[at]!.end },
      },
      responsePaths: jqPaths(code, command, commands),
    });
  }
  return calls;
}

/** A raw HTTP block: request line, headers, blank line, body. */
export function parseHttpBlock(code: string): HttpCall[] {
  const lines = code.split("\n");
  let first = 0;
  while (first < lines.length && !lines[first]!.trim()) first += 1;
  const request = /^\s*([A-Z]+)\s+(\S+)(\s+HTTP\/[\d.]+)?\s*$/.exec(lines[first] ?? "");
  if (!request) return [];
  const headers: [string, string][] = [];
  let k = first + 1;
  for (; k < lines.length && lines[k]!.trim(); k += 1) {
    const colon = lines[k]!.indexOf(":");
    if (colon > 0) headers.push([lines[k]!.slice(0, colon).trim(), lines[k]!.slice(colon + 1).trim()]);
  }
  const bodyText = lines.slice(k + 1).join("\n");
  const offsetOfLine = (line: number) => lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0);
  const lineStart = offsetOfLine(first);
  const methodStart = lineStart + lines[first]!.indexOf(request[1]!);
  const urlStart = lineStart + lines[first]!.indexOf(request[2]!, request[1]!.length);
  let target = request[2]!;
  const hostHeader = header(headers, "host");
  if (target.startsWith("/") && hostHeader) target = `https://${hostHeader}${target}`;
  const parts = splitUrl(target);
  const bodyStart = offsetOfLine(k + 1);
  return [{
    via: "http",
    method: request[1]!,
    methodExplicit: true,
    url: target,
    ...parts,
    headers,
    body: bodyText.trim() ? parseBodyText(bodyText, header(headers, "content-type")) : undefined,
    line: first,
    spans: {
      method: { start: methodStart, end: methodStart + request[1]!.length },
      url: { start: urlStart, end: urlStart + request[2]!.length },
      body: bodyText.trim() ? { start: bodyStart, end: code.length } : undefined,
    },
  }];
}

export interface CliInvocation {
  /** Words after the binary name. */
  args: ShellWord[];
  line: number;
  binary: ShellWord;
}

export function parseCliInvocations(code: string, cliName: string): CliInvocation[] {
  const out: CliInvocation[] = [];
  for (const command of parseShell(code)) {
    let at = 0;
    while (at < command.words.length && /^[A-Za-z_][\w]*=/.test(command.words[at]!.value)) at += 1;
    if (command.words[at]?.value === "npx") {
      at += 1;
      while (command.words[at]?.value.startsWith("-")) at += 1;
    }
    const binary = command.words[at];
    if (!binary || binary.value !== cliName) continue;
    out.push({ args: command.words.slice(at + 1), line: command.line, binary });
  }
  return out;
}
