// Response fields a code example reads from the answer of the call it makes: `order.created_at`,
// `order["created_at"]`, `page.get("data")` on the value a call or its `.json()` returned, and the `json:"x"`
// tags of a Go struct the example decodes the body into. Lexical and small on purpose: the spec judge compares
// the names with the success response schema, so a renamed response field in a code example is found the way a
// renamed field in a JSON response sample is (G9-09 renamed-response-field in TypeScript, Python and Go).
import type { LanguageId } from "../../lang.js";
import type { DocValue, Span } from "../types.js";

/** Names that are methods or properties of the container, not fields of the response. */
const NOT_FIELDS = new Set(["json", "text", "then", "catch", "map", "forEach", "filter", "find", "length", "keys", "values", "items", "get", "raise_for_status", "toString"]);

function lineAt(code: string, offset: number): { text: string; end: number } {
  const start = code.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
  const newline = code.indexOf("\n", start);
  const end = newline === -1 ? code.length : newline;
  return { text: code.slice(start, end), end };
}

/** The variable a line assigns: `const order = await x(...)`, `order = x(...)`, `order := x(...)`. */
function assigned(line: string): string | undefined {
  return /^\s*(?:const|let|var)?\s*([A-Za-z_]\w*)\s*(?::\s*[^=]+?)?\s*:?=(?!=)/.exec(line)?.[1];
}

function escape(name: string): string {
  return name.replace(/[$]/g, "\\$&");
}

/** Field paths read from `name` after offset `from`. A last segment followed by `(` is a method call and is left out. */
function readsOf(code: string, name: string, from: number): string[][] {
  const out: string[][] = [];
  const pattern = new RegExp(`(?<![\\w.$])${escape(name)}((?:\\??\\.[A-Za-z_]\\w*|\\[\\s*["'][^"'\\]]+["']\\s*\\])+)(\\s*\\()?`, "g");
  pattern.lastIndex = from;
  for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
    const segments = [...match[1]!.matchAll(/\??\.([A-Za-z_]\w*)|\[\s*["']([^"'\]]+)["']\s*\]/g)].map((item) => item[1] ?? item[2]!);
    if (match[2]) {
      const method = segments.pop();
      // `page.get("data")` (Python dict get) reads a field.
      if (method === "get") {
        const key = /^\s*\(\s*["']([^"']+)["']/.exec(code.slice(match.index + match[0].length - 1))?.[1];
        if (key) segments.push(key);
      }
    }
    if (segments.length && !NOT_FIELDS.has(segments[0]!)) out.push(segments);
  }
  return out;
}

/** `json:"name,omitempty"` tags of the Go struct a block decodes a response body into. */
function goTags(code: string): string[][] {
  const target = /(?:Decode|Unmarshal)\([^)]*&([A-Za-z_]\w*)\s*\)/.exec(code)?.[1];
  if (!target) return [];
  const decl = new RegExp(`(?:var\\s+${target}\\s+struct|type\\s+\\w+\\s+struct)\\s*\\{`).exec(code);
  const body = decl ? code.slice(decl.index, code.indexOf("\n}", decl.index) === -1 ? code.length : code.indexOf("\n}", decl.index)) : "";
  return [...body.matchAll(/`json:"([^",]+)[^"]*"`/g)].map((item) => item[1]!).filter((name) => name !== "-").map((name) => [name]);
}

/**
 * The response field paths a block reads from the call at `span`. For a wire call made with fetch, requests or
 * httpx, the body is the value of `.json()` on the response (on the same line or a later one); for an SDK call it
 * is the value the call returned. Returns [] when the block reads nothing it can name.
 */
export function responseReadsOf(code: string, language: LanguageId, span: Span, via: "sdk" | "wire"): string[][] {
  if (language === "go") return via === "wire" ? goTags(code) : [];
  const line = lineAt(code, span.start);
  const target = assigned(line.text);
  if (!target) return [];
  let body: string | undefined = target;
  if (via === "wire" && !/\.json\(\)\s*[;)]?\s*$/.test(line.text)) {
    const later = new RegExp(`^\\s*(?:const|let|var)?\\s*([A-Za-z_]\\w*)\\s*(?::[^=]+)?=\\s*(?:await\\s+)?${escape(target)}\\.json\\(\\)`, "m").exec(code.slice(line.end));
    body = later?.[1];
    if (!body) return [];
    return dedupe(readsOf(code, body, line.end + later!.index + later![0].length));
  }
  return dedupe(readsOf(code, body, line.end));
}

function dedupe(paths: string[][]): string[][] {
  const seen = new Set<string>();
  return paths.filter((path) => {
    const key = JSON.stringify(path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The read paths as one object value (leaves are null) for the response walker. */
export function readsValue(paths: readonly string[][]): DocValue {
  const root: DocValue = { t: "obj", fields: [] };
  for (const path of paths) {
    let at: DocValue = root;
    for (const [i, name] of path.entries()) {
      if (at.t !== "obj") break;
      let child: DocValue | undefined = at.fields.find(([key]) => key === name)?.[1];
      if (!child) {
        child = i === path.length - 1 ? { t: "lit", v: null } : { t: "obj", fields: [] };
        at.fields.push([name, child]);
      }
      at = child;
    }
  }
  return root;
}
