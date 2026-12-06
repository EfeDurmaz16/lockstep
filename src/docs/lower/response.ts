// A JSON response sample in a docs block. Docs write responses loosely: comments ("// ... other records ..."),
// ellipses for elided items, trailing commas. Those are removed before the JSON is read, and the sample is
// marked partial, so a judge does not call a field missing when the author left it out on purpose.
import { docValueOf, holeTable } from "../holes.js";
import type { NotLowered, ResponseSample } from "../types.js";

/** Response values stay literal: a response shows example data, not placeholders a reader fills. */
const NO_HOLES = holeTable("", []);

/** The status a title or tab label names: "200", "Response 201", "404 Not Found". */
function statusOf(title: string | undefined): number | undefined {
  const match = title ? /\b([1-5]\d{2})\b/.exec(title) : null;
  return match ? Number(match[1]) : undefined;
}

/**
 * The text with comments and ellipses outside strings removed, and whether any were there. Strings are copied
 * as written, so a URL's "//" or a "..." inside a value stays.
 */
export function stripLooseJson(code: string): { text: string; loose: boolean } {
  let out = "";
  let loose = false;
  let i = 0;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < code.length && code[j] !== '"') j += code[j] === "\\" ? 2 : 1;
      out += code.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i += 1;
      loose = true;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      i = end === -1 ? code.length : end + 2;
      loose = true;
      continue;
    }
    if (ch === "#" && /(^|\n)\s*$/.test(out)) {
      while (i < code.length && code[i] !== "\n") i += 1;
      loose = true;
      continue;
    }
    if (code.startsWith("...", i) || ch === "…") {
      i += ch === "…" ? 1 : 3;
      while (code[i] === ".") i += 1;
      loose = true;
      continue;
    }
    out += ch;
    i += 1;
  }
  // A comma left in front of a closing bracket, or two in a row, after an item was removed.
  let previous: string;
  do {
    previous = out;
    out = out.replace(/,(\s*[}\]])/g, "$1").replace(/([[{]\s*),/g, "$1").replace(/,(\s*),/g, ",$1");
  } while (out !== previous);
  return { text: out, loose };
}

/**
 * A JSON response sample. Values stay literal: a response shows example data, not placeholders a reader fills.
 * NotLowered parse-failed when the text is not JSON once comments and ellipses are removed.
 */
export function lowerResponse(code: string, title: string | undefined): ResponseSample | NotLowered {
  if (!code.trim()) return { kind: "none", reason: "fragment-too-small", detail: "empty response sample" };
  const { text, loose } = stripLooseJson(code);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { kind: "none", reason: "parse-failed", detail: `response sample is not JSON (${error instanceof Error ? error.message.split("\n")[0] : "parse error"})` };
  }
  const status = statusOf(title);
  return { kind: "response", ...(status !== undefined ? { status } : {}), value: docValueOf(value, NO_HOLES), partial: loose, span: { start: 0, end: code.length } };
}
