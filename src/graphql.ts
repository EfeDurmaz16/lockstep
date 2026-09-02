import type { ApiIR, AuthKind, AuthScheme, Operation, OperationKind, Pagination, Resource, Schema } from "./ir.js";
import {
  isVerbLeaf,
  roleFromVerbLeaf,
  shapeSegments,
  slugify,
  sortResources,
} from "./shape.js";

/* ------------------------------------------------------------------ lexer */

type Token = { kind: "name" | "punct" | "string" | "number"; value: string; line: number };

const PUNCT = new Set(["!", "$", "&", "(", ")", ":", "=", "@", "[", "]", "{", "|", "}"]);

export function lexSdl(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  let line = 1;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "," || ch === "﻿") {
      i += 1;
      continue;
    }
    if (ch === "#") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (text.startsWith('"""', i)) {
      const end = findBlockStringEnd(text, i + 3);
      const raw = text.slice(i + 3, end);
      out.push({ kind: "string", value: blockStringValue(raw), line });
      line += countNewlines(text.slice(i, end + 3));
      i = end + 3;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let value = "";
      while (j < text.length && text[j] !== '"') {
        if (text[j] === "\\") {
          value += text[j + 1] ?? "";
          j += 2;
          continue;
        }
        value += text[j];
        j += 1;
      }
      out.push({ kind: "string", value, line });
      i = j + 1;
      continue;
    }
    if (/[_A-Za-z]/.test(ch)) {
      let j = i;
      while (j < text.length && /[_0-9A-Za-z]/.test(text[j]!)) j += 1;
      out.push({ kind: "name", value: text.slice(i, j), line });
      i = j;
      continue;
    }
    if (/[-0-9]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[0-9eE+.\-]/.test(text[j]!)) j += 1;
      out.push({ kind: "number", value: text.slice(i, j), line });
      i = j;
      continue;
    }
    if (PUNCT.has(ch)) {
      out.push({ kind: "punct", value: ch, line });
      i += 1;
      continue;
    }
    // A punctuator the type system grammar does not use (`.` from a spread, for
    // example). Skipping keeps a stray executable definition from killing the parse.
    i += 1;
  }
  return out;
}

function findBlockStringEnd(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === "\\" && text.startsWith('"""', i + 1)) {
      i += 4;
      continue;
    }
    if (text.startsWith('"""', i)) return i;
    i += 1;
  }
  return text.length;
}

function countNewlines(raw: string): number {
  let n = 0;
  for (const ch of raw) if (ch === "\n") n += 1;
  return n;
}

/** Block strings carry their source indentation. The spec strips the common indent. */
export function blockStringValue(raw: string): string {
  const lines = raw.replace(/\\"""/g, '"""').split("\n");
  let common = Number.POSITIVE_INFINITY;
  for (const line of lines.slice(1)) {
    const indent = line.length - line.trimStart().length;
    if (indent < line.length) common = Math.min(common, indent);
  }
  const dedented = lines.map((line, index) =>
    index === 0 || !Number.isFinite(common) ? line : line.slice(common),
  );
  while (dedented.length && !dedented[0]!.trim()) dedented.shift();
  while (dedented.length && !dedented[dedented.length - 1]!.trim()) dedented.pop();
  return dedented.join("\n").trim();
}

/* ----------------------------------------------------------------- parser */

export type TypeRef =
  | { kind: "named"; name: string }
  | { kind: "list"; of: TypeRef }
  | { kind: "nonNull"; of: TypeRef };

export interface ArgDef {
  name: string;
  type: TypeRef;
  description?: string;
  hasDefault: boolean;
}

export interface FieldDef {
  name: string;
  type: TypeRef;
  args: ArgDef[];
  description?: string;
  deprecated?: boolean;
}

export type TypeDef =
  | { kind: "object" | "interface"; name: string; description?: string; interfaces: string[]; fields: FieldDef[] }
  | { kind: "input"; name: string; description?: string; fields: ArgDef[] }
  | { kind: "enum"; name: string; description?: string; values: string[] }
  | { kind: "union"; name: string; description?: string; members: string[] }
  | { kind: "scalar"; name: string; description?: string };

export interface SdlDocument {
  types: Map<string, TypeDef>;
  roots: { query?: string; mutation?: string; subscription?: string };
}

class Cursor {
  private at = 0;
  constructor(private readonly tokens: Token[]) {}
  peek(offset = 0): Token | undefined {
    return this.tokens[this.at + offset];
  }
  next(): Token | undefined {
    return this.tokens[this.at++];
  }
  eat(value: string): boolean {
    if (this.peek()?.value === value) {
      this.at += 1;
      return true;
    }
    return false;
  }
  expect(value: string): void {
    const token = this.next();
    if (token?.value !== value)
      throw new Error(`GraphQL SDL: expected ${value}, found ${token?.value ?? "end of input"} on line ${token?.line ?? 0}`);
  }
  name(): string {
    const token = this.next();
    if (token?.kind !== "name") throw new Error(`GraphQL SDL: expected a name on line ${token?.line ?? 0}`);
    return token.value;
  }
  done(): boolean {
    return this.at >= this.tokens.length;
  }
}

export function parseSdl(text: string): SdlDocument {
  const cursor = new Cursor(lexSdl(text));
  const types = new Map<string, TypeDef>();
  const roots: SdlDocument["roots"] = {};
  while (!cursor.done()) {
    const description = cursor.peek()?.kind === "string" ? cursor.next()!.value : undefined;
    const keyword = cursor.next();
    if (!keyword) break;
    const extending = keyword.value === "extend";
    const word = extending ? cursor.name() : keyword.value;
    switch (word) {
      case "schema": {
        skipDirectives(cursor);
        cursor.expect("{");
        while (!cursor.eat("}")) {
          const role = cursor.name();
          cursor.expect(":");
          const target = cursor.name();
          if (role === "query" || role === "mutation" || role === "subscription") roots[role] = target;
        }
        break;
      }
      case "scalar": {
        const name = cursor.name();
        skipDirectives(cursor);
        types.set(name, { kind: "scalar", name, description });
        break;
      }
      case "enum": {
        const name = cursor.name();
        skipDirectives(cursor);
        const values: string[] = [];
        cursor.expect("{");
        while (!cursor.eat("}")) {
          if (cursor.peek()?.kind === "string") cursor.next();
          values.push(cursor.name());
          skipDirectives(cursor);
        }
        mergeType(types, { kind: "enum", name, description, values });
        break;
      }
      case "union": {
        const name = cursor.name();
        skipDirectives(cursor);
        const members: string[] = [];
        if (cursor.eat("=")) {
          cursor.eat("|");
          members.push(cursor.name());
          while (cursor.eat("|")) members.push(cursor.name());
        }
        mergeType(types, { kind: "union", name, description, members });
        break;
      }
      case "input": {
        const name = cursor.name();
        skipDirectives(cursor);
        const fields = cursor.eat("{") ? parseInputFields(cursor) : [];
        mergeType(types, { kind: "input", name, description, fields });
        break;
      }
      case "type":
      case "interface": {
        const name = cursor.name();
        const interfaces: string[] = [];
        if (cursor.peek()?.value === "implements") {
          cursor.next();
          cursor.eat("&");
          interfaces.push(cursor.name());
          while (cursor.eat("&")) interfaces.push(cursor.name());
        }
        skipDirectives(cursor);
        const fields = cursor.eat("{") ? parseFields(cursor) : [];
        mergeType(types, { kind: word === "type" ? "object" : "interface", name, description, interfaces, fields });
        break;
      }
      case "directive": {
        cursor.eat("@");
        cursor.name();
        if (cursor.eat("(")) parseInputFields(cursor, ")");
        if (cursor.peek()?.value === "repeatable") cursor.next();
        cursor.expect("on");
        cursor.eat("|");
        cursor.name();
        while (cursor.eat("|")) cursor.name();
        break;
      }
      default:
        // Unknown definition keyword. Skip to the next top-level definition.
        skipBlock(cursor);
    }
  }
  return { types, roots };
}

/** `extend type X` adds to what a previous definition declared. Later fields win. */
function mergeType(types: Map<string, TypeDef>, next: TypeDef): void {
  const prior = types.get(next.name);
  if (!prior || prior.kind !== next.kind) {
    types.set(next.name, next);
    return;
  }
  if ((prior.kind === "object" || prior.kind === "interface") && (next.kind === "object" || next.kind === "interface")) {
    const byName = new Map(prior.fields.map((field) => [field.name, field]));
    for (const field of next.fields) byName.set(field.name, field);
    types.set(next.name, {
      ...prior,
      description: next.description ?? prior.description,
      interfaces: [...new Set([...prior.interfaces, ...next.interfaces])],
      fields: [...byName.values()],
    });
    return;
  }
  if (prior.kind === "input" && next.kind === "input") {
    const byName = new Map(prior.fields.map((field) => [field.name, field]));
    for (const field of next.fields) byName.set(field.name, field);
    types.set(next.name, { ...prior, fields: [...byName.values()] });
    return;
  }
  if (prior.kind === "enum" && next.kind === "enum") {
    types.set(next.name, { ...prior, values: [...new Set([...prior.values, ...next.values])] });
    return;
  }
  if (prior.kind === "union" && next.kind === "union") {
    types.set(next.name, { ...prior, members: [...new Set([...prior.members, ...next.members])] });
  }
}

function parseFields(cursor: Cursor): FieldDef[] {
  const fields: FieldDef[] = [];
  while (!cursor.eat("}")) {
    const description = cursor.peek()?.kind === "string" ? cursor.next()!.value : undefined;
    if (cursor.peek()?.value === "}") continue;
    const name = cursor.name();
    const args = cursor.eat("(") ? parseInputFields(cursor, ")") : [];
    cursor.expect(":");
    const type = parseTypeRef(cursor);
    const deprecated = skipDirectives(cursor);
    fields.push({ name, type, args, description, ...(deprecated ? { deprecated: true } : {}) });
  }
  return fields;
}

function parseInputFields(cursor: Cursor, close = "}"): ArgDef[] {
  const fields: ArgDef[] = [];
  while (!cursor.eat(close)) {
    const description = cursor.peek()?.kind === "string" ? cursor.next()!.value : undefined;
    if (cursor.peek()?.value === close) continue;
    const name = cursor.name();
    cursor.expect(":");
    const type = parseTypeRef(cursor);
    const hasDefault = cursor.eat("=");
    if (hasDefault) skipValue(cursor);
    skipDirectives(cursor);
    fields.push({ name, type, description, hasDefault });
  }
  return fields;
}

function parseTypeRef(cursor: Cursor): TypeRef {
  let inner: TypeRef;
  if (cursor.eat("[")) {
    inner = { kind: "list", of: parseTypeRef(cursor) };
    cursor.expect("]");
  } else {
    inner = { kind: "named", name: cursor.name() };
  }
  return cursor.eat("!") ? { kind: "nonNull", of: inner } : inner;
}

/** Returns true when one of the directives is `@deprecated`. */
function skipDirectives(cursor: Cursor): boolean {
  let deprecated = false;
  while (cursor.peek()?.value === "@") {
    cursor.next();
    if (cursor.name() === "deprecated") deprecated = true;
    if (cursor.eat("(")) {
      let depth = 1;
      while (depth > 0 && !cursor.done()) {
        const token = cursor.next();
        if (token?.value === "(") depth += 1;
        if (token?.value === ")") depth -= 1;
      }
    }
  }
  return deprecated;
}

function skipValue(cursor: Cursor): void {
  const token = cursor.peek();
  if (!token) return;
  if (token.value === "[" || token.value === "{") {
    const open = token.value;
    const close = open === "[" ? "]" : "}";
    let depth = 0;
    do {
      const next = cursor.next();
      if (next?.value === open) depth += 1;
      if (next?.value === close) depth -= 1;
    } while (depth > 0 && !cursor.done());
    return;
  }
  cursor.next();
}

function skipBlock(cursor: Cursor): void {
  while (!cursor.done()) {
    const token = cursor.peek();
    if (!token) return;
    if (token.value === "{") {
      let depth = 0;
      do {
        const next = cursor.next();
        if (next?.value === "{") depth += 1;
        if (next?.value === "}") depth -= 1;
      } while (depth > 0 && !cursor.done());
      return;
    }
    if (token.kind === "name" && TOP_LEVEL.has(token.value)) return;
    cursor.next();
  }
}

const TOP_LEVEL = new Set(["schema", "scalar", "type", "interface", "union", "enum", "input", "directive", "extend"]);

/* ------------------------------------------------------- type ref helpers */

export function namedTypeOf(ref: TypeRef): string {
  return ref.kind === "named" ? ref.name : namedTypeOf(ref.of);
}

export function isListType(ref: TypeRef): boolean {
  if (ref.kind === "list") return true;
  return ref.kind === "nonNull" ? isListType(ref.of) : false;
}

export function printTypeRef(ref: TypeRef): string {
  if (ref.kind === "named") return ref.name;
  if (ref.kind === "nonNull") return `${printTypeRef(ref.of)}!`;
  return `[${printTypeRef(ref.of)}]`;
}

/* ------------------------------------------------------- scalar mapping */

/** A custom scalar has no declared JSON form. These are the ones whose form is
 *  settled by convention; everything else is read as a string and keeps its
 *  scalar name as the format, which is a claim a consumer can check. */
const SCALAR_ANY = new Set(["JSON", "JSONObject", "JSONString", "Any", "Object", "Map"]);
const SCALAR_DATE = new Set(["DateTime", "Date", "Time", "Timestamp", "ISO8601DateTime", "ISO8601Date"]);
const SCALAR_INT = new Set(["Long", "BigInt", "UnsignedInt", "Int64"]);
const SCALAR_NUMBER = new Set(["Decimal", "BigDecimal", "Money"]);

function scalarSchema(name: string, nullable: boolean): Schema {
  if (name === "String" || name === "ID") return { kind: "string", nullable };
  if (name === "Int") return { kind: "integer", nullable };
  if (name === "Float") return { kind: "number", nullable };
  if (name === "Boolean") return { kind: "boolean", nullable };
  if (SCALAR_ANY.has(name)) return { kind: "any" };
  if (SCALAR_INT.has(name)) return { kind: "integer", nullable };
  if (SCALAR_NUMBER.has(name)) return { kind: "number", nullable };
  if (SCALAR_DATE.has(name)) return { kind: "string", format: "date-time", nullable };
  return { kind: "string", format: name, nullable };
}

/* ------------------------------------------------------------ naming pass */

/** `IssueLabel` and `issueLabelCreate` both split into the segments the shape
 *  pass already knows how to read. */
export function decamel(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => part.toLowerCase());
}

export function pluralize(name: string): string {
  if (/(?:[^aeiou]y)$/.test(name)) return `${name.slice(0, -1)}ies`;
  if (/(?:s|x|z|ch|sh)$/.test(name)) return `${name}es`;
  return `${name}s`;
}

/* -------------------------------------------------------- relay detection */

interface Connection {
  itemsField: "nodes" | "edges";
  nodeType: string;
  pageInfoField: string;
}

function connectionOf(doc: SdlDocument, typeName: string): Connection | undefined {
  const def = doc.types.get(typeName);
  if (!def || (def.kind !== "object" && def.kind !== "interface")) return undefined;
  const pageInfo = def.fields.find((field) => namedTypeOf(field.type) === "PageInfo");
  if (!pageInfo) return undefined;
  const nodes = def.fields.find((field) => field.name === "nodes" && isListType(field.type));
  if (nodes) return { itemsField: "nodes", nodeType: namedTypeOf(nodes.type), pageInfoField: pageInfo.name };
  const edges = def.fields.find((field) => field.name === "edges" && isListType(field.type));
  if (!edges) return undefined;
  const edgeDef = doc.types.get(namedTypeOf(edges.type));
  if (!edgeDef || edgeDef.kind !== "object") return undefined;
  const node = edgeDef.fields.find((field) => field.name === "node");
  if (!node) return undefined;
  return { itemsField: "edges", nodeType: namedTypeOf(node.type), pageInfoField: pageInfo.name };
}

/** `IssuePayload { issue, lastSyncId, success }` names its subject in one field. */
const PAYLOAD_NOISE = new Set(["success", "lastSyncId", "last_sync_id", "clientMutationId", "userErrors", "errors"]);

/** A mutation result wraps its subject. Only a wrapper may be unwrapped, or every
 *  entity with exactly one object field would be mistaken for its own child. */
function isPayloadType(doc: SdlDocument, typeName: string): boolean {
  const def = doc.types.get(typeName);
  if (!def || def.kind !== "object") return false;
  if (/(?:Payload|Response|Result)$/.test(typeName)) return true;
  return def.fields.some((field) => field.name === "success" || field.name === "userErrors");
}

function payloadSubject(doc: SdlDocument, typeName: string): string | undefined {
  const def = doc.types.get(typeName);
  if (!def || def.kind !== "object" || !isPayloadType(doc, typeName)) return undefined;
  const carried = def.fields.filter((field) => {
    if (PAYLOAD_NOISE.has(field.name)) return false;
    const inner = doc.types.get(namedTypeOf(field.type));
    return inner?.kind === "object" || inner?.kind === "interface";
  });
  return carried.length === 1 ? namedTypeOf(carried[0]!.type) : undefined;
}

/* -------------------------------------------------- selection set builder */

const PAGE_INFO_FIELDS = ["endCursor", "hasNextPage", "hasPreviousPage", "startCursor"];

/**
 * A GraphQL response carries exactly the fields the document asked for, so the
 * document and the success schema have to be produced by one walk. This is that
 * walk. Selection depth is one: scalars and enums are taken, a nested object is
 * taken by id, and a nested connection is left alone, so every operation that
 * touches a type sees the same shape and the shape can keep the type's name.
 */
class Selector {
  readonly schemas: Record<string, Schema> = {};
  private readonly canonical = new Map<string, string>();

  constructor(private readonly doc: SdlDocument) {}

  private register(name: string, schema: Schema): Schema {
    this.schemas[name] = schema;
    return { kind: "ref", name };
  }

  /** Scalars and enums inline; named composites become refs so cycles terminate. */
  fieldSchema(ref: TypeRef, nullable = true): Schema {
    if (ref.kind === "nonNull") return this.fieldSchema(ref.of, false);
    if (ref.kind === "list") return { kind: "array", items: this.fieldSchema(ref.of), nullable };
    const def = this.doc.types.get(ref.name);
    if (!def || def.kind === "scalar") return scalarSchema(ref.name, nullable);
    if (def.kind === "enum") return { kind: "string", enum: [...def.values], nullable };
    return { kind: "ref", name: ref.name };
  }

  /** The shape of one type under the depth-one policy, memoised by type name. */
  shapeOf(typeName: string): { schema: Schema; selection: string[] } {
    const cached = this.canonical.get(typeName);
    if (cached !== undefined) return { schema: { kind: "ref", name: typeName }, selection: cached ? cached.split("\n") : [] };
    const def = this.doc.types.get(typeName);
    if (!def || (def.kind !== "object" && def.kind !== "interface")) {
      return { schema: this.fieldSchema({ kind: "named", name: typeName }), selection: [] };
    }
    this.canonical.set(typeName, "");
    const properties: Record<string, Schema> = {};
    const required: string[] = [];
    const selection: string[] = [];
    for (const field of def.fields) {
      if (field.args.some((arg) => arg.type.kind === "nonNull" && !arg.hasDefault)) continue;
      const inner = namedTypeOf(field.type);
      const innerDef = this.doc.types.get(inner);
      if (!innerDef || innerDef.kind === "scalar" || innerDef.kind === "enum") {
        properties[field.name] = this.fieldSchema(field.type);
        required.push(field.name);
        selection.push(field.name);
        continue;
      }
      if (innerDef.kind === "input") continue;
      if (connectionOf(this.doc, inner)) continue;
      const stub = this.idStub(inner);
      if (!stub) continue;
      properties[field.name] = wrapLike(field.type, stub);
      required.push(field.name);
      selection.push(`${field.name} { id }`);
    }
    this.canonical.set(typeName, selection.join("\n"));
    this.register(typeName, {
      kind: "object",
      name: typeName,
      properties,
      required,
      additional: false,
      nullable: false,
    });
    return { schema: { kind: "ref", name: typeName }, selection };
  }

  private idStub(typeName: string): Schema | undefined {
    const def = this.doc.types.get(typeName);
    if (!def || (def.kind !== "object" && def.kind !== "interface")) return undefined;
    const id = def.fields.find((field) => field.name === "id");
    if (!id) return undefined;
    return {
      kind: "object",
      properties: { id: this.fieldSchema(id.type) },
      required: ["id"],
      additional: false,
      nullable: true,
    };
  }

  /** The shape a root field returns, which is the only place a connection opens. */
  rootShape(ref: TypeRef): { schema: Schema; selection: string[]; connection?: Connection } {
    const typeName = namedTypeOf(ref);
    const connection = connectionOf(this.doc, typeName);
    if (connection) {
      const node = this.shapeOf(connection.nodeType);
      const pageInfoDef = this.doc.types.get("PageInfo");
      const pageInfoFields =
        pageInfoDef && pageInfoDef.kind === "object"
          ? pageInfoDef.fields.filter((field) => PAGE_INFO_FIELDS.includes(field.name))
          : [];
      const pageInfo: Schema = {
        kind: "object",
        name: "PageInfo",
        properties: Object.fromEntries(pageInfoFields.map((field) => [field.name, this.fieldSchema(field.type)])),
        required: pageInfoFields.map((field) => field.name),
        additional: false,
        nullable: false,
      };
      this.schemas.PageInfo = pageInfo;
      const items: Schema =
        connection.itemsField === "nodes"
          ? { kind: "array", items: node.schema, nullable: false }
          : {
              kind: "array",
              nullable: false,
              items: {
                kind: "object",
                properties: { cursor: { kind: "string", nullable: false }, node: node.schema },
                required: ["cursor", "node"],
                additional: false,
                nullable: false,
              },
            };
      const schema: Schema = {
        kind: "object",
        name: typeName,
        properties: { [connection.itemsField]: items, [connection.pageInfoField]: { kind: "ref", name: "PageInfo" } },
        required: [connection.itemsField, connection.pageInfoField],
        additional: false,
        nullable: false,
      };
      this.schemas[typeName] = schema;
      const nodeSelection =
        connection.itemsField === "nodes"
          ? [`nodes { ${node.selection.join(" ")} }`]
          : [`edges { cursor node { ${node.selection.join(" ")} } }`];
      return {
        schema: { kind: "ref", name: typeName },
        selection: [...nodeSelection, `${connection.pageInfoField} { ${pageInfoFields.map((f) => f.name).join(" ")} }`],
        connection,
      };
    }
    const def = this.doc.types.get(typeName);
    if (def && (def.kind === "object" || def.kind === "interface")) {
      const shape = this.shapeOf(typeName);
      return { schema: wrapLike(ref, shape.schema), selection: shape.selection };
    }
    return { schema: this.fieldSchema(ref), selection: [] };
  }
}

/** Re-apply a field's list and non-null wrappers to an already built inner schema. */
function wrapLike(ref: TypeRef, inner: Schema): Schema {
  if (ref.kind === "nonNull") {
    const wrapped = wrapLike(ref.of, inner);
    return "nullable" in wrapped ? { ...wrapped, nullable: false } : wrapped;
  }
  if (ref.kind === "list") return { kind: "array", items: wrapLike(ref.of, inner), nullable: true };
  return inner;
}

/* ------------------------------------------------------------ operations */

const CURSOR_ARGS = ["after", "cursor", "startCursor"];
const LIMIT_ARGS = ["first", "limit", "pageSize", "page_size"];

function operationKind(field: FieldDef, root: "query" | "mutation", connection: boolean, list: boolean): OperationKind {
  const segments = decamel(field.name);
  const last = segments.at(-1);
  const first = segments[0];
  if (segments.length >= 2 && last && isVerbLeaf(last)) return roleFromVerbLeaf(last);
  if (segments.length >= 2 && first && isVerbLeaf(first)) return roleFromVerbLeaf(first);
  if (root === "mutation") return "action";
  return connection || list ? "list" : "get";
}

/** The resource a field belongs to is read off the type it returns, not off the
 *  field name. A payload or a connection is unwrapped to the entity it carries;
 *  only a field that returns no entity at all falls back to the shape pass. */
function resourceOf(doc: SdlDocument, field: FieldDef): { name: string; singular: string } {
  const returned = namedTypeOf(field.type);
  const connection = connectionOf(doc, returned);
  const subject = connection?.nodeType ?? payloadSubject(doc, returned);
  const entity = subject ?? (isPayloadType(doc, returned) ? undefined : returned);
  const def = entity ? doc.types.get(entity) : undefined;
  if (entity && def && (def.kind === "object" || def.kind === "interface")) {
    const singular = slugify(decamel(entity).join("-"));
    if (singular) return { name: pluralize(singular), singular };
  }
  // A payload that carries nothing but `success` names no entity, so the field name
  // is all that is left. The shape pass peels the verb; the head is then read from
  // the front, not the back. A REST path runs parent to child left to right, so its
  // entity is the last segment. A GraphQL field runs `entityQualifierVerb`, so its
  // entity is the first: `organizationCancelDelete` is an organization operation.
  const shaped = shapeSegments(`/${decamel(field.name).join("/")}`);
  const singular = slugify(shaped.parents[0] ?? shaped.entity) || "root";
  return { name: pluralize(singular), singular };
}

function argumentBody(selector: Selector, field: FieldDef): Schema | undefined {
  if (!field.args.length) return undefined;
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const arg of field.args) {
    properties[arg.name] = selector.fieldSchema(arg.type);
    if (arg.type.kind === "nonNull" && !arg.hasDefault) required.push(arg.name);
  }
  return { kind: "object", properties, required, additional: false, nullable: false };
}

function buildDocument(root: "query" | "mutation", field: FieldDef, selection: string[]): string {
  const vars = field.args.map((arg) => `$${arg.name}: ${printTypeRef(arg.type)}`).join(", ");
  const call = field.args.length
    ? `${field.name}(${field.args.map((arg) => `${arg.name}: $${arg.name}`).join(", ")})`
    : field.name;
  const head = `${root} ${field.name}${vars ? `(${vars})` : ""}`;
  if (!selection.length) return `${head} { ${call} }`;
  const body = selection.map((line) => `    ${line}`).join("\n");
  return `${head} {\n  ${call} {\n${body}\n  }\n}`;
}

function paginationOf(field: FieldDef, connection: Connection | undefined, pageInfoField: string): Pagination | undefined {
  if (!connection) return undefined;
  const cursor = CURSOR_ARGS.find((name) => field.args.some((arg) => arg.name === name));
  const limit = LIMIT_ARGS.find((name) => field.args.some((arg) => arg.name === name));
  if (!cursor && !limit) return undefined;
  return {
    style: "cursor",
    param: cursor ?? "after",
    ...(limit ? { limitParam: limit } : {}),
    itemsPath: `$.${connection.itemsField}`,
    cursorPath: `$.${pageInfoField}.endCursor`,
  };
}

/* ---------------------------------------------------------------- compile */

export interface GraphqlOptions {
  /** Path the single POST endpoint answers on. SDL never says. */
  endpoint?: string;
  baseUrl?: string;
  name?: string;
  version?: string;
  /** SDL declares no security scheme. Bearer is the convention every hosted
   *  GraphQL API in the corpus follows, and it is a default, not a reading. */
  auth?: AuthKind;
}

/** `examples/linear/schema.graphql` is the Linear API. A file called `schema` names
 *  its directory instead of itself. */
export function nameFromSource(source: string): string {
  const parts = source.split(/[\\/]/).filter(Boolean);
  const base = (parts.at(-1) ?? "graphql").replace(/\.[^.]+$/, "");
  const generic = /^(schema|graphql|sdl|index|api)$/i.test(base);
  const picked = generic ? (parts.at(-2) ?? base) : base;
  return picked.replace(/[-_]+/g, " ").trim() || "GraphQL API";
}

export function parseGraphql(source: string, text: string, options?: GraphqlOptions): ApiIR {
  const doc = parseSdl(text);
  const endpoint = options?.endpoint ?? "/graphql";
  const selector = new Selector(doc);
  const grouped = new Map<string, Resource>();

  // Every named composite is registered even when no operation selects it, so a
  // reader of the IR sees the type graph the SDL declared, not only its reachable part.
  for (const [name, def] of doc.types) {
    if (def.kind === "enum") selector.schemas[name] = { kind: "string", enum: [...def.values], nullable: false };
    if (def.kind === "union") {
      selector.schemas[name] = {
        kind: "union",
        variants: def.members.map((member) => ({ kind: "ref" as const, name: member })),
        nullable: false,
        discriminator: { property: "__typename", mapping: Object.fromEntries(def.members.map((m) => [m, m])) },
      };
    }
    if (def.kind === "input") {
      const properties: Record<string, Schema> = {};
      const required: string[] = [];
      for (const item of def.fields) {
        properties[item.name] = selector.fieldSchema(item.type);
        if (item.type.kind === "nonNull" && !item.hasDefault) required.push(item.name);
      }
      selector.schemas[name] = { kind: "object", name, properties, required, additional: false, nullable: false };
    }
  }

  const ids = new Set<string>();
  let count = 0;
  for (const root of ["query", "mutation"] as const) {
    const rootName = doc.roots[root] ?? (root === "query" ? "Query" : "Mutation");
    const rootDef = doc.types.get(rootName);
    if (!rootDef || rootDef.kind !== "object") continue;
    for (const field of rootDef.fields) {
      const shape = selector.rootShape(field.type);
      const connection = shape.connection;
      const kind = operationKind(field, root, Boolean(connection), isListType(field.type));
      const resourceInfo = resourceOf(doc, field);
      const resource = grouped.get(resourceInfo.name) ?? { ...resourceInfo, operations: [] };
      const id = ids.has(field.name) ? `${root}_${field.name}` : field.name;
      ids.add(id);
      const body = argumentBody(selector, field);
      const operation: Operation = {
        id,
        idAuthored: true,
        name: `${resourceInfo.name}.${kind}`,
        kind,
        method: "post",
        path: endpoint,
        pathParams: [],
        queryParams: [],
        headerParams: [],
        cookieParams: [],
        body,
        // GraphQL has no separate request-body required bit. Reuse the parser's
        // existing variable semantics: at least one non-null argument without a
        // default makes the variables object required; all-optional variables do not.
        bodyRequired: Boolean(body && body.kind === "object" && body.required.length > 0),
        success: shape.schema,
        successStatus: 200,
        destructive: kind === "delete",
        idempotent: root === "query",
        summary: field.description?.split("\n")[0],
        description: field.description,
        deprecated: field.deprecated,
        // GraphQL answers 200 and reports failure in the body `errors` array.
        errorStatuses: [],
        graphql: { document: buildDocument(root, field, shape.selection), field: field.name },
      };
      const pagination = paginationOf(field, connection, connection?.pageInfoField ?? "pageInfo");
      if (pagination && kind === "list") operation.pagination = pagination;
      resource.operations.push(operation);
      grouped.set(resourceInfo.name, resource);
      count += 1;
    }
  }

  const authKind = options?.auth ?? "bearer";
  const authScheme: AuthScheme =
    authKind === "none" ? { kind: "none" } : { kind: authKind, in: "header", name: "Authorization", scheme: "bearer" };
  return {
    name: options?.name ?? nameFromSource(source),
    version: options?.version ?? "0.0.0",
    baseUrl: options?.baseUrl ?? "http://127.0.0.1",
    auth: authKind,
    authScheme,
    resources: sortResources([...grouped.values()]),
    schemas: selector.schemas,
    source: { openapi: "graphql", pathCount: 1, operationCount: count },
  };
}

export function isGraphqlSource(file: string): boolean {
  return /\.(graphql|gql|graphqls|sdl)$/i.test(file);
}

/* -------------------------------------------------------------- responses */

export interface GraphqlErrorEntry {
  message?: string;
  path?: (string | number)[];
  extensions?: Record<string, unknown>;
}

/** A response that carried `errors`. The partial `data` rides along, because the
 *  rule is that a complaint is a failure, not that the data it came with is junk. */
export class GraphqlError extends Error {
  readonly errors: GraphqlErrorEntry[];
  readonly data: unknown;
  constructor(errors: GraphqlErrorEntry[], data?: unknown) {
    const first = errors[0]?.message ?? "graphql error";
    super(errors.length > 1 ? `${first} (+${errors.length - 1} more)` : first);
    this.name = "GraphqlError";
    this.errors = errors;
    this.data = data;
  }
}

/**
 * Unwrap `data[field]`, or throw. A non-empty `errors` array is a failure whatever
 * `data` came with it: every surface reads this one function, so "ran" and "failed"
 * stop sharing an answer the way they share a status code. Non-2xx never reaches
 * here; it is a transport failure and stays one.
 */
export function readGraphqlResponse(body: unknown, field: string): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new GraphqlError([{ message: "response body was not a GraphQL response object" }]);
  }
  const { data, errors } = body as { data?: unknown; errors?: unknown };
  if (Array.isArray(errors) && errors.length) throw new GraphqlError(errors as GraphqlErrorEntry[], data);
  const record = typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : undefined;
  if (!record || record[field] === undefined) {
    throw new GraphqlError([{ message: `response carried neither data for "${field}" nor an error` }], data);
  }
  return record[field];
}
