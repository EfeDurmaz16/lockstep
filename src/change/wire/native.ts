/**
 * The native graph differ (design-pr8 2.2, cut X6). It reads two ApiGraphs through their indexes and
 * never the legacy IR. Families "always" run beside oasdiff (what oasdiff waives as open or does not
 * model: events and callbacks, parameter style and explode, an operation id changed on an unchanged
 * route, dispatch constants, the pagination scheme). Families "all" add the fallback for when oasdiff
 * did not run: operations, parameters, bodies, media types, statuses, response headers, security and
 * schemas. A fallback row carries the oasdiff rule it stands in for (rules.ts), so its level,
 * direction, effect and sentence are the model's.
 */
import type {
  GraphIndex,
  MediaBody,
  OperationNode,
  ParamDecl,
  ResponseDecl,
  Scalar,
  TypeDecl,
  TypeId,
  Use,
} from "../../graph/types.js";
import { isTypeRef } from "../../graph/types.js";
import { pathParams } from "../../match/route.js";
import type { JsonPointer } from "../../source/pointers.js";
import type { WireChange, WireLocation } from "../model.js";
import type { ModelRule } from "./model-table.js";
import { operationsByShape, oasdiffFingerprint, shapeOf } from "./resolve.js";
import { ALWAYS_FAMILIES, NATIVE_RULES, nativeRuleId, type NativeFamily } from "./rules.js";

type Dir = "request" | "response";

/** What a schema comparison found, relative to the decl it started from. */
interface Rel {
  what:
    | "property-removed"
    | "property-added"
    | "became-required"
    | "became-optional"
    | "type-changed"
    | "enum-added"
    | "enum-removed"
    | "nullable"
    | "not-nullable"
    | "max-length-decreased"
    | "max-length-increased"
    | "max-decreased"
    | "min-increased"
    | "default-changed"
    | "variant-added"
    | "variant-removed";
  /** Property path from the starting decl, oasdiff style ("items" for array items). */
  rel: string[];
  required?: boolean;
  keyword?: string;
  values: string[];
  owner?: { type: TypeId; path: string[] };
  side: "base" | "head";
  pointer: JsonPointer;
}

interface Fill {
  property?: string;
  status?: string;
  keyword?: string;
  values?: readonly string[];
  paramLocation?: string;
  paramName?: string;
  media?: string;
  header?: string;
  scheme?: string;
  event?: string;
  operationId?: readonly string[];
}

/** The arguments in hole order, by each hole's role. "value" holes take `values` in order. */
function fillArgs(rule: ModelRule, fill: Fill): string[] {
  // A template with fewer value holes than values ("decreased to %s") takes the last ones (the new value).
  const holes = rule.argRoles.filter((role) => role === "value").length;
  const values = fill.values && fill.values.length > holes ? fill.values.slice(fill.values.length - holes) : fill.values;
  let value = 0;
  let opId = 0;
  return rule.argRoles.map((role) => {
    switch (role) {
      case "property":
        return fill.property ?? "";
      case "status":
        return fill.status ?? "";
      case "keyword":
        return fill.keyword ?? "type";
      case "param-location":
        return fill.paramLocation ?? "";
      case "param-name":
        return fill.paramName ?? "";
      case "media":
        return fill.media ?? "";
      case "header":
        return fill.header ?? "";
      case "scheme":
        return fill.scheme ?? "";
      case "event":
        return fill.event ?? "";
      case "operation-id":
        return fill.operationId?.[opId++] ?? "";
      default:
        return values?.[value++] ?? "";
    }
  });
}

function sentence(rule: ModelRule, args: readonly string[]): string {
  let index = 0;
  return rule.message.replace(/%[sv]/g, () => `\`${args[index++] ?? ""}\``);
}

function typeLabel(index: GraphIndex, use: Use | undefined): string {
  if (!use) return "none";
  const resolved = index.resolve(use);
  if (resolved.scalar) return scalarLabel(resolved.scalar);
  const decl = resolved.decl;
  if (!decl) return "unknown";
  switch (decl.shape.kind) {
    case "object":
    case "map":
      return "object";
    case "array":
    case "tuple":
      return "array";
    case "enum":
      return decl.shape.base;
    case "union":
      return decl.shape.mode;
    case "scalar":
      return scalarLabel(decl.shape.scalar);
    default:
      return decl.shape.kind;
  }
}

function scalarLabel(scalar: Scalar): string {
  switch (scalar.kind) {
    case "literal":
      return typeof scalar.value === "number" ? "number" : typeof scalar.value === "boolean" ? "boolean" : "string";
    case "binary":
      return "string";
    default:
      return scalar.kind;
  }
}

function formatOf(index: GraphIndex, use: Use | undefined): string | undefined {
  if (!use) return undefined;
  const scalar = index.resolve(use).scalar;
  if (!scalar) return undefined;
  if (scalar.kind === "string" || scalar.kind === "number") return scalar.format;
  if (scalar.kind === "integer") return scalar.format === "unspecified" ? undefined : scalar.format;
  return undefined;
}

function enumValues(decl: TypeDecl | undefined): readonly (string | number)[] | undefined {
  return decl?.shape.kind === "enum" ? decl.shape.values : undefined;
}

function maxLengthOf(index: GraphIndex, use: Use): number | undefined {
  const scalar = index.resolve(use).scalar;
  return scalar?.kind === "string" ? scalar.constraints?.maxLength : undefined;
}

function boundsOf(index: GraphIndex, use: Use): { max?: number; min?: number } {
  const scalar = index.resolve(use).scalar;
  if (scalar?.kind !== "integer" && scalar?.kind !== "number") return {};
  return { max: scalar.constraints?.maximum, min: scalar.constraints?.minimum };
}

function defaultOf(use: Use): string | undefined {
  return !isTypeRef(use) && use.default !== undefined ? JSON.stringify(use.default) : undefined;
}

function variantLabel(index: GraphIndex, use: Use): string {
  if (isTypeRef(use)) {
    const decl = index.resolve(use).decl;
    return decl?.origin === "component" ? `#/components/schemas/${decl.hint.authored ?? decl.id.slice(2)}` : typeLabel(index, use);
  }
  return scalarLabel(use.scalar);
}

/**
 * Compares two schema uses. Rows are relative to where the comparison started, so one comparison of
 * a shared pair of decls is reused by every operation that reaches it.
 */
class SchemaDiff {
  private readonly memo = new Map<string, Rel[]>();
  private readonly active = new Set<string>();
  constructor(
    private readonly base: GraphIndex,
    private readonly head: GraphIndex,
  ) {}

  uses(b: Use | undefined, h: Use | undefined, dir: Dir): Rel[] {
    if (!b || !h) return [];
    const out: Rel[] = [];
    const bRes = this.base.resolve(b);
    const hRes = this.head.resolve(h);
    const bType = typeLabel(this.base, b);
    const hType = typeLabel(this.head, h);
    const headPointer = hRes.decl?.pointer ?? (isTypeRef(h) ? h.origin : h.origin);
    if (bType !== hType) {
      out.push({ what: "type-changed", rel: [], keyword: "type", values: [bType, hType], side: "head", pointer: headPointer });
      return out;
    }
    const bFormat = formatOf(this.base, b);
    const hFormat = formatOf(this.head, h);
    if (bFormat !== hFormat && (bFormat || hFormat)) out.push({ what: "type-changed", rel: [], keyword: "format", values: [bFormat ?? "none", hFormat ?? "none"], side: "head", pointer: headPointer });
    if (bRes.nullable !== hRes.nullable) out.push({ what: hRes.nullable ? "nullable" : "not-nullable", rel: [], values: [], side: "head", pointer: headPointer });
    const bMax = maxLengthOf(this.base, b);
    const hMax = maxLengthOf(this.head, h);
    if (bMax !== hMax && hMax !== undefined && (bMax === undefined || hMax < bMax)) out.push({ what: "max-length-decreased", rel: [], values: [String(bMax ?? "none"), String(hMax)], side: "head", pointer: headPointer });
    else if (bMax !== hMax && bMax !== undefined && (hMax === undefined || hMax > bMax)) out.push({ what: "max-length-increased", rel: [], values: [String(bMax), String(hMax ?? "none")], side: "head", pointer: headPointer });
    const bBounds = boundsOf(this.base, b);
    const hBounds = boundsOf(this.head, h);
    if (hBounds.max !== undefined && (bBounds.max === undefined || hBounds.max < bBounds.max)) out.push({ what: "max-decreased", rel: [], values: [String(bBounds.max ?? "none"), String(hBounds.max)], side: "head", pointer: headPointer });
    if (hBounds.min !== undefined && (bBounds.min === undefined || hBounds.min > bBounds.min)) out.push({ what: "min-increased", rel: [], values: [String(bBounds.min ?? "none"), String(hBounds.min)], side: "head", pointer: headPointer });
    const bDefault = defaultOf(b);
    const hDefault = defaultOf(h);
    if (bDefault !== hDefault && bDefault !== undefined && hDefault !== undefined) out.push({ what: "default-changed", rel: [], values: [bDefault, hDefault], side: "head", pointer: headPointer });
    if (bRes.decl && hRes.decl) out.push(...this.decls(bRes.decl, hRes.decl, dir));
    return out;
  }

  private decls(b: TypeDecl, h: TypeDecl, dir: Dir): Rel[] {
    const key = `${b.id}|${h.id}|${dir}`;
    const done = this.memo.get(key);
    if (done) return done;
    if (this.active.has(key)) return [];
    this.active.add(key);
    const out: Rel[] = [];
    const bs = b.shape;
    const hs = h.shape;
    const own = (rel: Omit<Rel, "owner">, decl: TypeDecl, path: string[]): Rel => ({ ...rel, owner: { type: decl.id, path } });
    if (bs.kind === "object" && hs.kind === "object") {
      const bFields = new Map(bs.fields.map((field) => [field.wire, field]));
      const hFields = new Map(hs.fields.map((field) => [field.wire, field]));
      for (const [name, field] of bFields) {
        const other = hFields.get(name);
        if (!other) {
          out.push(own({ what: "property-removed", rel: [name], required: field.required, values: [], side: "base", pointer: field.pointer }, b, [name]));
          continue;
        }
        if (field.required !== other.required) out.push(own({ what: other.required ? "became-required" : "became-optional", rel: [name], values: [], side: "head", pointer: other.pointer }, h, [name]));
        for (const row of this.uses(field.type, other.type, dir)) out.push({ ...row, rel: [name, ...row.rel], owner: row.owner ?? { type: h.id, path: [name, ...row.rel] } });
      }
      for (const [name, field] of hFields) {
        if (bFields.has(name)) continue;
        out.push(own({ what: "property-added", rel: [name], required: field.required, values: [], side: "head", pointer: field.pointer }, h, [name]));
      }
    } else if (bs.kind === "array" && hs.kind === "array") {
      for (const row of this.uses(bs.items, hs.items, dir)) out.push({ ...row, rel: ["items", ...row.rel], owner: row.owner ?? { type: h.id, path: ["items", ...row.rel] } });
    } else if (bs.kind === "map" && hs.kind === "map") {
      for (const row of this.uses(bs.values, hs.values, dir)) out.push({ ...row, rel: ["additionalProperties", ...row.rel], owner: row.owner ?? { type: h.id, path: ["additionalProperties", ...row.rel] } });
    } else if (bs.kind === "enum" && hs.kind === "enum") {
      const bValues = new Set(enumValues(b)!.map(String));
      const hValues = new Set(enumValues(h)!.map(String));
      for (const value of hValues) if (!bValues.has(value)) out.push(own({ what: "enum-added", rel: [], values: [value], side: "head", pointer: h.pointer }, h, []));
      for (const value of bValues) if (!hValues.has(value)) out.push(own({ what: "enum-removed", rel: [], values: [value], side: "base", pointer: b.pointer }, b, []));
    } else if (bs.kind === "union" && hs.kind === "union") {
      const bLabels = new Set(bs.variants.map((variant) => variantLabel(this.base, variant)));
      const hLabels = new Set(hs.variants.map((variant) => variantLabel(this.head, variant)));
      for (const label of hLabels) if (!bLabels.has(label)) out.push(own({ what: "variant-added", rel: [], values: [label], side: "head", pointer: h.pointer }, h, []));
      for (const label of bLabels) if (!hLabels.has(label)) out.push(own({ what: "variant-removed", rel: [], values: [label], side: "base", pointer: b.pointer }, b, []));
    }
    this.active.delete(key);
    this.memo.set(key, out);
    return out;
  }
}

/** The oasdiff rule a schema row stands for, by direction and whether it sits at the body root. */
function schemaTwin(rel: Rel, dir: Dir): string | undefined {
  const root = rel.rel.length === 0;
  if (dir === "request") {
    switch (rel.what) {
      case "property-removed":
        return "request-property-removed";
      case "property-added":
        return rel.required ? "new-required-request-property" : "new-optional-request-property";
      case "became-required":
        return "request-property-became-required";
      case "became-optional":
        return "request-property-became-optional";
      case "type-changed":
        return root ? "request-body-type-changed" : "request-property-type-changed";
      case "enum-added":
        return root ? "request-body-enum-value-added" : "request-property-enum-value-added";
      case "enum-removed":
        return root ? "request-body-enum-value-removed" : "request-property-enum-value-removed";
      case "nullable":
        return root ? "request-body-became-nullable" : "request-property-became-nullable";
      case "not-nullable":
        return root ? "request-body-became-not-nullable" : "request-property-became-not-nullable";
      case "max-length-decreased":
        return root ? undefined : "request-property-max-length-decreased";
      case "max-length-increased":
        return root ? undefined : "request-property-max-length-increased";
      case "max-decreased":
        return root ? undefined : "request-property-max-decreased";
      case "min-increased":
        return root ? undefined : "request-property-min-increased";
      case "default-changed":
        return root ? undefined : "request-property-default-value-changed";
      case "variant-added":
        return root ? "request-body-one-of-added" : "request-property-one-of-added";
      case "variant-removed":
        return root ? "request-body-one-of-removed" : "request-property-one-of-removed";
    }
  }
  switch (rel.what) {
    case "property-removed":
      return rel.required ? "response-required-property-removed" : "response-optional-property-removed";
    case "property-added":
      return rel.required ? "response-required-property-added" : "response-optional-property-added";
    case "became-required":
      return "response-property-became-required";
    case "became-optional":
      return "response-property-became-optional";
    case "type-changed":
      return root ? "response-body-type-changed" : "response-property-type-changed";
    case "enum-added":
      return root ? undefined : "response-property-enum-value-added";
    case "enum-removed":
      return root ? undefined : "response-property-enum-value-removed";
    case "nullable":
      return root ? "response-body-became-nullable" : "response-property-became-nullable";
    case "not-nullable":
      return root ? "response-body-became-not-nullable" : "response-property-became-not-nullable";
    case "default-changed":
      return root ? undefined : "response-property-default-value-changed";
    case "variant-added":
      return root ? "response-body-one-of-added" : "response-property-one-of-added";
    case "variant-removed":
      return root ? "response-body-one-of-removed" : "response-property-one-of-removed";
    default:
      return undefined;
  }
}

/** The own event rule a schema row in an event payload stands for. */
function eventRule(rel: Rel): string | undefined {
  switch (rel.what) {
    case "property-removed":
      return "lockstep/event.property-removed";
    case "property-added":
      return "lockstep/event.property-added";
    case "became-optional":
      return "lockstep/event.property-became-optional";
    case "type-changed":
      return "lockstep/event.property-type-changed";
    case "enum-added":
      return "lockstep/event.enum-value-added";
    case "enum-removed":
      return "lockstep/event.enum-value-removed";
    default:
      return undefined;
  }
}

class Emitter {
  readonly rows: WireChange[] = [];
  constructor(private readonly all: boolean) {}

  emit(ruleId: string, fill: Fill, where: { op?: OperationNode; baseOp?: OperationNode; location: WireLocation; at?: WireChange["at"]; owner?: WireChange["owner"] }): void {
    const rule = NATIVE_RULES.get(ruleId);
    if (!rule) return;
    const family = ruleId.slice("lockstep/".length).split(".")[0] as NativeFamily;
    if (!this.all && !ALWAYS_FAMILIES.has(family)) return;
    const args = fillArgs(rule, fill);
    const op = where.op ?? where.baseOp;
    const before = where.baseOp?.operationId?.value;
    const after = where.op?.operationId?.value;
    this.rows.push({
      rule: ruleId,
      level: rule.level,
      direction: rule.direction,
      effect: rule.effect,
      ...(op ? { operationKey: op.key } : {}),
      ...(before !== undefined || after !== undefined ? { operationId: { ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) } } : {}),
      location: where.location,
      args,
      argsRecovered: true,
      text: sentence(rule, args),
      ...(where.owner ? { owner: where.owner } : {}),
      ...(where.at ? { at: where.at } : {}),
      fingerprint: oasdiffFingerprint(ruleId, op?.route.method, op?.route.path, args),
      source: "native",
    });
  }
}

function chosen(media: readonly MediaBody[], index?: number): MediaBody | undefined {
  return (index !== undefined ? media[index] : undefined) ?? media.find((row) => row.kind === "json") ?? media[0];
}

function responsesByStatus(index: GraphIndex, op: OperationNode): Map<string, ResponseDecl> {
  const out = new Map<string, ResponseDecl>();
  for (const use of op.responses) {
    try {
      out.set(String(use.status), index.response(use.response));
    } catch {
      // a response id the table does not hold: nothing to compare
    }
  }
  return out;
}

function isSuccess(status: string): boolean {
  return /^2/.test(status);
}

function paginationLabel(op: OperationNode | undefined): string {
  return op?.pagination?.value.scheme.kind ?? "none";
}

function schemeNames(op: OperationNode): Set<string> {
  const out = new Set<string>();
  for (const requirement of op.auth.requirements) for (const scheme of requirement.schemes) out.add(scheme.scheme);
  return out;
}

/** A path parameter is keyed by its hole's position in the route (a renamed hole is not a wire change); others by name. */
function paramKey(op: OperationNode, param: ParamDecl): string {
  if (param.in === "path") {
    const position = pathParams(op.route.path).indexOf(param.wire);
    if (position >= 0) return `path:#${position}`;
  }
  return `${param.in}:${param.in === "header" ? param.wire.toLowerCase() : param.wire}`;
}

export function nativeWire(base: GraphIndex, head: GraphIndex, families: "always" | "all"): WireChange[] {
  const all = families === "all";
  const out = new Emitter(all);
  const schema = new SchemaDiff(base, head);
  const headShapes = operationsByShape(head);
  const seenHead = new Set<string>();

  const schemaRows = (rows: readonly Rel[], dir: Dir, op: OperationNode, baseOp: OperationNode, status: string | undefined, media: string | undefined) => {
    for (const rel of rows) {
      const twin = schemaTwin(rel, dir);
      if (!twin) continue;
      const property = rel.rel.join("/");
      const location: WireLocation = dir === "request" ? { in: "body", path: rel.rel, ...(media ? { media } : {}) } : { in: "response", status: status ?? "", path: rel.rel, ...(media ? { media } : {}) };
      out.emit(nativeRuleId("schema", twin), { property, status, keyword: rel.keyword, values: rel.values }, {
        op,
        baseOp,
        location,
        ...(rel.owner ? { owner: rel.owner } : {}),
        at: { side: rel.side, pointer: rel.pointer },
      });
    }
  };

  for (const baseOp of base.graph.operations.values()) {
    const shape = shapeOf(baseOp.route.method, baseOp.route.path);
    const candidates = headShapes.get(shape) ?? [];
    const op = candidates.length > 1 ? (candidates.find((row) => row.operationId?.value === baseOp.operationId?.value) ?? candidates[0]) : candidates[0];
    if (!op) {
      out.emit(nativeRuleId("operation", "api-path-removed-without-deprecation"), {}, { baseOp, location: { in: "operation" }, at: { side: "base", pointer: baseOp.pointer } });
      continue;
    }
    seenHead.add(op.key);
    const at = { side: "head" as const, pointer: op.pointer };

    // Always: operation id changed on an unchanged route.
    const beforeId = baseOp.operationId?.value;
    const afterId = op.operationId?.value;
    if (beforeId && afterId && beforeId !== afterId) out.emit("lockstep/operation-id.changed", { operationId: [beforeId, afterId] }, { op, baseOp, location: { in: "operation" }, at });
    if (all && op.deprecated && !baseOp.deprecated) out.emit(nativeRuleId("operation", "endpoint-deprecated"), {}, { op, baseOp, location: { in: "operation" }, at });

    // Always: dispatch constants.
    for (const where of ["query", "headers"] as const) {
      const bConst = baseOp.dispatch?.[where] ?? {};
      const hConst = op.dispatch?.[where] ?? {};
      for (const name of new Set([...Object.keys(bConst), ...Object.keys(hConst)])) {
        if (bConst[name] === hConst[name]) continue;
        out.emit("lockstep/dispatch.constant-changed", { paramLocation: where === "headers" ? "header" : "query", paramName: name, values: [bConst[name] ?? "none", hConst[name] ?? "none"] }, { op, baseOp, location: { in: "operation" }, at });
      }
    }

    // Always: pagination scheme.
    if (paginationLabel(baseOp) !== paginationLabel(op)) out.emit("lockstep/pagination.scheme-changed", { values: [paginationLabel(baseOp), paginationLabel(op)] }, { op, baseOp, location: { in: "operation" }, at });

    // Parameters.
    const bParams = new Map(baseOp.params.map((param) => [paramKey(baseOp, param), param]));
    const hParams = new Map(op.params.map((param) => [paramKey(op, param), param]));
    for (const [key, param] of bParams) {
      const other = hParams.get(key);
      const location: WireLocation = { in: "param", where: param.in, name: param.wire };
      const fill = { paramLocation: param.in, paramName: param.wire };
      if (!other) {
        out.emit(nativeRuleId("param", "request-parameter-removed"), fill, { op, baseOp, location, at: { side: "base", pointer: param.pointer } });
        continue;
      }
      const pAt = { side: "head" as const, pointer: other.pointer };
      if (param.style.style !== other.style.style || param.style.explode !== other.style.explode) {
        const label = (decl: ParamDecl) => `${decl.style.style}${decl.style.explode ? " exploded" : ""}`;
        out.emit("lockstep/style.param-style-changed", { ...fill, values: [label(param), label(other)] }, { op, baseOp, location, at: pAt });
      }
      if (param.required !== other.required) out.emit(nativeRuleId("param", other.required ? "request-parameter-became-required" : "request-parameter-became-optional"), fill, { op, baseOp, location, at: pAt });
      for (const rel of schema.uses(param.type, other.type, "request")) {
        if (rel.rel.length) continue;
        const twin =
          rel.what === "type-changed"
            ? "request-parameter-type-changed"
            : rel.what === "enum-added"
              ? "request-parameter-enum-value-added"
              : rel.what === "enum-removed"
                ? "request-parameter-enum-value-removed"
                : rel.what === "max-length-decreased"
                  ? "request-parameter-max-length-decreased"
                  : rel.what === "max-length-increased"
                    ? "request-parameter-max-length-increased"
                    : rel.what === "max-decreased"
                    ? "request-parameter-max-decreased"
                    : rel.what === "min-increased"
                    ? "request-parameter-min-increased"
                    : rel.what === "default-changed"
                      ? "request-parameter-default-value-changed"
                      : undefined;
        if (twin) out.emit(nativeRuleId("param", twin), { ...fill, keyword: rel.keyword, values: rel.values }, { op, baseOp, location, at: pAt });
      }
      const bDefault = param.default !== undefined ? JSON.stringify(param.default) : undefined;
      const hDefault = other.default !== undefined ? JSON.stringify(other.default) : undefined;
      if (bDefault !== undefined && hDefault !== undefined && bDefault !== hDefault) out.emit(nativeRuleId("param", "request-parameter-default-value-changed"), { ...fill, values: [bDefault, hDefault] }, { op, baseOp, location, at: pAt });
    }
    for (const [key, param] of hParams) {
      if (bParams.has(key)) continue;
      out.emit(nativeRuleId("param", param.required ? "new-required-request-parameter" : "new-optional-request-parameter"), { paramLocation: param.in, paramName: param.wire }, {
        op,
        baseOp,
        location: { in: "param", where: param.in, name: param.wire },
        at: { side: "head", pointer: param.pointer },
      });
    }

    // Request body.
    if (baseOp.body && !op.body) out.emit(nativeRuleId("body", "request-body-removed"), {}, { op, baseOp, location: { in: "body", path: [] }, at });
    else if (!baseOp.body && op.body) out.emit(nativeRuleId("body", op.body.required ? "request-body-added-required" : "request-body-added-optional"), {}, { op, baseOp, location: { in: "body", path: [] }, at });
    else if (baseOp.body && op.body) {
      if (baseOp.body.required !== op.body.required) out.emit(nativeRuleId("body", op.body.required ? "request-body-became-required" : "request-body-became-optional"), {}, { op, baseOp, location: { in: "body", path: [] }, at });
      const bMedia = new Set(baseOp.body.media.map((row) => row.mediaType));
      const hMedia = new Set(op.body.media.map((row) => row.mediaType));
      for (const media of bMedia) if (!hMedia.has(media)) out.emit(nativeRuleId("media", "request-body-media-type-removed"), { media }, { op, baseOp, location: { in: "body", path: [], media }, at });
      for (const media of hMedia) if (!bMedia.has(media)) out.emit(nativeRuleId("media", "request-body-media-type-added"), { media }, { op, baseOp, location: { in: "body", path: [], media }, at });
      const bBody = chosen(baseOp.body.media, baseOp.body.chosen);
      const hBody = chosen(op.body.media, op.body.chosen);
      if (bBody && hBody) schemaRows(schema.uses(bBody.type, hBody.type, "request"), "request", op, baseOp, undefined, hBody.mediaType);
    }

    // Responses.
    const bResponses = responsesByStatus(base, baseOp);
    const hResponses = responsesByStatus(head, op);
    for (const [status, response] of bResponses) {
      const other = hResponses.get(status);
      if (!other) {
        out.emit(nativeRuleId("response", isSuccess(status) ? "response-success-status-removed" : "response-non-success-status-removed"), { status }, { op, baseOp, location: { in: "response", status, path: [] }, at: { side: "base", pointer: response.pointer } });
        continue;
      }
      const rAt = { side: "head" as const, pointer: other.pointer };
      const bMedia = new Set(response.content.map((row) => row.mediaType));
      const hMedia = new Set(other.content.map((row) => row.mediaType));
      for (const media of bMedia) if (!hMedia.has(media)) out.emit(nativeRuleId("media", "response-media-type-removed"), { media, status }, { op, baseOp, location: { in: "response", status, path: [], media }, at: rAt });
      for (const media of hMedia) if (!bMedia.has(media)) out.emit(nativeRuleId("media", "response-media-type-added"), { media, status }, { op, baseOp, location: { in: "response", status, path: [], media }, at: rAt });
      const bHeaders = new Map(response.headers.map((row) => [row.wire.toLowerCase(), row]));
      const hHeaders = new Map(other.headers.map((row) => [row.wire.toLowerCase(), row]));
      for (const [name, header] of bHeaders) {
        if (hHeaders.has(name)) continue;
        out.emit(nativeRuleId("header", header.required ? "required-response-header-removed" : "optional-response-header-removed"), { header: header.wire, status }, { op, baseOp, location: { in: "response-header", status, name: header.wire }, at: rAt });
      }
      for (const [name, header] of hHeaders) {
        if (bHeaders.has(name)) continue;
        out.emit(nativeRuleId("header", "response-header-added"), { header: header.wire, status }, { op, baseOp, location: { in: "response-header", status, name: header.wire }, at: { side: "head", pointer: header.pointer } });
      }
      const bBody = chosen(response.content);
      const hBody = chosen(other.content);
      if (bBody && hBody) schemaRows(schema.uses(bBody.type, hBody.type, "response"), "response", op, baseOp, status, hBody.mediaType);
    }
    for (const [status, response] of hResponses) {
      if (bResponses.has(status)) continue;
      out.emit(nativeRuleId("response", isSuccess(status) ? "response-success-status-added" : "response-non-success-status-added"), { status }, { op, baseOp, location: { in: "response", status, path: [] }, at: { side: "head", pointer: response.pointer } });
    }

    // Security.
    const bSchemes = schemeNames(baseOp);
    const hSchemes = schemeNames(op);
    for (const scheme of hSchemes) if (!bSchemes.has(scheme)) out.emit(nativeRuleId("security", "api-security-added"), { scheme }, { op, baseOp, location: { in: "security", scheme }, at });
    for (const scheme of bSchemes) if (!hSchemes.has(scheme)) out.emit(nativeRuleId("security", "api-security-removed"), { scheme }, { op, baseOp, location: { in: "security", scheme }, at });
  }
  for (const op of head.graph.operations.values()) {
    if (seenHead.has(op.key)) continue;
    out.emit(nativeRuleId("operation", "endpoint-added"), {}, { op, location: { in: "operation" }, at: { side: "head", pointer: op.pointer } });
  }

  // Always: events and callbacks.
  const eventKey = (delivery: { source: string; name: string }) => `${delivery.source}:${delivery.name}`;
  const bEvents = new Map(base.graph.events.deliveries.map((delivery) => [eventKey(delivery), delivery]));
  const hEvents = new Map(head.graph.events.deliveries.map((delivery) => [eventKey(delivery), delivery]));
  for (const [key, delivery] of bEvents) {
    const other = hEvents.get(key);
    const location: WireLocation = { in: "event", name: delivery.name };
    if (!other) {
      out.emit("lockstep/event.event-removed", { event: delivery.name }, { location, at: { side: "base", pointer: delivery.pointer } });
      continue;
    }
    for (const rel of schema.uses(delivery.body, other.body, "response")) {
      const rule = eventRule(rel);
      if (!rule) continue;
      out.emit(rule, { event: delivery.name, property: rel.rel.join("/"), keyword: rel.keyword, values: rel.values }, { location, ...(rel.owner ? { owner: rel.owner } : {}), at: { side: rel.side, pointer: rel.pointer } });
    }
  }
  for (const [key, delivery] of hEvents) {
    if (bEvents.has(key)) continue;
    out.emit("lockstep/event.event-added", { event: delivery.name }, { location: { in: "event", name: delivery.name }, at: { side: "head", pointer: delivery.pointer } });
  }
  return out.rows;
}
