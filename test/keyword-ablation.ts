import { parse as parseYaml } from "yaml";
import type { Omission } from "../src/ir.js";
import { scanUnmodeled } from "../src/graph/legacy-loss.js";
import { parseOpenApi } from "./helpers/compat.js";

/**
 * The keyword-ablation oracle. It does not read the parser's code or the
 * omission scan's table to decide what is read. For every key in a document
 * it deletes the key and re-parses, then puts a different value there (a
 * flipped boolean, another string, another number, an emptied or replaced
 * list) and re-parses again. If no edit changes the IR, `degraded` included,
 * the parser did not read the key and the scan did not name it, which is the
 * only way a construct is lost in silence.
 *
 * Two things still count as named without changing the IR: a row whose
 * pointer is the key or an ancestor of it (an omitted operation covers
 * everything beneath it), and a container whose own children are read.
 */

type Json = Record<string, unknown>;

export interface Site {
  holder: Json;
  key: string;
  pointer: string;
}

export interface Silent {
  pointer: string;
  key: string;
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escape(part: string): string {
  return part.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** A value of the same kind that a reader cannot mistake for the original. */
const ALTERNATIVES: Record<string, string> = {
  string: "integer", integer: "string", number: "string", boolean: "string", object: "array", array: "object",
  header: "query", query: "header", path: "query", cookie: "header", body: "query", formData: "query",
  form: "deepObject", simple: "label", http: "apiKey", apiKey: "http", oauth2: "http", https: "http",
};

function edits(value: unknown): unknown[] {
  if (typeof value === "boolean") return [!value];
  if (typeof value === "number") return [value + 7];
  if (typeof value === "string") return [`${value}_ablated`, ...(ALTERNATIVES[value] ? [ALTERNATIVES[value]] : [])];
  if (Array.isArray(value)) return [[], ["ablated/ablated"]];
  if (isRecord(value)) return [{}];
  return ["ablated"];
}

function sitesOf(doc: unknown): Site[] {
  const out: Site[] = [];
  const walk = (node: unknown, pointer: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${pointer}/${index}`));
      return;
    }
    if (!isRecord(node)) return;
    for (const key of Object.keys(node)) {
      // Extensions are the vendor's, and everything beneath one is too.
      if (key.startsWith("x-")) continue;
      const child = `${pointer}/${escape(key)}`;
      out.push({ holder: node, key, pointer: child });
      walk(node[key], child);
    }
  };
  walk(doc, "#");
  return out;
}

/** A path item or an operation: a degraded row there says something about one part of it, not everything beneath. */
const OPERATION_LEVEL = /^#\/(paths|webhooks)\/[^/]+(\/[^/]+)?$/;

function covers(row: Omission, pointer: string): boolean {
  if (!row.pointer) return false;
  if (row.pointer === pointer) return true;
  if (!pointer.startsWith(`${row.pointer}/`)) return false;
  return (row.severity ?? "operation") === "operation" || !OPERATION_LEVEL.test(row.pointer);
}

/** The parser under test. A source name that is not a file keeps the bundler out: the fixtures are single documents. */
const parseIr = (name: string, doc: unknown): string => JSON.stringify(parseOpenApi(`${name}.ablation`, JSON.stringify(doc)));

export function silentKeys(
  name: string,
  text: string,
  exempt: (site: Site, doc: unknown) => boolean,
  reader: (name: string, doc: unknown) => string = parseIr,
): Silent[] {
  const doc: unknown = name.endsWith(".json") ? JSON.parse(text) : parseYaml(text);
  const parse = (): string => reader(name, doc);
  const baseline = parse();
  const ir = JSON.parse(baseline) as { degraded?: Omission[]; omitted?: Omission[] };
  const rows = [...(ir.degraded ?? []), ...(ir.omitted ?? []), ...scanUnmodeled(doc, { aggregate: false })];

  const read = new Set<string>();
  const unread: Site[] = [];
  for (const site of sitesOf(doc)) {
    const original = site.holder[site.key];
    const order = Object.keys(site.holder);
    let changed = false;
    try {
      delete site.holder[site.key];
      changed = parse() !== baseline;
      for (const value of edits(original)) {
        if (changed) break;
        site.holder[site.key] = value;
        changed = parse() !== baseline;
      }
    } catch {
      // A parse that fails without the key, or with another value, read it.
      changed = true;
    } finally {
      // Put the key back where it was, so later edits see the same document.
      const restored = Object.fromEntries(order.map((key) => [key, key === site.key ? original : site.holder[key]] as const));
      for (const key of Object.keys(site.holder)) delete site.holder[key];
      Object.assign(site.holder, restored);
    }
    if (changed) read.add(site.pointer);
    else unread.push(site);
  }
  return unread
    .filter((site) => ![...read].some((pointer) => pointer.startsWith(`${site.pointer}/`)))
    .filter((site) => !rows.some((row) => covers(row, site.pointer)))
    .filter((site) => !exempt(site, doc))
    .map((site) => ({ pointer: site.pointer, key: site.key }));
}
