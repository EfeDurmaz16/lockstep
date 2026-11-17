// Fold literal siblings into one templated route. Human-readable ids (logins,
// slugs, repo names) match no id shape, so traffic alone records
// /v1/users/octocat and /v1/users/torvalds as two routes. Siblings are folded
// when they share a verb and every segment but one, that one follows a static
// collection name, three or more values were seen there, and every value
// answered the same response shape. Two siblings are only reported.
import { pathShape } from "../routes/normalize.js";
import { observe, signature } from "./infer.js";
import { parseJsonText } from "./redact.js";
import { splitPath, type TemplateSet } from "./template.js";
import type { Exchange } from "./types.js";

const VERSION_SEGMENT = /^(v\d+(\.\d+)?|api)$/i;

export interface Fold {
  verb: string;
  /** The new template, for example /v1/users/{user}. */
  template: string;
  hole: string;
  /** The literal values folded into the hole, in first-seen order. */
  values: string[];
  where: string[];
}

export interface SiblingPair {
  verb: string;
  paths: string[];
  where: string[];
}

function singular(word: string): string {
  if (/ies$/i.test(word)) return `${word.slice(0, -3)}y`;
  if (/(ss|us|is)$/i.test(word)) return word;
  if (/s$/i.test(word)) return word.slice(0, -1);
  return word;
}

function camel(word: string): string {
  const parts = word.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return parts.map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1))).join("") || "param";
}

interface Group {
  verb: string;
  segments: string[];
  at: number;
  values: Map<string, { signature?: string; where: string; path: string }>;
}

/**
 * Find folds over exchanges that already passed origin filtering. templates and ids
 * are the ones the engine uses, so a path a source states is never folded.
 * staticShapes holds "VERB /shape" for every route a static source names.
 */
export function findFolds(exchanges: Exchange[], templates: TemplateSet, ids: ReadonlySet<string>, staticShapes: ReadonlySet<string>): { folds: Fold[]; pairs: SiblingPair[] } {
  const groups = new Map<string, Group>();
  for (const exchange of exchanges) {
    if (exchange.status === undefined || exchange.status < 200 || exchange.status >= 300 || exchange.pathTemplate) continue;
    let url: URL;
    try {
      url = new URL(exchange.url);
    } catch {
      continue;
    }
    const templated = templates.template(url.pathname, ids);
    if (templated.basis !== "inferred") continue;
    const verb = exchange.method.toUpperCase();
    if (staticShapes.has(`${verb} ${pathShape(templated.path)}`)) continue;
    const segments = splitPath(templated.path);
    const parsed = parseJsonText(exchange.responseBody?.text);
    const shapeKey = parsed.ok ? signature(observe(undefined, parsed.value, "")) : undefined;
    segments.forEach((segment, at) => {
      const previous = segments[at - 1];
      if (at === 0 || segment.startsWith("{") || !previous || previous.startsWith("{") || VERSION_SEGMENT.test(previous) || VERSION_SEGMENT.test(segment)) return;
      const key = `${verb} ${segments.map((part, index) => (index === at ? "*" : part)).join("/")}`;
      const group = groups.get(key) ?? { verb, segments, at, values: new Map() };
      if (!group.values.has(segment)) group.values.set(segment, { ...(shapeKey ? { signature: shapeKey } : {}), where: exchange.where, path: templated.path });
      groups.set(key, group);
    });
  }
  const folds: Fold[] = [];
  const pairs: SiblingPair[] = [];
  for (const group of groups.values()) {
    const entries = [...group.values.entries()];
    if (entries.length < 2) continue;
    const signatures = new Set(entries.map(([, entry]) => entry.signature));
    if (signatures.size !== 1 || signatures.has(undefined)) continue;
    if (entries.length === 2) {
      pairs.push({ verb: group.verb, paths: entries.map(([, entry]) => entry.path), where: entries.map(([, entry]) => entry.where) });
      continue;
    }
    const taken = new Set(group.segments.filter((segment) => segment.startsWith("{")).map((segment) => segment.slice(1, -1)));
    let hole = camel(singular(group.segments[group.at - 1]!));
    for (let suffix = 2; taken.has(hole); suffix += 1) hole = `${hole.replace(/\d+$/, "")}${suffix}`;
    const template = `/${group.segments.map((segment, index) => (index === group.at ? `{${hole}}` : segment)).join("/")}`;
    folds.push({ verb: group.verb, template, hole, values: entries.map(([value]) => value), where: entries.map(([, entry]) => entry.where) });
  }
  return { folds, pairs };
}
