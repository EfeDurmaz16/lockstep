// G7-04 (design-pr7.md 9.3): example values that differ between surfaces, by example id over
// examples/**. Each surface's tagged text is read for the values it prints (strings and numbers; a
// key of an object, dict, map or JSON literal is not a value; booleans and nulls are not compared),
// and an operation counts when one of its examples prints a different set on two surfaces.
import type { MeasureLine, OrgMeasure } from "../../truth/tools/org.js";
import { count } from "../pr6/context.js";
import { failedKitLine, type Pr7Context } from "./context.js";
import { EXAMPLE_LANGS, exampleText, identityOf, readCatalog, readCliSurface, requireKitFile, routeOf, shellWords, type CatalogEntry, type CliCommandView, type ExampleLang } from "./kit.js";

const norm = (value: string | number): string => (typeof value === "number" ? String(value) : /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value) ? String(Number(value)) : value);

/** Leaf strings and numbers of a JSON value, keys left out. */
export function jsonValues(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    if (value) out.push(norm(value));
  } else if (typeof value === "number") out.push(norm(value));
  else if (Array.isArray(value)) for (const item of value) jsonValues(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) jsonValues(item, out);
  return out;
}

/** String and number literals of TypeScript, Python or Go call text; a literal followed by ":" is a key. */
export function codeValues(text: string, lang: "ts" | "python" | "python-async" | "go"): string[] {
  const out: string[] = [];
  let code = "";
  const hashComments = lang === "python" || lang === "python-async";
  for (let at = 0; at < text.length; ) {
    const rest = text.slice(at);
    if (!hashComments && rest.startsWith("//")) {
      at = text.indexOf("\n", at) < 0 ? text.length : text.indexOf("\n", at);
      continue;
    }
    if (!hashComments && rest.startsWith("/*")) {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 2;
      continue;
    }
    if (hashComments && text[at] === "#") {
      at = text.indexOf("\n", at) < 0 ? text.length : text.indexOf("\n", at);
      continue;
    }
    const triple = hashComments && (rest.startsWith('"""') || rest.startsWith("'''")) ? rest.slice(0, 3) : undefined;
    const quote = triple ?? (`"'\``.includes(text[at]!) && !(lang === "go" && text[at] === "'") ? text[at]! : undefined);
    if (!quote) {
      code += text[at];
      at += 1;
      continue;
    }
    let end = at + quote.length;
    let value = "";
    const raw = quote === "`";
    while (end < text.length && !text.startsWith(quote, end)) {
      if (!raw && text[end] === "\\" && end + 1 < text.length) {
        const next = text[end + 1]!;
        value += next === "n" ? "\n" : next === "t" ? "\t" : next;
        end += 2;
        continue;
      }
      value += text[end];
      end += 1;
    }
    at = end + quote.length;
    code += " ";
    // A template with a substitution is not one printed value.
    if (raw && lang === "ts" && value.includes("${")) continue;
    if (/^\s*:(?!:)/.test(text.slice(at))) continue;
    if (value) out.push(norm(value));
  }
  for (const match of code.matchAll(/(?<![\w.$])-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])/g)) out.push(norm(match[0]));
  return out;
}

/** Global CLI flags that take no value (design 5.6). */
const BOOLEAN_GLOBALS = new Set(["--help", "-h", "--version", "--json", "--jsonl", "--raw", "--all", "--yes", "-y", "--dry-run", "--no-input", "--debug", "--quiet", "-q", "--no-color"]);

/** Values a CLI line prints: positionals and flag values after the command path; a JSON value is read for its leaves. */
export function cliValues(argv: readonly string[], command: CliCommandView | undefined): string[] {
  const out: string[] = [];
  const words = [...argv];
  const path = command?.path ?? [];
  if (path.every((word, index) => words[index] === word)) words.splice(0, path.length);
  const booleanFlag = (flag: string): boolean => BOOLEAN_GLOBALS.has(flag) || flag.startsWith("--no-") || command?.flags?.some((entry) => entry.flag === flag && entry.type === "boolean") === true;
  const take = (text: string): void => {
    if (!text || text.startsWith("@") || text === "-" || text === "true" || text === "false") return;
    if (/^[[{]/.test(text)) {
      try {
        jsonValues(JSON.parse(text), out);
        return;
      } catch {
        // Not JSON: a plain value.
      }
    }
    out.push(norm(text));
  };
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") {
      for (const rest of words.slice(at + 1)) take(rest);
      break;
    }
    if (word.startsWith("-") && word.length > 1 && !/^-\d/.test(word)) {
      const eq = word.indexOf("=");
      if (eq > 0) take(word.slice(eq + 1));
      else if (!booleanFlag(word) && at + 1 < words.length) take(words[(at += 1)]!);
      continue;
    }
    take(word);
  }
  return out;
}

const SKIPPED_HEADERS = new Set(["authorization", "content-type", "accept", "user-agent"]);

/** Values a curl line prints: path holes of the operation's route, query values, non-auth header values, the body's leaves. */
export function curlValues(words: readonly string[], key: string): string[] {
  const out: string[] = [];
  const template = key.slice(key.indexOf(" ") + 1).split("/").filter(Boolean);
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "-X" || word === "--request" || word === "-u" || word === "--user") {
      at += 1;
      continue;
    }
    if (word === "-H" || word === "--header") {
      const header = words[(at += 1)] ?? "";
      const colon = header.indexOf(":");
      if (colon > 0 && !SKIPPED_HEADERS.has(header.slice(0, colon).trim().toLowerCase())) out.push(norm(header.slice(colon + 1).trim()));
      continue;
    }
    if (["-d", "--data", "--data-raw", "--data-binary", "--json"].includes(word)) {
      const body = words[(at += 1)] ?? "";
      try {
        jsonValues(JSON.parse(body), out);
      } catch {
        for (const pair of body.split("&")) if (pair.includes("=")) out.push(norm(decodeURIComponent(pair.slice(pair.indexOf("=") + 1))));
      }
      continue;
    }
    if (word.startsWith("-")) continue;
    const [pathText = "", queryText = ""] = word.split("?", 2);
    const segments = pathText.split("/").filter(Boolean);
    const tail = segments.slice(-template.length);
    if (tail.length === template.length) template.forEach((segment, index) => segment.startsWith("{") && out.push(norm(decodeURIComponent(tail[index]!))));
    for (const value of new URLSearchParams(queryText).values()) if (value) out.push(norm(value));
  }
  return out;
}

/** The value set an example prints in one language, or undefined when it has no text there. */
export function valuesOf(dir: string, entry: CatalogEntry, lang: ExampleLang, bin: string | undefined, commands: ReadonlyMap<string, CliCommandView>): Set<string> | undefined {
  const text = exampleText(dir, entry, lang);
  if (text === undefined) return undefined;
  if (lang === "mcp") return new Set(jsonValues((JSON.parse(text) as { arguments?: unknown }).arguments ?? {}));
  if (lang === "cli" || lang === "curl") {
    const line = text.split(/(?<!\\)\n/).map((item) => item.trim()).find((item) => item && !item.startsWith("#"));
    const words = line ? shellWords(line.replace(/^\$\s+/, "")) : undefined;
    if (!words?.length) return undefined;
    if (lang === "curl") return new Set(curlValues(words, entry.operation));
    return new Set(cliValues(words[0] === bin ? words.slice(1) : words, commands.get(routeOf(entry.operation))));
  }
  return new Set(codeValues(text, lang));
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((value) => b.has(value));

/** The example ids of a kit whose surfaces print different values, with the first differing pair. */
export function differingExamples(dir: string): { examples: number; operations: Set<string>; differing: Array<{ id: string; operation: string; detail: string }> } {
  const catalog = readCatalog(dir) ?? [];
  const bin = identityOf(dir).bins?.cli;
  const commands = new Map((readCliSurface(dir) ?? []).map((command) => [routeOf(command.key), command]));
  const differing: Array<{ id: string; operation: string; detail: string }> = [];
  const operations = new Set<string>();
  for (const entry of catalog) {
    const sets = EXAMPLE_LANGS.map((lang) => [lang, valuesOf(dir, entry, lang, bin, commands)] as const).filter((pair): pair is readonly [ExampleLang, Set<string>] => pair[1] !== undefined);
    const [first, ...rest] = sets;
    const other = first ? rest.find(([, set]) => !sameSet(set, first[1])) : undefined;
    if (!first || !other) continue;
    operations.add(routeOf(entry.operation));
    const onlyA = [...first[1]].filter((value) => !other[1].has(value)).slice(0, 3);
    const onlyB = [...other[1]].filter((value) => !first[1].has(value)).slice(0, 3);
    differing.push({ id: entry.id, operation: entry.operation, detail: `${first[0]} [${onlyA.join(", ")}] vs ${other[0]} [${onlyB.join(", ")}]` });
  }
  return { examples: catalog.length, operations, differing };
}

export async function exampleValues(ctx: Pr7Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  let total = 0;
  for (const specId of ctx.gateKits()) {
    const kit = await ctx.kit(specId);
    if (!kit.ok) {
      lines.push(failedKitLine(kit));
      total = Number.NaN;
      continue;
    }
    requireKitFile(kit, "examples/catalog.yaml", "the example catalog");
    const result = differingExamples(kit.dir);
    total += result.operations.size;
    lines.push({ key: specId, n: result.operations.size, detail: `${result.differing.length} of ${result.examples} examples differ${result.differing.length ? `; first ${result.differing[0]!.id}: ${result.differing[0]!.detail}` : ""}` });
  }
  return count(total, lines, ctx.subsetNotes());
}
