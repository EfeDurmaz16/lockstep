import type {
  ApiIR,
  ArrayFormat,
  AuthRequirement,
  AuthScheme,
  Omission,
  Operation,
  Pagination,
  Param,
  Resource,
  Schema,
} from "../ir.js";
import { parseGraphql } from "../graphql.js";
import type { OperationKey } from "../match/key.js";
import { contentDigest, filesDigest, type Dialect, type Digest, type SourceDocument, type SourceFile } from "../source/document.js";
import { pointerChild, pointerOf, type JsonPointer } from "../source/pointers.js";
import { surfaceOperationKeys } from "../surface/manifest.js";
import type { Diagnostic, DiagnosticSeverity } from "./diagnostics.js";
import { mediaKindOf, statusKeyOf } from "./responses.js";
import { breadcrumbName, componentOwner, componentTypeId, inlineTypeId, structuralDigest } from "./schema.js";
import {
  GRAPH_FORMAT,
  type ApiGraph,
  type AuthModel,
  type AuthRequirementUse,
  type AuthSchemeDecl,
  type ErrorCase,
  type EventCatalog,
  type EventDelivery,
  type Fact,
  type Field,
  type MediaBody,
  type NameHint,
  type OperationAuth,
  type OperationHints,
  type OperationNode,
  type PaginationFact,
  type ParamDecl,
  type ParamSlot,
  type ParamLocation,
  type ParamStyle,
  type ResponseDecl,
  type ResponseId,
  type ResponseUse,
  type Scalar,
  type SchemeId,
  type Shape,
  type TypeDecl,
  type TypeId,
  type Use,
  type ValuePath,
} from "./types.js";

/**
 * Up-converts a legacy IR (`ApiIR`) into the graph. Two inputs come through
 * here in this PR: GraphQL, because `parseGraphql` still returns a legacy IR
 * (design-pr3 cut C3), and old kits' `ir.json` files, which `readGraph`
 * migrates.
 *
 * What it does with the legacy shapes:
 *
 * - Every entry of `api.schemas` becomes the component decl `c:<name>`.
 * - A legacy `{ kind: "ref" }` becomes a `TypeRef` to `c:<name>`, even when no
 *   such decl exists (a dangling ref stays a ref; `resolveUse` reads it as
 *   nothing).
 * - The v1 parser writes a component use as an inlined copy of the component
 *   with `name` set. Such a copy becomes a `TypeRef` to the component when it
 *   says the same thing as the table entry (nested component copies compared by
 *   name, top-level nullability carried on the ref). A copy that differs (an
 *   `allOf` that added a discriminator, an object titled like a component) is
 *   an inline decl, and its legacy `name` is kept as `doc.title`.
 * - Every other composite (object, array, union, string enum) is an inline decl
 *   with a breadcrumb id (`i:<owner>/<steps>`, the grammar in types.ts).
 *   Scalars stay at the use.
 * - Operations are keyed by PR 1's spelling (`surfaceOperationKeys`), in the
 *   legacy order. Pointers are synthetic: `#/legacy/<resource>/<operationId>`
 *   for an operation, `#/legacy/schemas/<name>` for a component. Every Fact has
 *   source "declared" and confidence "medium": the legacy IR states it, and
 *   nobody can say any more where it came from.
 * - The legacy grouping is kept as owner hints: the resource name as
 *   `grouping.hints.group`, the method part of `op.name` as `hints.method`,
 *   `op.nameOverride` (x-lockstep-name) as `hints.lockstepName`. The legacy IR
 *   keeps no tags, so `grouping.tags` is empty.
 * - What the graph has no place for is said in an info diagnostic with a
 *   `legacy.*` code, never dropped in silence.
 */
export interface LegacyMeta {
  dialect: Dialect;
  digest: Digest;
  inputBytes: number;
  /** The files the IR was built from (a loaded SourceDocument's `files`). Wins over `text`. */
  files?: readonly SourceFile[];
  /** The text the IR was read from. Without `files`, `source.files` names it as one entry file. */
  text?: string;
  /** That entry's uri. Default "entry". */
  uri?: string;
}

const MEDIUM = "medium" as const;


const MEDIA_BY_ENCODING = {
  json: "application/json",
  form: "application/x-www-form-urlencoded",
  multipart: "multipart/form-data",
} as const;

const SAFE = new Set(["get", "query"]);

/** The inferred header scheme of the v1 parser, and its graph id (types.ts SchemeId). */
const V1_INFERRED_SCHEME = "__lockstep_inferred_header";
const INFERRED_SCHEME: SchemeId = "inferred:header";

type ObjectSchema = Extract<Schema, { kind: "object" }>;

interface Site {
  /** "OperationKey", "c:<escaped name>" or "e:<escaped name>". */
  owner: string;
  steps: readonly string[];
  role: NonNullable<NameHint["role"]>;
  words: readonly string[];
  origin: JsonPointer;
  operation?: OperationKey;
}

function declaredFact<T>(value: T, pointer: JsonPointer, why?: string): Fact<T> {
  return { value, source: "declared", confidence: MEDIUM, pointer, ...(why ? { why } : {}) };
}

/** "$.data.items" and "data.items" to ["data", "items"]; "$" to []. */
function valuePath(text: string | undefined): ValuePath {
  if (!text) return [];
  const body = text === "$" ? "" : text.startsWith("$.") ? text.slice(2) : text;
  return body ? body.split(".") : [];
}

/** One style per legacy array format; the location's OpenAPI default when there is none. */
function legacyParamStyle(location: ParamLocation, format: ArrayFormat | undefined): ParamStyle {
  if (format === "csv") return { style: location === "path" || location === "header" ? "simple" : "form", explode: false };
  if (format === "ssv") return { style: "spaceDelimited", explode: false };
  if (format === "pipes") return { style: "pipeDelimited", explode: false };
  if (format === "tsv") return { style: "tsv", explode: false };
  return location === "query" || location === "cookie" ? { style: "form", explode: true } : { style: "simple", explode: false };
}

function legacyDialect(openapi: string): Dialect {
  if (openapi === "graphql") return "graphql";
  if (/^2(\.|$)/.test(openapi)) return "swagger2";
  const minor = /^3\.(\d+)/.exec(openapi)?.[1];
  if (minor === undefined || minor === "0") return "openapi3.0";
  return minor === "1" ? "openapi3.1" : "openapi3.2";
}

/**
 * A loaded GraphQL document in the graph (design-pr3 G4.2, cut C3): parseGraphql reads the SDL into its
 * legacy IR and graphFromLegacyIr up-converts it, with the document's identity. `graphqlName` names an API
 * whose SDL has none (the kit's `lockstep.yaml` keeps it), as parseGraphql's `name` option.
 */
export function graphqlGraphOf(doc: SourceDocument, options: { graphqlName?: string } = {}): ApiGraph {
  if (doc.dialect !== "graphql") throw new Error(`${doc.input}: graphqlGraphOf reads GraphQL SDL; lowerApi reads OpenAPI and Swagger 2`);
  const ir = parseGraphql(doc.input, doc.sdl ?? doc.text, options.graphqlName ? { name: options.graphqlName } : undefined);
  return graphFromLegacyIr(ir, { dialect: doc.dialect, digest: doc.digest, inputBytes: doc.inputBytes, files: doc.files });
}

/** The meta `readGraph` uses for an `ir.json` it migrates: the file itself is the one input. */
export function legacyFileMeta(api: ApiIR, text: string, uri = "ir.json"): LegacyMeta {
  const file: SourceFile = { uri, digest: contentDigest(text), bytes: Buffer.byteLength(text, "utf8"), role: "entry" };
  return { dialect: legacyDialect(api.source?.openapi ?? ""), digest: filesDigest([file]), inputBytes: file.bytes, files: [file] };
}

class Converter {
  readonly types = new Map<TypeId, TypeDecl>();
  readonly diagnostics: Diagnostic[] = [];
  private readonly sameMemo = new WeakMap<object, boolean>();
  /** Node against component pairs being compared by ref substitution, for the coinductive step in sameSchema. */
  private readonly substituting = new Map<Schema, Set<string>>();
  /** How many times a pair in progress was assumed equal; a true result that leaned on one is not memoized inside another comparison. */
  private assumed = 0;

  constructor(private readonly schemas: Record<string, Schema>) {}

  /** The component a node names: a ref's name, or the name of an object called after a component. */
  private componentName(node: Schema): string | undefined {
    if (node.kind === "ref") return node.name;
    return node.kind === "object" && node.name !== undefined && Object.hasOwn(this.schemas, node.name) ? node.name : undefined;
  }

  /** A named copy says what its table entry says. Memoized per node; nested component copies compare by name. */
  private sameAsComponent(node: ObjectSchema): boolean {
    const cached = this.sameMemo.get(node);
    if (cached !== undefined) return cached;
    const entry = node.name !== undefined && Object.hasOwn(this.schemas, node.name) ? this.schemas[node.name] : undefined;
    const assumedBefore = this.assumed;
    const result = entry?.kind === "object" && this.sameObjectBody(node, entry);
    if (!result || this.assumed === assumedBefore || this.substituting.size === 0) this.sameMemo.set(node, result);
    return result;
  }

  private sameObjectBody(a: ObjectSchema, b: ObjectSchema): boolean {
    if (a.additional !== b.additional) return false;
    if (!equalByJson(a.required, b.required) || !equalByJson(a.descriptions, b.descriptions) || !equalByJson(a.discriminator, b.discriminator)) return false;
    const keys = Object.keys(a.properties);
    const other = Object.keys(b.properties);
    if (keys.length !== other.length) return false;
    return keys.every((key, index) => other[index] === key && this.sameSchema(a.properties[key]!, b.properties[key]!));
  }

  /**
   * Whether a use admits null: a ref's own flag or its component's; any other
   * node's flag. Undefined for a ref with no flag: the v1 parser writes a ref
   * only where it broke a cycle, and there it drops a `nullable` sibling, so
   * the ref says nothing about null.
   */
  private useNullable(node: Schema): boolean | undefined {
    if (node.kind !== "ref") return nullableOf(node);
    if (node.nullable === undefined) return undefined;
    const target = Object.hasOwn(this.schemas, node.name) ? this.schemas[node.name] : undefined;
    return node.nullable || (target ? nullableOf(target) : false);
  }

  private sameNullable(a: Schema, b: Schema): boolean {
    const left = this.useNullable(a);
    const right = this.useNullable(b);
    return left === undefined || right === undefined || left === right;
  }

  /**
   * Two legacy nodes say the same thing. The v1 parser breaks a `$ref` cycle at
   * a different depth on each path, so one side may hold `{ kind: "ref" }` where
   * the other holds the expansion: a ref equals a named copy of its component,
   * and equals an unnamed expansion that says what the component's table entry
   * says. `hops` counts ref substitutions with no descent, so an alias loop in
   * the table ends. A ref substitution can also hand the comparison from one
   * table entry to another with no end (Cloudflare's recursive clause unions),
   * so a node meeting a component it is already being compared with is assumed
   * equal to it: the coinductive rule for recursive types.
   */
  private sameSchema(a: Schema, b: Schema, hops = 0): boolean {
    const named = this.componentName(a);
    const other = this.componentName(b);
    if (named !== undefined && other !== undefined) {
      if (named !== other || !this.sameNullable(a, b)) return false;
      return a.kind !== "object" || this.sameAsComponent(a);
    }
    if (a.kind === "ref" || b.kind === "ref") {
      const [ref, node] = a.kind === "ref" ? [a, b] : [b, a as Schema];
      if (ref.kind !== "ref" || hops > 8 || !Object.hasOwn(this.schemas, ref.name)) return false;
      if (!this.sameNullable(ref, node)) return false;
      const pending = this.substituting.get(node) ?? new Set<string>();
      if (pending.has(ref.name)) {
        this.assumed += 1;
        return true;
      }
      pending.add(ref.name);
      this.substituting.set(node, pending);
      try {
        return this.sameShape(node, this.schemas[ref.name]!, false, hops + 1);
      } finally {
        pending.delete(ref.name);
        if (!pending.size) this.substituting.delete(node);
      }
    }
    if (named !== undefined || other !== undefined) return false;
    return this.sameShape(a, b, true, 0);
  }

  /** Same kind and content; the nullable bit compared only when `nullable` is set. */
  private sameShape(a: Schema, b: Schema, nullable: boolean, hops: number): boolean {
    if (b.kind === "ref") return a.kind === "ref" ? a.name === b.name : this.sameSchema(a, b, hops);
    if (nullable && nullableOf(a) !== nullableOf(b)) return false;
    switch (a.kind) {
      case "any":
        return b.kind === "any";
      case "string":
        return b.kind === "string" && a.format === b.format && equalByJson(a.enum, b.enum);
      case "number":
        return b.kind === "number" && a.format === b.format;
      case "integer":
      case "boolean":
        return b.kind === a.kind;
      case "array":
        return b.kind === "array" && this.sameSchema(a.items, b.items);
      case "object":
        return b.kind === "object" && a.name === b.name && this.sameObjectBody(a, b);
      case "union":
        return b.kind === "union" && equalByJson(a.discriminator, b.discriminator)
          && a.variants.length === b.variants.length && a.variants.every((variant, index) => this.sameSchema(variant, b.variants[index]!));
      case "ref":
        return this.sameSchema(a, b, hops);
      default:
        return false;
    }
  }

  private scalarOf(node: Schema): Scalar | undefined {
    switch (node.kind) {
      case "string":
        if (node.enum) return undefined;
        if (node.format === "binary") return { kind: "binary" };
        return node.format ? { kind: "string", format: node.format } : { kind: "string" };
      case "integer":
        return { kind: "integer", format: "unspecified" };
      case "number":
        return node.format ? { kind: "number", format: node.format } : { kind: "number" };
      case "boolean":
        return { kind: "boolean" };
      case "any":
        return { kind: "unknown" };
      default:
        return undefined;
    }
  }

  /** The use of one legacy schema at `site`. */
  use(node: Schema, site: Site): Use {
    if (node.kind === "ref") return { id: componentTypeId(node.name), nullable: Boolean(node.nullable), origin: site.origin };
    if (node.kind === "object" && this.componentName(node) !== undefined && this.sameAsComponent(node)) {
      return { id: componentTypeId(node.name!), nullable: node.nullable, origin: site.origin };
    }
    const scalar = this.scalarOf(node);
    if (scalar) return { scalar, nullable: node.kind !== "any" && node.nullable, origin: site.origin };
    const id = inlineTypeId(site);
    if (this.types.has(id)) throw new Error(`graphFromLegacyIr: two shapes share the inline id ${id}`);
    const shape = this.shape(node, site, site.origin);
    const decl: TypeDecl = {
      id,
      origin: "inline",
      hint: { ...(site.operation ? { owner: site.operation } : {}), role: site.role, words: site.words },
      shape,
      nullable: false,
      ...(node.kind === "object" && node.name ? { doc: { title: node.name } } : {}),
      pointer: site.origin,
      structural: structuralDigest({ shape, nullable: false }),
    };
    this.types.set(id, decl);
    return { id, nullable: node.kind === "any" ? false : node.nullable, origin: site.origin };
  }

  /** The shape of a composite legacy schema. Children are used at sites under `site`. */
  shape(node: Schema, site: Site, pointer: JsonPointer): Shape {
    const child = (step: string, words: readonly string[], origin: JsonPointer): Site =>
      ({ ...site, steps: [...site.steps, step], words, origin });
    switch (node.kind) {
      case "object": {
        const undeclared = node.required.filter((name) => !Object.hasOwn(node.properties, name));
        const fields = Object.entries(node.properties).map(([wire, schema]): Field => {
          const at = pointerChild(pointer, "properties", wire);
          const description = node.descriptions?.[wire];
          return {
            wire,
            type: this.use(schema, child(`p.${breadcrumbName(wire)}`, [...site.words, wire], at)),
            required: node.required.includes(wire),
            access: "readWrite",
            ...(description ? { doc: { description } } : {}),
            pointer: at,
          };
        });
        const disc = node.discriminator;
        return {
          kind: "object",
          fields,
          extra: node.additional ? "open" : "closed",
          ...(undeclared.length ? { requiredUndeclared: undeclared } : {}),
          ...(disc
            ? { discriminator: { property: disc.property, mapping: Object.fromEntries(Object.entries(disc.mapping).map(([tag, name]) => [tag, componentTypeId(name)])) } }
            : {}),
        };
      }
      case "array":
        return { kind: "array", items: this.use(node.items, child("items", site.words, pointerChild(pointer, "items"))) };
      case "union": {
        const variants = node.variants.map((variant, index) =>
          this.use(variant, child(`oneOf.${index}`, site.words, pointerChild(pointer, "oneOf", index))));
        const disc = node.discriminator;
        return {
          kind: "union",
          variants,
          mode: "oneOf",
          ...(disc
            ? { discriminator: { property: disc.property, mapping: Object.fromEntries(Object.entries(disc.mapping).map(([tag, name]) => [tag, componentTypeId(name)])) } }
            : {}),
        };
      }
      case "string":
        if (!node.enum) return { kind: "scalar", scalar: this.scalarOf(node) ?? { kind: "unknown" } };
        return { kind: "enum", base: "string", values: [...node.enum], open: false, ...(node.format ? { format: node.format } : {}) };
      case "ref":
        return { kind: "alias", target: this.use(node, site) };
      default: {
        const scalar = this.scalarOf(node);
        return { kind: "scalar", scalar: scalar ?? { kind: "unknown" } };
      }
    }
  }

  component(name: string, schema: Schema): void {
    const id = componentTypeId(name);
    const pointer = pointerOf("legacy", "schemas", name);
    const site: Site = { owner: componentOwner(name), steps: [], role: "component", words: [name], origin: pointer };
    const shape = this.shape(schema, site, pointer);
    const nullable = nullableOf(schema);
    this.types.set(id, {
      id,
      origin: "component",
      hint: { authored: name, role: "component", words: [name] },
      shape,
      nullable,
      pointer,
      structural: structuralDigest({ shape, nullable }),
    });
  }
}

/** The legacy nullable bit: a ref may leave it out, `any` has none. */
function nullableOf(schema: Schema): boolean {
  return schema.kind === "any" ? false : Boolean(schema.nullable);
}

function equalByJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function schemeDecl(name: string, scheme: AuthScheme): AuthSchemeDecl {
  if (name === V1_INFERRED_SCHEME) return { kind: "inferredHeaderKey", name: scheme.name ?? "" };
  switch (scheme.kind) {
    case "bearer":
      return { kind: "bearer" };
    case "basic":
      return { kind: "basic" };
    case "apiKey":
      return { kind: "apiKey", in: scheme.in ?? "header", name: scheme.name ?? "" };
    default:
      return { kind: "unsupported", raw: scheme.scheme ?? "none" };
  }
}

function schemeIdOf(name: string): SchemeId {
  return name === V1_INFERRED_SCHEME ? INFERRED_SCHEME : name;
}

function requirementsOf(requirements: readonly AuthRequirement[]): AuthRequirementUse[] {
  return requirements.map((alternative) => ({
    schemes: alternative.schemes.map((scheme) => ({ scheme: schemeIdOf(scheme.name), scopes: [...scheme.scopes] })),
  }));
}

function authModelOf(api: ApiIR): AuthModel {
  const schemes = new Map<SchemeId, AuthSchemeDecl & { pointer: JsonPointer }>();
  if (api.authSchemes) {
    for (const [name, scheme] of Object.entries(api.authSchemes)) {
      schemes.set(schemeIdOf(name), { ...schemeDecl(name, scheme), pointer: pointerOf("legacy", "auth", name) });
    }
    const inferred = (api.authRequirements ?? []).some((alt) => alt.schemes.some((scheme) => scheme.name === V1_INFERRED_SCHEME));
    return { schemes, default: requirementsOf(api.authRequirements ?? []), defaultSource: inferred ? "inferred" : "declared" };
  }
  // No registry (GraphQL, an IR from before the registry): the single legacy scheme is the default,
  // under its kind as id. GraphQL's bearer is a convention, not a reading, so the source is inferred.
  const single = api.authScheme ?? (api.auth !== "none" ? { kind: api.auth } : undefined);
  if (!single || single.kind === "none") {
    return { schemes, default: requirementsOf(api.authRequirements ?? []), defaultSource: "declared" };
  }
  const id: SchemeId = single.kind;
  schemes.set(id, { ...schemeDecl(id, single), pointer: pointerOf("legacy", "auth", id) });
  return {
    schemes,
    default: api.authRequirements ? requirementsOf(api.authRequirements) : [{ schemes: [{ scheme: id, scopes: [] }] }],
    defaultSource: api.authRequirements ? "declared" : "inferred",
  };
}

function legacyPagination(op: Operation, pagination: Pagination, pointer: JsonPointer): Fact<PaginationFact> {
  const slotIn: ParamSlot["in"] = op.graphql ? "graphqlVariable" : pagination.location ?? "query";
  const slot: ParamSlot = { in: slotIn, name: pagination.param };
  const itemsPath = valuePath(pagination.itemsPath);
  const limit = pagination.limitParam ? { limit: { in: slotIn, name: pagination.limitParam } } : {};
  if (pagination.style === "cursor") {
    return declaredFact(
      { scheme: { kind: "cursor", in: slot, nextPath: valuePath(pagination.cursorPath) }, itemsPath, ...limit },
      pointer,
      pagination.cursorPath ? undefined : "the legacy IR names no cursor path; its runtime looks the cursor up by key, and nextPath [] stands for that",
    );
  }
  if (pagination.style === "page") {
    const terminal = pagination.currentPagePath && pagination.totalPagesPath
      ? { currentPath: valuePath(pagination.currentPagePath), totalPagesPath: valuePath(pagination.totalPagesPath) }
      : "emptyPage" as const;
    // A page with a declared next-page field (v1 read cursorPath for every style) continues from that field.
    const next = pagination.cursorPath ? { nextPath: valuePath(pagination.cursorPath) } : {};
    return declaredFact({ scheme: { kind: "page", in: slot, start: 1, terminal, ...next }, itemsPath, ...limit }, pointer);
  }
  return declaredFact({ scheme: { kind: "offset", in: slot }, itemsPath, ...limit }, pointer);
}

interface OperationRow {
  resource: Resource;
  op: Operation;
  key: OperationKey;
}

function legacyOperationRows(api: ApiIR): OperationRow[] {
  const rows = api.resources.flatMap((resource) => resource.operations.map((op) => ({ resource, op })));
  const keys = surfaceOperationKeys(rows.map(({ op }) => ({ method: op.method.toUpperCase(), path: op.path, operationId: op.id })));
  const seen = new Set<string>();
  return rows.map((row, index) => {
    const key = keys[index]! as OperationKey;
    // Fail closed: two operations under one key would make one of them unreachable.
    if (seen.has(key)) throw new Error(`graphFromLegacyIr: two operations share the key ${key} (operation id ${row.op.id})`);
    seen.add(key);
    return { ...row, key };
  });
}

function paramDecls(convert: Converter, key: OperationKey, op: Operation, pointer: JsonPointer): ParamDecl[] {
  const lists: Array<[ParamLocation, Param[]]> = [
    ["path", op.pathParams],
    ["query", op.queryParams],
    ["header", op.headerParams],
    ["cookie", op.cookieParams],
  ];
  return lists.flatMap(([location, params]) => params.map((param): ParamDecl => {
    const at = pointerChild(pointer, "parameters", location, param.name);
    return {
      in: location,
      wire: param.name,
      type: convert.use(param.schema, {
        owner: key, steps: [`param.${location}.${breadcrumbName(param.name)}`], role: "param", words: [param.name], origin: at, operation: key,
      }),
      required: param.required,
      style: legacyParamStyle(location, param.arrayFormat),
      ...(param.description ? { doc: { description: param.description } } : {}),
      ...(param.default !== undefined ? { default: param.default } : {}),
      ...(param.example !== undefined ? { examples: [param.example] } : {}),
      pointer: at,
    };
  }));
}

function responseId(key: OperationKey, status: string): ResponseId {
  return `i:${key}#${status}` as ResponseId;
}

interface ResponsesOut {
  uses: ResponseUse[];
  decls: ResponseDecl[];
  success: NonNullable<OperationNode["success"]>;
  errors: ErrorCase[];
  stream?: OperationNode["stream"];
}

function responsesOf(convert: Converter, key: OperationKey, op: Operation, pointer: JsonPointer): ResponsesOut {
  const site = (steps: string[], role: Site["role"], origin: JsonPointer): Site =>
    ({ owner: key, steps, role, words: [], origin, operation: key });
  const status = String(op.successStatus);
  const at = pointerChild(pointer, "responses", status);
  const successId = responseId(key, status);
  const content: MediaBody[] = [];
  let event: Use | undefined;
  if (!op.successEmpty) {
    const streamOnly = Boolean(op.stream) && !op.streamJson;
    const mediaType = op.successMediaType ?? (streamOnly ? "text/event-stream" : "application/json");
    const mediaAt = pointerChild(at, "content", mediaType);
    const type = convert.use(op.success, site([`res.${status}`], "response", mediaAt));
    content.push({ mediaType, kind: mediaKindOf(mediaType), type, pointer: mediaAt });
    if (op.stream && op.streamEvent) {
      const eventAt = pointerChild(at, "content", "text/event-stream");
      event = streamOnly && equalByJson(op.streamEvent, op.success)
        ? type
        : convert.use(op.streamEvent, site([`res.${status}@${breadcrumbName("text/event-stream")}`], "response", eventAt));
      if (!streamOnly) content.push({ mediaType: "text/event-stream", kind: "sse", type: event, pointer: eventAt });
    }
  }
  const decls: ResponseDecl[] = [{
    id: successId,
    ...(op.successDescription ? { description: op.successDescription } : {}),
    headers: [],
    content,
    pointer: at,
  }];
  const uses: ResponseUse[] = [{ status: op.successStatus, response: successId, pointer: at }];
  const errors: ErrorCase[] = [];
  const statuses = [...op.errorStatuses.map(String)];
  for (const code of Object.keys(op.errorBodies ?? {})) if (!statuses.includes(code)) statuses.push(code);
  for (const code of statuses) {
    const id = responseId(key, code);
    const errorAt = pointerChild(pointer, "responses", code);
    const body = op.errorBodies?.[code];
    const mediaAt = pointerChild(errorAt, "content", "application/json");
    decls.push({
      id,
      headers: [],
      content: body ? [{ mediaType: "application/json", kind: "json", type: convert.use(body, site([`res.${breadcrumbName(code)}`], "error", mediaAt)), pointer: mediaAt }] : [],
      pointer: errorAt,
    });
    const statusKey = statusKeyOf(code) ?? "default";
    uses.push({ status: statusKey, response: id, pointer: errorAt });
    errors.push({ status: statusKey, response: id });
  }
  const first = content[0];
  return {
    uses,
    decls,
    success: {
      status: op.successStatus,
      response: successId,
      ...(first ? { media: first.kind } : {}),
      ...(op.successMediaType ? { mediaType: op.successMediaType } : {}),
      empty: Boolean(op.successEmpty),
    },
    errors,
    ...(op.stream ? { stream: { framing: "sse" as const, ...(event ? { event } : {}), alsoJson: Boolean(op.streamJson) } } : {}),
  };
}

function hintsOf(resource: Resource, op: Operation, pointer: JsonPointer): OperationHints {
  const prefix = `${resource.name}.`;
  const method = op.name.startsWith(prefix) ? op.name.slice(prefix.length) : op.name;
  return {
    group: declaredFact([resource.name] as readonly string[], pointer, "the legacy IR's resource"),
    ...(method ? { method: declaredFact(method, pointer, "the legacy IR's operation name") } : {}),
    ...(op.nameOverride ? { lockstepName: declaredFact(op.nameOverride, pointer) } : {}),
    singular: declaredFact(resource.singular, pointer, "the legacy IR's resource singular"),
  };
}

function operationNode(convert: Converter, row: OperationRow, defaults: readonly AuthRequirementUse[], keyById: Map<string, OperationKey>, responses: Map<ResponseId, ResponseDecl>): OperationNode {
  const { op, key, resource } = row;
  const pointer = pointerOf("legacy", resource.name, op.id);
  const out = responsesOf(convert, key, op, pointer);
  for (const decl of out.decls) responses.set(decl.id, decl);
  const encoding = op.bodyEncoding ?? "json";
  const bodyAt = pointerChild(pointer, "requestBody");
  const body = op.body
    ? {
      required: op.bodyRequired,
      media: [{
        mediaType: MEDIA_BY_ENCODING[encoding],
        kind: encoding,
        type: convert.use(op.body, { owner: key, steps: ["body"], role: "request", words: [], origin: bodyAt, operation: key }),
        pointer: bodyAt,
      }],
      chosen: 0,
      ...(op.bodyEncoding ? { encoding: op.bodyEncoding } : {}),
    }
    : undefined;
  const auth: OperationAuth = {
    requirements: op.authRequirements ? requirementsOf(op.authRequirements) : defaults,
    inherited: op.authRequirements === undefined,
    ...(op.authDegraded ? { degraded: "the legacy IR marks this operation's credential as a fallback" } : {}),
  };
  const variantOf = op.variant ? keyById.get(`${op.method} ${op.path} ${op.variant.of}`) : undefined;
  if (op.variant && !variantOf) {
    convert.diagnostics.push({
      code: "legacy.variantTarget",
      severity: "info",
      message: `the operation this one is a variant of (${op.variant.of}) is not in the IR, so the variant link is not carried`,
      pointer,
      operation: key,
    });
  }
  const doc = { ...(op.summary ? { summary: op.summary } : {}), ...(op.description ? { description: op.description } : {}) };
  return {
    key,
    operationId: { value: op.id, authored: op.idAuthored !== false },
    route: { method: op.method, path: op.path },
    kind: declaredFact(op.kind, pointer),
    params: paramDecls(convert, key, op, pointer),
    ...(op.dispatch ? { dispatch: { ...op.dispatch } } : {}),
    ...(body ? { body } : {}),
    responses: out.uses,
    success: out.success,
    errors: out.errors,
    ...(out.stream ? { stream: out.stream } : {}),
    ...(op.pagination ? { pagination: legacyPagination(op, op.pagination, pointerChild(pointer, "pagination")) } : {}),
    auth,
    retry: { safe: SAFE.has(op.method) || (op.graphql !== undefined && op.idempotent), idempotent: op.idempotent },
    grouping: { tags: [], hints: hintsOf(resource, op, pointer) },
    ...(op.variant && variantOf ? { variant: { of: variantOf, name: op.variant.name } } : {}),
    ...(op.graphql ? { graphql: { document: op.graphql.document, field: op.graphql.field } } : {}),
    ...(Object.keys(doc).length ? { doc } : {}),
    ...(op.successDescription ? { successDescription: op.successDescription } : {}),
    ...(op.deprecated ? { deprecated: { pointer } } : {}),
    pointer,
  };
}

function eventsOf(convert: Converter, api: ApiIR): EventCatalog {
  const deliveries = (api.webhooks?.events ?? []).map((event): EventDelivery => {
    const pointer = pointerOf("legacy", "webhooks", event.name);
    const doc = { ...(event.summary ? { summary: event.summary } : {}), ...(event.description ? { description: event.description } : {}) };
    return {
      name: event.name,
      method: event.method,
      body: convert.use(event.body, { owner: `e:${breadcrumbName(event.name)}`, steps: ["event"], role: "event", words: [event.name], origin: pointer }),
      source: "webhooks",
      ...(Object.keys(doc).length ? { doc } : {}),
      pointer,
    };
  });
  return { deliveries, ...(api.webhooks?.signature ? { signature: api.webhooks.signature } : {}) };
}

function legacyDiagnostics(rows: readonly Omission[] | undefined, fallback: DiagnosticSeverity, keyByRoute: Map<string, OperationKey | null>): Diagnostic[] {
  return (rows ?? []).map((row) => {
    const key = row.method ? keyByRoute.get(`${row.method.toUpperCase()} ${row.path}`) : undefined;
    return {
      code: row.construct ?? "legacy.unclassified",
      severity: row.severity ?? fallback,
      message: row.reason,
      pointer: (row.pointer?.startsWith("#") ? row.pointer : "#") as JsonPointer,
      ...(key ? { operation: key } : {}),
      path: row.path,
      ...(row.method ? { method: row.method } : {}),
      ...(row.count !== undefined ? { count: row.count } : {}),
    };
  });
}

/**
 * Up-converts a legacy IR. Used for GraphQL (parseGraphql still returns ApiIR in this PR) and for reading old ir.json files.
 * Pointers are synthetic ("#/legacy/<resource>/<operationId>"); every Fact has source "declared" and confidence "medium".
 */
export function graphFromLegacyIr(api: ApiIR, meta: LegacyMeta): ApiGraph {
  const convert = new Converter(api.schemas ?? {});
  for (const [name, schema] of Object.entries(api.schemas ?? {})) convert.component(name, schema);

  const auth = authModelOf(api);
  const rows = legacyOperationRows(api);
  const keyById = new Map(rows.map((row) => [`${row.op.method} ${row.op.path} ${row.op.id}`, row.key] as const));
  const keyByRoute = new Map<string, OperationKey | null>();
  for (const row of rows) {
    const route = `${row.op.method.toUpperCase()} ${row.op.path}`;
    keyByRoute.set(route, keyByRoute.has(route) ? null : row.key);
  }
  const responses = new Map<ResponseId, ResponseDecl>();
  const operations = new Map<OperationKey, OperationNode>();
  for (const row of rows) operations.set(row.key, operationNode(convert, row, auth.default, keyById, responses));
  const events = eventsOf(convert, api);

  const files: readonly SourceFile[] = meta.files
    ?? (meta.text === undefined
      ? []
      : [{ uri: meta.uri ?? "entry", digest: contentDigest(meta.text), bytes: Buffer.byteLength(meta.text, "utf8"), role: "entry" }]);
  return {
    format: GRAPH_FORMAT,
    api: {
      title: api.name,
      version: api.version,
      ...(api.description ? { description: api.description } : {}),
      servers: api.baseUrl ? [{ url: api.baseUrl, pointer: pointerOf("legacy", "baseUrl") }] : [],
      baseUrl: api.baseUrl,
    },
    source: {
      digest: meta.digest,
      dialect: meta.dialect,
      specVersion: api.source?.openapi ?? "",
      inputBytes: meta.inputBytes,
      paths: api.source?.pathCount ?? 0,
      declaredOperations: api.source?.operationCount ?? 0,
      files,
    },
    types: convert.types,
    operations,
    responses: { byId: responses },
    errorTypes: new Map(),
    auth,
    events,
    diagnostics: [
      ...legacyDiagnostics(api.omitted, "operation", keyByRoute),
      ...legacyDiagnostics(api.degraded, "degraded", keyByRoute),
      ...convert.diagnostics,
    ],
  };
}
