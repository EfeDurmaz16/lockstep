import type {
  ApiIR,
  ArrayFormat,
  AuthRequirement,
  AuthScheme,
  Omission,
  Operation,
  Param,
  Resource,
  Schema,
  Webhook,
} from "../ir.js";
import type { OperationKey } from "../match/key.js";
import { groupResources } from "../shape.js";
import { singularOf, successUse } from "./lower.js";
import { errorMedia, mediaChoices } from "./responses.js";
import { UNRESOLVED_REF } from "./schema.js";
import type { Diagnostic } from "./diagnostics.js";
import type { ApiGraph, OperationNode, ParamDecl, Scalar, ScalarUse, TypeDecl, TypeId, Use } from "./types.js";

/*
 * The legacy view (design-pr3 3.6, 4.8): today's ApiIR built from the graph,
 * for the emitters and consumers that still read one. Resolved mode: each decl
 * becomes one legacy Schema node, memoized by TypeId and frozen; every use of
 * the decl points at that node (a nullable use of a non-nullable decl gets one
 * memoized nullable copy). A component object carries its name; a use of a
 * decl still being built is `{ kind: "ref", name }`, which is where v1 cut a
 * cycle too.
 *
 * This first version covers schemas, params, bodies, responses, success,
 * errors, dispatch, variants and resource grouping. The by-reference mode,
 * auth, pagination and webhook projections, the `model` option and the
 * constraint and example projections are the wiring stage's.
 */

export type LegacyMode = "resolved" | "by-reference";

export interface LegacyOptions {
  /** Default "resolved". */
  mode?: LegacyMode;
}

const ORIGIN = Symbol.for("lockstep.legacy.origin");
const OPERATION = Symbol.for("lockstep.legacy.operation");

/** The graph a legacy view was built from, held on a non-enumerable symbol so no module state is needed. */
export function legacyOrigin(api: ApiIR): { graph: ApiGraph } | undefined {
  return (api as unknown as Record<symbol, { graph: ApiGraph } | undefined>)[ORIGIN];
}

/** The graph key of a legacy operation built by toLegacyIr. */
export function legacyOperationKey(op: Operation): OperationKey | undefined {
  return (op as unknown as Record<symbol, OperationKey | undefined>)[OPERATION];
}

/** Codes the v1 IR never carried in `degraded`; showing them would change inspect and README output. */
const NOT_LEGACY_ROWS = new Set(["spec.metadata", "spec.annotation"]);

export function toLegacyIr(graph: ApiGraph, options: LegacyOptions = {}): ApiIR {
  if ((options.mode ?? "resolved") !== "resolved") throw new Error("toLegacyIr: the by-reference mode is not built yet");
  const nodes = new LegacyNodes(graph);
  const schemas: Record<string, Schema> = {};
  for (const decl of graph.types.values()) {
    if (decl.origin === "component" && decl.hint.authored !== undefined) schemas[decl.hint.authored] = nodes.node(decl.id);
  }

  const list = [...graph.operations.values()];
  const grouping = groupResources(list.map((node) => ({
    method: node.route.method,
    path: node.route.path,
    tags: node.grouping.tags,
    ...(node.operationId?.authored ? { operationId: node.operationId.value } : {}),
  })));
  const resources = new Map<string, Resource>();
  list.forEach((node, index) => {
    const name = grouping.names[index]!;
    const resource = resources.get(name) ?? { name, singular: singularOf(name), operations: [] };
    resource.operations.push(legacyOperation(graph, nodes, node, name));
    resources.set(name, resource);
  });

  const omitted = graph.diagnostics.filter((row) => row.severity === "operation").map(omissionOf);
  const degraded = graph.diagnostics.filter((row) => row.severity !== "operation" && !NOT_LEGACY_ROWS.has(row.code)).map(omissionOf);
  const unaddressable = graph.diagnostics.filter((row) => row.code === "operation.unaddressable").length;
  const authSchemes = authSchemesOf(graph);
  const authRequirements = graph.auth.default.map(requirementOf);
  const authScheme = compatibilityAuth(authRequirements, authSchemes);
  const webhooks: Webhook[] = graph.events.deliveries.filter((delivery) => delivery.source === "webhooks").map((delivery) => ({
    name: delivery.name,
    method: delivery.method,
    body: nodes.schemaOf(delivery.body),
    summary: delivery.doc?.summary,
    description: delivery.doc?.description,
  }));
  const api: ApiIR = {
    name: graph.api.title,
    version: graph.api.version,
    baseUrl: graph.api.baseUrl,
    description: graph.api.description,
    auth: authScheme.kind,
    authScheme,
    ...(Object.keys(authSchemes).length ? { authSchemes } : {}),
    authRequirements,
    resources: grouping.order.map((name) => resources.get(name)!),
    ...(webhooks.length || graph.events.signature
      ? { webhooks: { events: webhooks, ...(graph.events.signature ? { signature: graph.events.signature } : {}) } }
      : {}),
    schemas,
    ...(omitted.length ? { omitted } : {}),
    ...(degraded.length ? { degraded } : {}),
    source: {
      openapi: graph.source.specVersion,
      pathCount: graph.source.paths,
      operationCount: graph.operations.size + unaddressable,
    },
  };
  Object.defineProperty(api, ORIGIN, { value: { graph }, enumerable: false });
  return api;
}

function omissionOf(row: Diagnostic): Omission {
  return {
    path: row.path ?? row.pointer,
    ...(row.method && row.count === undefined ? { method: row.method } : {}),
    reason: row.message,
    pointer: row.pointer,
    construct: row.code,
    severity: row.severity,
    ...(row.count !== undefined ? { count: row.count } : {}),
  };
}

/* ------------------------------------------------------------------------
 * Operations
 * --------------------------------------------------------------------- */

function legacyOperation(graph: ApiGraph, nodes: LegacyNodes, node: OperationNode, resource: string): Operation {
  const kind = node.kind.value;
  const refined = node.kind.why === "singleton";
  const suffix = node.variant && !refined ? node.variant.name : "";
  const dispatchQuery = node.dispatch?.query ?? {};
  const dispatchHeaders = node.dispatch?.headers ?? {};
  const credentialHeaders = credentialHeadersOf(graph, node);
  const params = (location: ParamDecl["in"]): Param[] => node.params
    .filter((param) => param.in === location)
    .filter((param) => location !== "query" || !(param.wire in dispatchQuery))
    .filter((param) => location !== "header" || (!(param.wire in dispatchHeaders) && !credentialHeaders.has(param.wire.toLowerCase())))
    .map((param) => legacyParam(graph, nodes, param));
  const chosen = node.body && node.body.chosen !== undefined ? node.body.media[node.body.chosen] : undefined;
  const success = legacySuccess(graph, nodes, node);
  const errorBodies: Record<string, Schema> = {};
  for (const error of node.errors) {
    const decl = graph.responses.byId.get(error.response);
    if (!decl) continue;
    const index = errorMedia(mediaChoices(decl.content), graph.source.dialect);
    if (index !== undefined) errorBodies[String(error.status)] = nodes.schemaOf(decl.content[index]!.type);
  }
  const errorStatuses = [...new Set(node.responses.map((use) => use.status).filter((status): status is number => typeof status === "number" && status >= 400 && status <= 599))].sort((a, b) => a - b);
  const base = node.variant ? graph.operations.get(node.variant.of) : undefined;
  const op: Operation = {
    id: node.operationId?.value ?? node.key,
    idAuthored: node.operationId?.authored ?? false,
    name: refined ? `${resource}.get` : `${resource}.${kind}${suffix ? `${suffix.charAt(0).toUpperCase()}${suffix.slice(1)}` : ""}`,
    ...(node.grouping.hints?.lockstepName ? { nameOverride: node.grouping.hints.lockstepName.value } : {}),
    kind,
    method: node.route.method,
    path: node.route.path,
    pathParams: params("path"),
    queryParams: params("query"),
    headerParams: params("header"),
    cookieParams: params("cookie"),
    ...(Object.keys(dispatchQuery).length || Object.keys(dispatchHeaders).length
      ? { dispatch: { ...(Object.keys(dispatchQuery).length ? { query: { ...dispatchQuery } } : {}), ...(Object.keys(dispatchHeaders).length ? { headers: { ...dispatchHeaders } } : {}) } }
      : {}),
    body: chosen ? nodes.schemaOf(chosen.type) : undefined,
    bodyRequired: Boolean(chosen && node.body?.required),
    bodyEncoding: chosen ? node.body?.encoding : undefined,
    success: success.schema,
    successStatus: success.status,
    successMediaType: node.success?.mediaType,
    ...(success.empty ? { successEmpty: true } : {}),
    destructive: node.route.method === "delete",
    idempotent: node.retry.idempotent,
    summary: node.doc?.summary,
    description: node.doc?.description,
    successDescription: node.successDescription,
    deprecated: node.deprecated !== undefined,
    errorStatuses,
    errorBodies: Object.keys(errorBodies).length ? errorBodies : undefined,
    stream: node.stream ? true : undefined,
    ...(node.stream?.event ? { streamEvent: nodes.schemaOf(node.stream.event) } : {}),
    streamJson: node.stream?.alsoJson || undefined,
    authRequirements: node.auth.requirements.map(requirementOf),
    ...(node.auth.degraded ? { authDegraded: true as const } : {}),
    ...(node.variant && base ? { variant: { of: base.operationId?.value ?? base.key, name: node.variant.name } } : {}),
    ...(node.graphql ? { graphql: { ...node.graphql } } : {}),
  };
  Object.defineProperty(op, OPERATION, { value: node.key, enumerable: false });
  return op;
}

/** v1's success schema: an empty object for 204 and 205, the picked media's type, or `any` when no body is readable. */
function legacySuccess(graph: ApiGraph, nodes: LegacyNodes, node: OperationNode): { schema: Schema; status: number; empty: boolean } {
  const success = node.success;
  if (!success) return { schema: { kind: "any" }, status: 200, empty: false };
  if (success.status === 204 || success.status === 205) {
    return { schema: nodes.freeze({ kind: "object", properties: {}, required: [], additional: false, nullable: false }), status: success.status, empty: false };
  }
  const use = successUse(graph.responses.byId, graph.source.dialect, success);
  return { schema: use ? nodes.schemaOf(use) : { kind: "any" }, status: success.status, empty: success.empty };
}

function legacyParam(graph: ApiGraph, nodes: LegacyNodes, param: ParamDecl): Param {
  const schema = nodes.schemaOf(param.type);
  const example = param.examples?.find(isScalarHint);
  const fallback = isScalarHint(param.default) ? param.default : undefined;
  const arrayFormat = schema.kind === "array" ? arrayFormatOf(graph, param) : undefined;
  return {
    name: param.wire,
    schema,
    required: param.required,
    description: param.doc?.description,
    ...(example !== undefined ? { example } : {}),
    ...(fallback !== undefined ? { default: fallback } : {}),
    ...(arrayFormat ? { arrayFormat } : {}),
  };
}

function isScalarHint(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** The single-key array serialization v1 recorded: Swagger 2 collectionFormat, or a query style with explode false. */
function arrayFormatOf(graph: ApiGraph, param: ParamDecl): ArrayFormat | undefined {
  if (param.in !== "query") return undefined;
  const { style, explode } = param.style;
  if (graph.source.dialect === "swagger2" && style === "tsv") return "tsv";
  if (explode) return undefined;
  if (style === "form") return "csv";
  if (style === "spaceDelimited") return "ssv";
  if (style === "pipeDelimited") return "pipes";
  return undefined;
}

/** API-key header schemes an operation authenticates with: the client sends them from its config, so they are not inputs. */
function credentialHeadersOf(graph: ApiGraph, node: OperationNode): Set<string> {
  const out = new Set<string>();
  for (const requirement of node.auth.requirements) {
    for (const { scheme } of requirement.schemes) {
      const declared = graph.auth.schemes.get(scheme);
      if (declared && (declared.kind === "apiKey" && declared.in === "header")) out.add(declared.name.toLowerCase());
      if (declared && declared.kind === "inferredHeaderKey") out.add(declared.name.toLowerCase());
    }
  }
  return out;
}

function requirementOf(requirement: ApiGraph["auth"]["default"][number]): AuthRequirement {
  return { schemes: requirement.schemes.map(({ scheme, scopes }) => ({ name: scheme, scopes: [...scopes] })) };
}

function authSchemesOf(graph: ApiGraph): Record<string, AuthScheme> {
  const out: Record<string, AuthScheme> = {};
  for (const name of [...graph.auth.schemes.keys()].sort()) {
    const scheme = graph.auth.schemes.get(name)!;
    out[name] = scheme.kind === "bearer" || scheme.kind === "oauth2" || scheme.kind === "openIdConnect"
      ? { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" }
      : scheme.kind === "basic"
        ? { kind: "basic", in: "header", name: "Authorization", scheme: "basic" }
        : scheme.kind === "apiKey"
          ? { kind: "apiKey", in: scheme.in, name: scheme.name }
          : scheme.kind === "inferredHeaderKey"
            ? { kind: "apiKey", in: "header", name: scheme.name }
            : { kind: "none", scheme: scheme.raw };
  }
  return out;
}

/** The pre-authority single-scheme projection: the first usable scheme, none when anonymous is allowed. */
function compatibilityAuth(requirements: readonly AuthRequirement[], schemes: Record<string, AuthScheme>): AuthScheme {
  if (!requirements.length || requirements.some((alternative) => alternative.schemes.length === 0)) return { kind: "none" };
  for (const alternative of requirements) {
    for (const required of alternative.schemes) {
      const scheme = schemes[required.name];
      if (scheme && scheme.kind !== "none") return scheme;
    }
  }
  return { kind: "none" };
}

/* ------------------------------------------------------------------------
 * Schema nodes
 * --------------------------------------------------------------------- */

type ObjectSchema = Extract<Schema, { kind: "object" }>;

class LegacyNodes {
  private readonly memo = new Map<TypeId, Schema>();
  private readonly nullableMemo = new Map<TypeId, Schema>();
  private readonly building = new Set<TypeId>();
  /** Discriminator tags each named object answers to, by property: v1 stamped them on every copy (stampNamedSchemas). */
  private readonly stamps = new Map<string, Map<string, string[]>>();

  constructor(private readonly graph: ApiGraph) {
    for (const decl of renderedUnions(graph)) {
      if (decl.shape.kind !== "union" || !decl.shape.discriminator) continue;
      const { property, mapping } = decl.shape.discriminator;
      for (const [tag, id] of Object.entries(mapping)) {
        const name = this.nameOf(id);
        if (!name) continue;
        const byProperty = this.stamps.get(name) ?? new Map<string, string[]>();
        const tags = byProperty.get(property) ?? [];
        if (!tags.includes(tag)) tags.push(tag);
        byProperty.set(property, tags);
        this.stamps.set(name, byProperty);
      }
    }
  }

  freeze<T extends Schema>(schema: T): T {
    return deepFreeze(schema);
  }

  /** The name v1 gave a decl's object node: the component name, or an inline object's title. */
  nameOf(id: TypeId): string | undefined {
    const decl = this.graph.types.get(id);
    if (!decl) return id.startsWith("c:") ? id.slice(2) : undefined;
    if (decl.origin === "component") return decl.hint.authored;
    return decl.doc?.title;
  }

  schemaOf(use: Use | undefined): Schema {
    if (!use) return { kind: "any" };
    if (!("id" in use)) return scalarNode(use.scalar, use.nullable, use);
    const decl = this.graph.types.get(use.id);
    if (!decl) return { kind: "ref", name: use.id.startsWith("c:") ? use.id.slice(2) : use.id };
    if (this.building.has(use.id)) return { kind: "ref", name: this.nameOf(use.id) ?? use.id };
    const node = this.node(use.id);
    if (!use.nullable || node.kind === "any" || node.kind === "ref" || node.nullable) return node;
    const cached = this.nullableMemo.get(use.id);
    if (cached) return cached;
    const copy = deepFreeze({ ...node, nullable: true } as Schema);
    this.nullableMemo.set(use.id, copy);
    return copy;
  }

  node(id: TypeId): Schema {
    const cached = this.memo.get(id);
    if (cached) return cached;
    const decl = this.graph.types.get(id)!;
    this.building.add(id);
    const node = this.build(decl);
    this.building.delete(id);
    deepFreeze(node);
    this.memo.set(id, node);
    return node;
  }

  private build(decl: TypeDecl): Schema {
    const shape = decl.shape;
    const nullable = decl.nullable;
    const name = this.nameOf(decl.id);
    switch (shape.kind) {
      case "object": {
        const properties: Record<string, Schema> = {};
        const descriptions: Record<string, string> = {};
        for (const field of shape.fields) {
          properties[field.wire] = this.schemaOf(field.type);
          const prose = field.doc?.description;
          if (prose) descriptions[field.wire] = prose;
        }
        const object: ObjectSchema = {
          kind: "object",
          ...(name ? { name } : {}),
          properties,
          ...(Object.keys(descriptions).length ? { descriptions } : {}),
          required: shape.fields.filter((field) => field.required).map((field) => field.wire),
          additional: shape.extra !== "closed",
          nullable,
        };
        return name ? this.stamped(object, name) : object;
      }
      case "map": {
        const object: ObjectSchema = { kind: "object", ...(name ? { name } : {}), properties: {}, required: [], additional: true, nullable };
        return name ? this.stamped(object, name) : object;
      }
      case "array":
        return { kind: "array", items: this.schemaOf(shape.items), nullable };
      case "tuple": {
        // The IR has no tuple: an array of every positional type (and the rest), each distinct type once.
        const members = [...shape.prefix, ...(shape.rest ? [shape.rest] : [])].map((use) => this.schemaOf(use));
        const distinct = new Map(members.map((member) => [JSON.stringify(member), member] as const));
        const items = [...distinct.values()];
        return { kind: "array", items: items.length === 1 ? items[0]! : { kind: "union", variants: items, nullable: false }, nullable };
      }
      case "enum":
        if (shape.base === "string") return shape.open ? { kind: "string", nullable } : { kind: "string", enum: shape.values.map(String), nullable };
        return shape.base === "integer" ? { kind: "integer", nullable } : { kind: "number", nullable };
      case "union": {
        const discriminator = shape.discriminator
          ? { property: shape.discriminator.property, mapping: Object.fromEntries(Object.entries(shape.discriminator.mapping).map(([tag, id]) => [tag, this.nameOf(id) ?? id])) }
          : undefined;
        return { kind: "union", variants: shape.variants.map((variant) => this.schemaOf(variant)), nullable, ...(discriminator ? { discriminator } : {}) };
      }
      case "scalar":
        return scalarNode(shape.scalar, nullable);
      case "alias": {
        // A component that is only a ref to another: v1 read the target and named the object after this component.
        const target = this.schemaOf(shape.target);
        const node = nullable && target.kind !== "any" && target.kind !== "ref" && !target.nullable ? ({ ...target, nullable: true } as Schema) : target;
        if (node.kind !== "object" || !name) return node;
        return this.stamped({ ...node, name }, name);
      }
    }
  }

  /** The discriminator tags a named object answers to, written onto its tag property and made required. */
  private stamped(object: ObjectSchema, name: string): ObjectSchema {
    const byProperty = this.stamps.get(name);
    if (!byProperty) return object;
    const properties = { ...object.properties };
    const required = [...object.required];
    for (const [property, tags] of byProperty) {
      const existing = properties[property];
      const declared = existing?.kind === "string" ? existing.enum ?? [] : [];
      properties[property] = { kind: "string", enum: [...new Set([...declared, ...tags])], nullable: false };
      if (!required.includes(property)) required.push(property);
    }
    return { ...object, properties, required };
  }
}

/**
 * The discriminated unions v1 stamped from: those it walked in the component table, the request
 * bodies and the success bodies, through the edges a legacy node renders (map values and typed
 * extra keys are not rendered, so a union under additionalProperties stamped nothing).
 */
function renderedUnions(graph: ApiGraph): TypeDecl[] {
  const seen = new Set<TypeId>();
  const out: TypeDecl[] = [];
  const stack: TypeId[] = [];
  const push = (use: Use | undefined): void => {
    if (use && "id" in use && !seen.has(use.id)) {
      seen.add(use.id);
      stack.push(use.id);
    }
  };
  for (const decl of graph.types.values()) if (decl.origin === "component") push({ id: decl.id, nullable: false, origin: decl.pointer });
  for (const node of graph.operations.values()) {
    if (node.body && node.body.chosen !== undefined) push(node.body.media[node.body.chosen]?.type);
    push(successUse(graph.responses.byId, graph.source.dialect, node.success));
  }
  while (stack.length) {
    const decl = graph.types.get(stack.pop()!);
    if (!decl) continue;
    const shape = decl.shape;
    if (shape.kind === "union") {
      out.push(decl);
      shape.variants.forEach(push);
    } else if (shape.kind === "object") {
      for (const field of shape.fields) push(field.type);
    } else if (shape.kind === "array") {
      push(shape.items);
    } else if (shape.kind === "tuple") {
      shape.prefix.forEach(push);
      push(shape.rest);
    } else if (shape.kind === "alias") {
      push(shape.target);
    }
  }
  // Graph order, so tags merge in a stable order.
  const order = new Map([...graph.types.keys()].map((id, index) => [id, index]));
  return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

/** A scalar as v1 typed it. An unresolved `$ref` stays `{ kind: "ref", name }`, as v1 printed it. */
function scalarNode(scalar: Scalar, nullable: boolean, use?: ScalarUse): Schema {
  switch (scalar.kind) {
    case "string":
      return { kind: "string", ...(scalar.format ? { format: scalar.format } : {}), nullable };
    case "binary":
      return { kind: "string", format: "binary", nullable };
    case "integer":
      return { kind: "integer", nullable };
    case "number":
      return { kind: "number", ...(scalar.format ? { format: scalar.format } : {}), nullable };
    case "boolean":
      return { kind: "boolean", nullable };
    case "literal":
      if (typeof scalar.value === "string") return { kind: "string", enum: [scalar.value], nullable };
      if (typeof scalar.value === "boolean") return { kind: "boolean", nullable };
      return Number.isInteger(scalar.value) ? { kind: "integer", nullable } : { kind: "number", nullable };
    case "unknown":
      if (scalar.reason?.startsWith(UNRESOLVED_REF)) {
        const ref = scalar.reason.slice(UNRESOLVED_REF.length + 1);
        return { kind: "ref", name: ref.split("/").at(-1) ?? ref, ...(nullable || use?.nullable ? { nullable: true } : {}) };
      }
      return { kind: "any" };
    default:
      return { kind: "any" };
  }
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  return value;
}

/* ------------------------------------------------------------------------
 * resolveForCompare
 * --------------------------------------------------------------------- */

/**
 * Ref-normal form for comparing two IRs: every named object becomes
 * `{ kind: "ref", name }` (keeping a nullable flag) and its definition goes to
 * `named`, once per distinct definition (a second, different definition under
 * one name is "<name>@2"). Required lists are sorted: they are sets. Keys
 * whose value is undefined are dropped. A cycle in either IR is always cut by a
 * ref node, so the walk ends.
 */
export function resolveForCompare(api: ApiIR): { api: ApiIR; named: Record<string, Schema>; inlined: number; collapsed: number } {
  const named: Record<string, Schema> = {};
  const definitions = new Map<string, string[]>();
  const memo = new WeakMap<object, Schema>();
  // A ref to a component that is not an object is the component's shape: v1 printed one wherever it had
  // already expanded the component once in the same tree, the graph wherever it cut a cycle. Both are
  // inlined here unless the component is being inlined already (a real cycle), and counted.
  const expanding: string[] = [];
  let inlined = 0;
  let collapsed = 0;
  const inline = (schema: Extract<Schema, { kind: "ref" }>): Schema | undefined => {
    const target = api.schemas[schema.name];
    if (!target || target.kind === "object" || target.kind === "ref" || expanding.includes(schema.name)) return undefined;
    expanding.push(schema.name);
    try {
      const shape = norm(target);
      inlined += 1;
      return schema.nullable && shape.kind !== "any" && shape.kind !== "ref" && !shape.nullable ? { ...shape, nullable: true } as Schema : shape;
    } finally {
      expanding.pop();
    }
  };
  const norm = (schema: Schema): Schema => {
    if (schema.kind === "ref") return normalize(schema);
    const cached = memo.get(schema);
    if (cached) return cached;
    const out = normalize(schema);
    memo.set(schema, out);
    return out;
  };
  const normalize = (schema: Schema): Schema => {
    switch (schema.kind) {
      case "object": {
        const definition: Schema = clean({
          kind: "object" as const,
          properties: Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, norm(value)])),
          descriptions: schema.descriptions && Object.keys(schema.descriptions).length ? schema.descriptions : undefined,
          required: [...new Set(schema.required)].sort(),
          additional: schema.additional,
          nullable: schema.name ? false : schema.nullable,
          discriminator: schema.discriminator,
        });
        if (!schema.name) return definition;
        const text = JSON.stringify(definition);
        const seen = definitions.get(schema.name) ?? [];
        let index = seen.indexOf(text);
        if (index < 0) {
          index = seen.length;
          seen.push(text);
          definitions.set(schema.name, seen);
          named[index === 0 ? schema.name : `${schema.name}@${index + 1}`] = definition;
        }
        return clean({ kind: "ref", name: index === 0 ? schema.name : `${schema.name}@${index + 1}`, nullable: schema.nullable || undefined });
      }
      case "array":
        return { kind: "array", items: norm(schema.items), nullable: schema.nullable };
      case "union": {
        // A union with an `any` arm reads as its other arms: v1 wrote union[X, any] for every allOf whose other
        // members only annotate or constrain X. Collapsed on both sides, and counted.
        const variants = schema.variants.map(norm);
        const typed = schema.discriminator ? variants : variants.filter((variant) => variant.kind !== "any");
        if (typed.length !== variants.length && typed.length > 0) {
          collapsed += 1;
          if (typed.length === 1) {
            const only = typed[0]!;
            return schema.nullable && only.kind !== "any" && only.kind !== "ref" && !only.nullable ? ({ ...only, nullable: true } as Schema) : only;
          }
          return clean({ kind: "union", variants: typed, nullable: schema.nullable });
        }
        return clean({ kind: "union", variants, nullable: schema.nullable, discriminator: schema.discriminator });
      }
      case "ref":
        return inline(schema) ?? clean({ kind: "ref", name: schema.name, nullable: schema.nullable || undefined });
      default:
        return clean({ ...schema });
    }
  };
  const params = (list: Param[]): Param[] => list.map((param) => clean({ ...param, schema: norm(param.schema) }) );
  // The component table first, so a name's first definition is the component's own.
  const schemas = Object.fromEntries(Object.entries(api.schemas).map(([key, value]) => [key, norm(value)]));
  const resources = api.resources.map((resource) => ({
    ...resource,
    operations: resource.operations.map((op) => clean({
      ...op,
      pathParams: params(op.pathParams),
      queryParams: params(op.queryParams),
      headerParams: params(op.headerParams),
      cookieParams: params(op.cookieParams),
      body: op.body ? norm(op.body) : undefined,
      success: norm(op.success),
      errorBodies: op.errorBodies ? Object.fromEntries(Object.entries(op.errorBodies).map(([key, value]) => [key, norm(value)])) : undefined,
      streamEvent: op.streamEvent ? norm(op.streamEvent) : undefined,
    })),
  }));
  const webhooks = api.webhooks ? { ...api.webhooks, events: api.webhooks.events.map((event) => clean({ ...event, body: norm(event.body) })) } : undefined;
  const out = clean({ ...api, resources, schemas, webhooks });
  const sorted = Object.fromEntries(Object.keys(named).sort().map((key) => [key, named[key]!]));
  return { api: out, named: sorted, inlined, collapsed };
}

/** A shallow copy without keys whose value is undefined. */
function clean<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) if (item !== undefined) out[key] = item;
  return out as T;
}
