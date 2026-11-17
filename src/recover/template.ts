// Path templating: turn the concrete paths of recorded traffic
// (/v1/orders/ord_3/items) into route templates (/v1/orders/{id}/items).
//
// The hard part is telling an id from a resource name. In order of trust:
//   1. a template a source states (SDK call site, Postman :id, docs {id}) that
//      the concrete path matches, most static segments first;
//   2. a segment whose value appeared as an id in some JSON body (id, *_id, *Id);
//   3. a segment shaped like an id: digits, a UUID, long hex, prefix_123.
// A segment that is none of these stays static, so /v1/customers and
// /v1/orders are never folded into /v1/{param}.
import { pathShape } from "../routes/normalize.js";
import { REDACTED } from "../redact.js";

const ID_SHAPES: RegExp[] = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{24,}$/i,
  /^[A-Za-z]{1,12}_[A-Za-z0-9]*\d[A-Za-z0-9]*$/,
  /^(?=[A-Za-z0-9]{16,}$)(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9]+$/,
];

/** Version and API prefixes are static even when they hold digits. */
const STATIC_SEGMENT = /^(v\d+(\.\d+)?|api|\d{4}-\d{2}-\d{2})$/i;

export function looksLikeId(segment: string): boolean {
  if (STATIC_SEGMENT.test(segment)) return false;
  return ID_SHAPES.some((pattern) => pattern.test(segment));
}

export function splitPath(path: string): string[] {
  return path.split("/").filter(Boolean).map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  });
}

interface Template {
  path: string;
  segments: Array<{ value: string; hole: boolean }>;
  statics: number;
  /** Higher wins a tie: sdk 3, postman 2, docs 1. */
  rank: number;
}

function parseTemplate(path: string, rank: number): Template {
  const segments = splitPath(path).map((segment) => {
    const hole = /^\{([^{}]*)\}$/.exec(segment);
    return hole ? { value: hole[1] || "param", hole: true } : { value: segment, hole: false };
  });
  return { path, segments, statics: segments.filter((segment) => !segment.hole).length, rank };
}

function singular(word: string): string {
  if (/ies$/i.test(word)) return `${word.slice(0, -3)}y`;
  if (/(ss|us|is)$/i.test(word)) return word;
  if (/s$/i.test(word)) return word.slice(0, -1);
  return word;
}

function camel(word: string): string {
  const parts = word.split(/[^A-Za-z0-9]+/).filter(Boolean);
  return parts.map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1))).join("") || "item";
}

export interface Templated {
  /** Template with named holes. */
  path: string;
  /** Hole name to the concrete value seen in this request. */
  values: Record<string, string>;
  /** How the template was decided. */
  basis: "stated" | "matched" | "inferred";
}

export class TemplateSet {
  private readonly templates: Template[] = [];
  private readonly byShape = new Map<string, Template>();

  /** Add a template a source states. The best-ranked template per shape names the holes. */
  add(path: string, rank: number): void {
    const template = parseTemplate(path, rank);
    if (!template.segments.some((segment) => segment.hole)) {
      // A static route still matters: it stops a concrete path from matching a looser template.
      this.templates.push(template);
      return;
    }
    this.templates.push(template);
    const shape = pathShape(path);
    const current = this.byShape.get(shape);
    if (!current || rank > current.rank) this.byShape.set(shape, template);
  }

  /** The canonical named template for a path shape, so every operation on one path shares hole names. */
  canonical(path: string): string {
    const best = this.byShape.get(pathShape(path));
    return best ? best.path : path;
  }

  /** Find the stated template a concrete path matches: most static segments, then best rank. */
  match(concrete: string, minRank = 0): Template | undefined {
    const segments = splitPath(concrete);
    let best: Template | undefined;
    for (const template of this.templates) {
      if (template.rank < minRank || template.segments.length !== segments.length) continue;
      let ok = true;
      for (let index = 0; index < segments.length && ok; index += 1) {
        const part = template.segments[index]!;
        if (!part.hole && part.value !== segments[index]) ok = false;
      }
      if (!ok) continue;
      if (!best || template.statics > best.statics || (template.statics === best.statics && template.rank > best.rank)) best = template;
    }
    return best;
  }

  /** Hole name a stated template uses at this position after the same static prefix, if any. */
  private holeNameAt(prefix: string[], index: number): string | undefined {
    for (const template of this.templates) {
      if (template.segments.length <= index) continue;
      const part = template.segments[index]!;
      if (!part.hole) continue;
      let same = true;
      for (let at = 0; at < index && same; at += 1) {
        const left = template.segments[at]!;
        if (!left.hole && left.value !== prefix[at]) same = false;
        if (left.hole && !prefix[at]!.startsWith("{")) same = false;
      }
      if (same) return part.value;
    }
    return undefined;
  }

  /** Template one concrete path. ids is every id value seen in a JSON body of the traffic. */
  template(concrete: string, ids: ReadonlySet<string>, stated?: string): Templated {
    const segments = splitPath(concrete);
    if (stated) {
      const parts = parseTemplate(stated, 2).segments;
      if (parts.length === segments.length) {
        const values: Record<string, string> = {};
        parts.forEach((part, index) => {
          if (part.hole) values[part.value] = segments[index]!;
        });
        return { path: this.canonical(stated), values, basis: "stated" };
      }
    }
    const matched = this.match(concrete);
    if (matched && matched.segments.some((segment) => segment.hole)) {
      const canonical = parseTemplate(this.canonical(matched.path), matched.rank);
      const values: Record<string, string> = {};
      canonical.segments.forEach((part, index) => {
        if (part.hole) values[part.value] = segments[index]!;
      });
      return { path: canonical.path, values, basis: "matched" };
    }
    if (matched) return { path: matched.path, values: {}, basis: "matched" };
    // A segment redaction replaced held a credential: it is a parameter, never a static name.
    const holes = segments.map((segment) => /^\{[^{}]+\}$/.test(segment) || segment.includes(REDACTED) || ids.has(segment) || looksLikeId(segment));
    const count = holes.filter(Boolean).length;
    const out: string[] = [];
    const values: Record<string, string> = {};
    const used = new Set<string>();
    segments.forEach((segment, index) => {
      if (!holes[index]) {
        out.push(segment);
        return;
      }
      const placeholder = /^\{([^{}]+)\}$/.exec(segment)?.[1] ?? (segment.includes(REDACTED) ? "token" : undefined);
      const previous = segments[index - 1];
      let name = placeholder ?? this.holeNameAt(out, index) ?? (count === 1 ? "id" : `${camel(singular(previous && !holes[index - 1] ? previous : "item"))}Id`);
      for (let suffix = 2; used.has(name); suffix += 1) name = `${name.replace(/\d+$/, "")}${suffix}`;
      used.add(name);
      values[name] = segment;
      out.push(`{${name}}`);
    });
    const path = `/${out.join("/")}`;
    return { path: count ? this.canonical(path) : path, values, basis: "inferred" };
  }
}

/** Every value under an id-like key in a JSON document: id, *_id, *Id, uuid. */
export function collectIds(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectIds(item, into);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if ((key === "id" || key === "uuid" || /_id$/.test(key) || /[a-z]Id$/.test(key)) && (typeof item === "string" || typeof item === "number")) {
      const text = String(item);
      // Short words are not ids even under an id key (status codes, "me").
      if (text.length >= 2 && !STATIC_SEGMENT.test(text)) into.add(text);
    }
    collectIds(item, into);
  }
}
