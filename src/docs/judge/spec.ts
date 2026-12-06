// The spec judge (design PR 9 section 4.5, stage E1). Each wire call in an API block becomes a WireRequest with
// its holes filled by a value the contract accepts and is judged by PR 5's request judge (through target.ts,
// nothing is sent); the PR 5 codes become the v1 docs kinds (pr5-kinds.ts). Three things PR 5 does not judge
// the way a docs page needs are written here over the spec:
//   - a request body is read closed-world: an object that declares properties and no additionalProperties is
//     closed, so a renamed field in an example is unknown-field (PR 5 reads an unset additionalProperties as
//     open, which is right for a server and blind for a docs typo). The walk also gives the dotted path.
//   - unknown-response-field for a response sample against the success schema, open objects honored.
//   - the parameter rows of the page (ParamDoc): unknown-param, unknown-field, unknown-response-field and
//     required-mismatch.
// Raw schema nodes come from the PR 5 contract (SchemaHandle.node and deref): the graph folds an unset
// additionalProperties and `additionalProperties: true` into one "open", and the docs rule needs them apart.
import type { Evidence, Severity } from "../../findings/types.js";
import type { OperationNode } from "../../graph/types.js";
import { operationKey, type OperationKey } from "../../match/key.js";
import type { SpecView } from "../../read/spec-view.js";
import type { JsonValue } from "../../source/json.js";
import type { ArtifactClaim, ClaimAspect } from "../../triangulate/claims.js";
import type { DocBlock, DocValue, ExampleGroup, ParamDoc, ResponseSample, SdkCall, WireCall } from "../types.js";
import { classifyHost } from "../hosts.js";
import { readsValue } from "../lower/reads.js";
import { wordInIdSlot } from "../bind.js";
import type { DocsModel } from "../types.js";
import { docsKindOf } from "./pr5-kinds.js";
import { assembleWireRequest, docsContractOf, judgeWireRequest, openDocsContract } from "./target.js";
import { cleanDocPath, isDocPlaceholder, isValuePlaceholder, levenshtein, nearestName } from "../names.js";
import { blockEvidence, docsClaim, groupOf, outsideReason } from "./common.js";
import { sdkMayName } from "./sdk-text.js";
import type { DocsIssue, Judge, JudgeInput, NotJudgedReason, Observation, OpenedSpec } from "./types.js";

/** The PR 5 contract of one spec file, as target.ts opens it. */
export type DocsContract = ReturnType<typeof openDocsContract>;
type RawNode = Readonly<Record<string, unknown>>;
type Deref = (node: unknown) => RawNode;

/** The hole a value is, when the whole value is one; literal placeholders count as holes. */
function isHoleValue(value: DocValue): boolean {
  return value.t === "hole" || (value.t === "lit" && isValuePlaceholder(value.v));
}

function docValueText(value: DocValue): string | undefined {
  if (value.t === "lit") return value.v === null ? "null" : String(value.v);
  return undefined;
}

/* ------------------------------------------------------------------------------------------------------------
 * Raw schema reading (closed-world for docs).
 * ---------------------------------------------------------------------------------------------------------- */

interface ObjectView {
  properties: Map<string, RawNode>;
  required: string[];
  /** False when nothing is declared or additionalProperties / patternProperties is declared: any key is allowed. */
  closed: boolean;
}

function isObject(value: unknown): value is RawNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function variantsOf(node: RawNode, deref: Deref): RawNode[] {
  const out: RawNode[] = [];
  for (const key of ["oneOf", "anyOf"] as const) {
    const list = node[key];
    if (Array.isArray(list)) for (const item of list) out.push(deref(item));
  }
  return out;
}

/** False when the value holds a string at a property the view pins to one other value (an enum of one, or a const). */
function tagsMatch(view: ObjectView, value: Readonly<Record<string, unknown>>, deref: Deref): boolean {
  for (const [name, child] of view.properties) {
    const given = value[name];
    if (typeof given !== "string") continue;
    const allowed = enumValues(child, deref);
    if (allowed?.length === 1 && allowed[0] !== given) return false;
  }
  return true;
}

function objectView(node: RawNode | undefined, deref: Deref, value?: Readonly<Record<string, unknown>>, depth = 0): ObjectView | undefined {
  if (!node || depth > 8) return undefined;
  const properties = new Map<string, RawNode>();
  const required = new Set<string>();
  let declaredOpen = node.additionalProperties !== undefined && node.additionalProperties !== false;
  if (node.patternProperties !== undefined || node.unevaluatedProperties === true) declaredOpen = true;
  let sawObject = false;
  if (isObject(node.properties)) {
    sawObject = true;
    for (const [name, child] of Object.entries(node.properties)) properties.set(name, deref(child));
  }
  if (Array.isArray(node.required)) for (const name of node.required) if (typeof name === "string") required.add(name);
  if (Array.isArray(node.allOf)) {
    for (const part of node.allOf) {
      const view = objectView(deref(part), deref, value, depth + 1);
      if (!view) continue;
      sawObject = true;
      for (const [name, child] of view.properties) if (!properties.has(name)) properties.set(name, child);
      for (const name of view.required) required.add(name);
      if (!view.closed && view.properties.size === 0) continue;
      if (!view.closed) declaredOpen = true;
    }
  }
  const variants = variantsOf(node, deref);
  if (variants.length) {
    const discriminator = isObject(node.discriminator) ? node.discriminator : undefined;
    const tagName = typeof discriminator?.propertyName === "string" ? discriminator.propertyName : undefined;
    const mapping = isObject(discriminator?.mapping) ? discriminator.mapping : undefined;
    const tag = tagName && value ? value[tagName] : undefined;
    const target = typeof tag === "string" && mapping && typeof mapping[tag] === "string" ? deref({ $ref: mapping[tag] }) : undefined;
    let views = (target ? [target] : variants).map((variant) => objectView(variant, deref, value, depth + 1)).filter((view): view is ObjectView => Boolean(view));
    // With no discriminator mapping, the variants whose single-valued tags ("type": enum [image_url]) the value
    // carries are the ones it means; when none match, every variant stays.
    if (!target && value && views.length > 1) {
      const matching = views.filter((view) => tagsMatch(view, value, deref));
      if (matching.length) views = matching;
    }
    if (views.length) {
      sawObject = true;
      // A property several variants declare differently accepts what any of them accepts.
      const merged = new Map<string, RawNode[]>();
      for (const view of views) for (const [name, child] of view.properties) merged.set(name, [...(merged.get(name) ?? []).filter((node) => node !== child), child]);
      for (const [name, nodes] of merged) if (!properties.has(name)) properties.set(name, nodes.length === 1 ? nodes[0]! : { oneOf: nodes });
      const common = views[0]!.required.filter((name) => views.every((view) => view.required.includes(name)));
      for (const name of common) required.add(name);
      if (!views.every((view) => view.closed)) declaredOpen = true;
    }
  }
  if (!sawObject) return undefined;
  return { properties, required: [...required], closed: properties.size > 0 && !declaredOpen };
}

type JsonKind = "string" | "number" | "integer" | "boolean" | "array" | "object" | "null";

function jsonKind(value: unknown): JsonKind {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "object") return "object";
  return "string";
}

/** The JSON kinds a schema accepts, or undefined when it accepts anything. */
function acceptedKinds(node: RawNode | undefined, deref: Deref, depth = 0): Set<JsonKind> | undefined {
  if (!node || depth > 6) return undefined;
  const out = new Set<JsonKind>(node.nullable === true ? ["null"] : []);
  const type = node.type;
  const types = typeof type === "string" ? [type] : Array.isArray(type) ? type.filter((item): item is string => typeof item === "string") : [];
  if (types.length) {
    for (const item of types) {
      if (item === "number") out.add("integer");
      out.add(item as JsonKind);
    }
    return out;
  }
  const variants = variantsOf(node, deref);
  if (variants.length) {
    for (const variant of variants) {
      const kinds = acceptedKinds(variant, deref, depth + 1);
      if (!kinds) return undefined;
      for (const kind of kinds) out.add(kind);
    }
    return out;
  }
  if (Array.isArray(node.allOf)) {
    for (const part of node.allOf) {
      const kinds = acceptedKinds(deref(part), deref, depth + 1);
      if (kinds) return kinds;
    }
  }
  if (isObject(node.properties)) return new Set(["object", ...out]);
  return undefined;
}

/** Allowed string values, or undefined when the schema admits any string. */
function enumValues(node: RawNode | undefined, deref: Deref, depth = 0): string[] | undefined {
  if (!node || depth > 6) return undefined;
  if (Array.isArray(node.enum)) {
    const values = node.enum.filter((item): item is string => typeof item === "string");
    return values.length ? values : undefined;
  }
  if (typeof node.const === "string") return [node.const];
  const variants = variantsOf(node, deref);
  if (!variants.length) return undefined;
  const out: string[] = [];
  let stringVariants = 0;
  for (const variant of variants) {
    const kinds = acceptedKinds(variant, deref, depth + 1);
    if (kinds && !kinds.has("string")) continue;
    stringVariants += 1;
    const values = enumValues(variant, deref, depth + 1);
    if (!values) return undefined;
    out.push(...values);
  }
  return stringVariants ? out : undefined;
}

function itemsOf(node: RawNode | undefined, deref: Deref, depth = 0): RawNode | undefined {
  if (!node || depth > 6) return undefined;
  if (node.items !== undefined) return deref(node.items);
  for (const variant of variantsOf(node, deref)) {
    const items = itemsOf(variant, deref, depth + 1);
    if (items) return items;
  }
  return undefined;
}

function allFieldNames(node: RawNode | undefined, deref: Deref, out = new Set<string>(), seen = new Set<RawNode>(), depth = 0): Set<string> {
  if (!node || depth > 10 || seen.has(node)) return out;
  seen.add(node);
  const view = objectView(node, deref);
  if (view) for (const [name, child] of view.properties) {
    out.add(name);
    allFieldNames(child, deref, out, seen, depth + 1);
  }
  allFieldNames(itemsOf(node, deref), deref, out, seen, depth + 1);
  return out;
}

/** A value the schema accepts, for a hole: example, default, enum, const, then by type and format. */
// Kept apart from sampleValue in src/surface-audit/blackbox.ts on purpose: that one calls live MCP tools and uses false as its boolean.
function sampleOf(node: RawNode | undefined, deref: Deref, name: string, depth = 0): JsonValue {
  if (!node || depth > 6) return "x";
  if (node.example !== undefined) return node.example as JsonValue;
  if (Array.isArray(node.examples) && node.examples.length) return node.examples[0] as JsonValue;
  if (node.default !== undefined) return node.default as JsonValue;
  if (node.const !== undefined) return node.const as JsonValue;
  if (Array.isArray(node.enum) && node.enum.length) return node.enum[0] as JsonValue;
  const kinds = acceptedKinds(node, deref);
  const format = typeof node.format === "string" ? node.format : undefined;
  if (!kinds || kinds.has("string")) {
    if (format === "uuid") return "00000000-0000-4000-8000-000000000000";
    if (format === "date-time") return "2026-01-01T00:00:00Z";
    if (format === "date") return "2026-01-01";
    if (format === "email" || /email/i.test(name)) return "user@example.com";
    if (format === "uri" || format === "url") return "https://example.com";
    if (!kinds) {
      const variant = variantsOf(node, deref)[0];
      if (variant) return sampleOf(variant, deref, name, depth + 1);
    }
    return "x";
  }
  if (kinds.has("integer") || kinds.has("number")) return typeof node.minimum === "number" ? node.minimum : 1;
  if (kinds.has("boolean")) return true;
  if (kinds.has("array")) return [];
  if (kinds.has("object")) {
    const view = objectView(node, deref);
    const out: Record<string, JsonValue> = {};
    for (const required of view?.required ?? []) out[required] = sampleOf(view?.properties.get(required), deref, required, depth + 1);
    return out;
  }
  return null;
}

/** A DocValue as JSON, each hole filled with a value its schema accepts. */
function fillValue(value: DocValue, node: RawNode | undefined, deref: Deref, name: string, set: Readonly<Record<string, string>>, holeName: (hole: number) => string | undefined, depth = 0): JsonValue {
  switch (value.t) {
    case "lit":
      return isValuePlaceholder(value.v) ? sampleOf(node, deref, name) : value.v;
    case "hole": {
      const given = holeName(value.hole);
      if (given !== undefined && set[given] !== undefined) return set[given]!;
      return sampleOf(node, deref, name);
    }
    case "arr": {
      const items = itemsOf(node, deref);
      return value.items.map((item) => fillValue(item, items, deref, name, set, holeName, depth + 1));
    }
    case "obj": {
      const view = objectView(node, deref);
      const out: Record<string, JsonValue> = {};
      for (const [key, child] of value.fields) Object.defineProperty(out, key, { value: fillValue(child, view?.properties.get(key), deref, key, set, holeName, depth + 1), enumerable: true, writable: true, configurable: true });
      return out;
    }
  }
}

/* ------------------------------------------------------------------------------------------------------------
 * Docs body walk (moved from v1 docs-check check-http.ts checkBodyValue, over DocValue and raw nodes).
 * ---------------------------------------------------------------------------------------------------------- */

interface BodyIssue {
  kind: "unknown-field" | "missing-required" | "invalid-enum" | "invalid-type";
  path: string[];
  found?: string;
  expected?: string;
}

function docJsonShallow(value: DocValue): Readonly<Record<string, unknown>> | undefined {
  if (value.t !== "obj") return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, child] of value.fields) out[key] = child.t === "lit" ? child.v : child.t;
  return out;
}

function walkBody(value: DocValue, node: RawNode | undefined, deref: Deref, report: (issue: BodyIssue) => void, path: string[] = [], depth = 0): void {
  if (!node || depth > 8 || isHoleValue(value)) return;
  const kinds = acceptedKinds(node, deref);
  const actual: JsonKind = value.t === "arr" ? "array" : value.t === "obj" ? "object" : jsonKind(value.t === "lit" ? value.v : null);
  if (kinds && !kinds.has(actual) && !(actual === "integer" && kinds.has("number"))) {
    report({ kind: "invalid-type", path, found: actual, expected: [...kinds].join(" | ") });
    return;
  }
  if (value.t === "lit") {
    if (typeof value.v !== "string") return;
    const allowed = enumValues(node, deref);
    if (allowed && !allowed.includes(value.v)) report({ kind: "invalid-enum", path, found: value.v, expected: allowed.join(", ") });
    return;
  }
  if (value.t === "arr") {
    const items = itemsOf(node, deref);
    value.items.forEach((item, i) => walkBody(item, items, deref, report, [...path, String(i)], depth + 1));
    return;
  }
  if (value.t !== "obj") return;
  const view = objectView(node, deref, docJsonShallow(value));
  if (!view) return;
  const present = new Set(value.fields.map(([key]) => key));
  if (view.closed) {
    for (const [key] of value.fields) {
      if (view.properties.has(key)) continue;
      report({ kind: "unknown-field", path: [...path, key], expected: nearestName(key, [...view.properties.keys()].filter((name) => !present.has(name))) });
    }
  }
  for (const name of view.required) {
    if (present.has(name)) continue;
    const renamedFrom = [...present].find((key) => !view.properties.has(key) && nearestName(key, [name]) === name);
    if (renamedFrom) continue;
    report({ kind: "missing-required", path: [...path, name] });
  }
  for (const [key, child] of value.fields) {
    const field = view.properties.get(key);
    if (field) walkBody(child, field, deref, report, [...path, key], depth + 1);
  }
}

/** Response sample keys the schema does not declare; nested objects and the first three array items walked. */
function walkResponse(value: DocValue, node: RawNode | undefined, deref: Deref, path: string[] = [], depth = 0): Array<{ path: string[]; suggestion?: string }> {
  if (!node || depth > 8) return [];
  if (value.t === "arr") {
    const items = itemsOf(node, deref);
    return items ? value.items.slice(0, 3).flatMap((item, i) => walkResponse(item, items, deref, [...path, String(i)], depth + 1)) : [];
  }
  if (value.t !== "obj") return [];
  const view = objectView(node, deref, docJsonShallow(value));
  if (!view || !view.closed) return [];
  const present = new Set(value.fields.map(([key]) => key));
  const out: Array<{ path: string[]; suggestion?: string }> = [];
  for (const [key, child] of value.fields) {
    const field = view.properties.get(key);
    if (!field) {
      out.push({ path: [...path, key], suggestion: nearestName(key, [...view.properties.keys()].filter((name) => !present.has(name))) });
      continue;
    }
    out.push(...walkResponse(child, field, deref, [...path, key], depth + 1));
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------------------
 * Routes.
 * ---------------------------------------------------------------------------------------------------------- */

type Route =
  | { kind: "match"; contract: DocsContract; key: OperationKey; template: string; params: Record<string, string>; path: string }
  | { kind: "wrong-method"; contract: DocsContract; template: string; allowed: string[] }
  | { kind: "none"; nearest?: { method: string; path: string } };

function routeOf(contracts: readonly DocsContract[], method: string, path: string): Route {
  let wrong: Route | undefined;
  for (const contract of contracts) {
    const hit = contract.route(method, path);
    if (hit.kind === "match") return { kind: "match", contract, key: hit.value, template: hit.template, params: hit.params, path: hit.path };
    if (hit.kind === "wrong-method" && !wrong) wrong = { kind: "wrong-method", contract, template: hit.template, allowed: hit.allowed };
  }
  return wrong ?? { kind: "none", nearest: nearestRoute(contracts, method, path) };
}

function segmentsOf(path: string): string[] {
  return path.split("/").filter(Boolean);
}

function templateShape(path: string): string {
  return segmentsOf(path).map((segment) => (segment.startsWith("{") || isDocPlaceholder(segment) ? "{}" : segment)).join("/");
}

/** Moved from v1 docs-check spec.ts routeDocPath: the nearest declared route, segment by segment. */
function nearestRoute(contracts: readonly DocsContract[], method: string, rawPath: string): { method: string; path: string } | undefined {
  const normal = cleanDocPath(rawPath);
  const bases = [...new Set(contracts.flatMap((contract) => contract.basePaths))];
  const base = bases.find((prefix) => prefix && normal.startsWith(`${prefix}/`));
  const docPath = base ? normal.slice(base.length) : normal;
  const docSegments = segmentsOf(docPath);
  let nearest: { method: string; path: string } | undefined;
  let nearestScore = Number.POSITIVE_INFINITY;
  for (const contract of contracts) {
    for (const op of contract.graph.operations.values()) {
      const specSegments = segmentsOf(op.route.path);
      let distance: number;
      if (specSegments.length === docSegments.length) {
        distance = specSegments.reduce((sum, segment, i) => sum + (segment.startsWith("{") ? 0 : levenshtein(segment, isDocPlaceholder(docSegments[i]!) ? "" : docSegments[i]!)), 0);
      } else distance = levenshtein(templateShape(docPath), templateShape(op.route.path)) + 2 * Math.abs(specSegments.length - docSegments.length);
      distance += op.route.method.toUpperCase() === method.toUpperCase() ? 0 : 0.5;
      if (distance < nearestScore) {
        nearestScore = distance;
        nearest = { method: op.route.method.toUpperCase(), path: op.route.path };
      }
    }
  }
  const limit = Math.max(2, Math.floor(docSegments.filter((segment) => !isDocPlaceholder(segment)).join("/").length * 0.34));
  return nearestScore <= limit ? nearest : undefined;
}

const ID_FORMATS = /^(uuid|guid|date|date-time|email|uri|url|ulid|int32|int64|hostname|ipv4|ipv6|byte)$/i;

/**
 * Moved from v1 docs-check spec.ts swallowedSegment: a plain word where the template has a hole, when a sibling
 * literal route sits at that position or the hole's format cannot hold a word. The docs likely name a route the
 * spec lacks (POST /emails/sending against /emails/{email_id}).
 */
function swallowedSegment(contract: DocsContract, template: string, path: string, slots?: { params: Record<string, string>; idSlots: ReadonlySet<string> | undefined }): { name: string; value: string; why: "sibling-literal" | "format" | "ids-elsewhere" } | undefined {
  // A plain word where the site's other examples put ids (bind.ts wordInIdSlot): the binder binds nothing here either.
  const word = slots ? wordInIdSlot({ kind: "match", value: undefined, template, params: slots.params, path }, slots.idSlots) : undefined;
  if (word) return { ...word, why: "ids-elsewhere" };
  const spec = segmentsOf(template);
  const doc = segmentsOf(path);
  const offset = doc.length - spec.length;
  for (let i = 0; i < spec.length; i += 1) {
    const name = /^\{([^}]+)\}$/.exec(spec[i]!)?.[1];
    const raw = doc[i + Math.max(0, offset)];
    const value = raw === undefined ? undefined : safeDecode(raw);
    if (!name || !value || !/^[a-z][a-z_-]{2,}$/.test(value)) continue;
    const prefix = spec.slice(0, i).join("/");
    const sibling = [...contract.graph.operations.values()].some((op) => {
      const other = segmentsOf(op.route.path);
      return other.length > i && other.slice(0, i).join("/") === prefix && !other[i]!.includes("{") && other[i] !== value;
    });
    if (sibling) return { name, value, why: "sibling-literal" };
    const param = [...contract.graph.operations.values()].filter((op) => op.route.path === template).flatMap((op) => op.params).find((item) => item.in === "path" && item.wire === name);
    const scalar = param && "scalar" in param.type ? param.type.scalar : undefined;
    const formatFails = scalar && ((scalar.kind === "string" && scalar.format && ID_FORMATS.test(scalar.format)) || scalar.kind === "integer" || scalar.kind === "number");
    if (formatFails) return { name, value, why: "format" };
  }
  return undefined;
}

const ID_SLOTS = new WeakMap<DocsModel, ReadonlySet<string>>();

/** DocsModel.idSlots as a set, built once per model. */
function idSlotsOfModel(model: DocsModel): ReadonlySet<string> {
  let found = ID_SLOTS.get(model);
  if (!found) {
    found = new Set(model.idSlots ?? []);
    ID_SLOTS.set(model, found);
  }
  return found;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/* ------------------------------------------------------------------------------------------------------------
 * The judge.
 * ---------------------------------------------------------------------------------------------------------- */

export interface SpecJudgeOptions {
  /** The contracts to judge against. Default: openDocsContract over `input.spec.view.files`. */
  contracts?: readonly DocsContract[];
}

const CONTRACTS = new WeakMap<SpecView, readonly DocsContract[]>();

/** The contracts of a spec: from the paths it was loaded from when given, else from SpecView.files. */
function contractsFor(view: SpecView, paths?: readonly string[], opened?: ReadonlyArray<OpenedSpec>): readonly DocsContract[] {
  let found = CONTRACTS.get(view);
  if (!found) {
    const files = paths ?? view.files;
    // The documents the run parsed already (docs/index.ts loadSpecs), one per path; else each file is read again.
    const parsed = opened && opened.length === files.length ? opened : undefined;
    found = files.flatMap((file, index) => {
      try {
        return [parsed ? docsContractOf(parsed[index]!) : openDocsContract(file)];
      } catch {
        return [];
      }
    });
    CONTRACTS.set(view, found);
  }
  return found;
}

/** PR 5 codes kept with their PR 5 kind although v1 has none (pr5-kinds.ts PR5_WITHOUT_DOCS_KIND says "keep"). */
const KEEP_PR5_KIND = new Set(["LS-REQ-OPERATION", "LS-REQ-AUTH-PLACEMENT", "LS-REQ-CONTENT-TYPE", "LS-REQ-BODY-UNDECLARED", "LS-REQ-BODY-MALFORMED", "LS-REQ-READONLY-SENT"]);
/** Body schema keywords the closed-world walk judges itself, with a dotted path: PR 5's finding for them is dropped. */
/** Keywords that only annotate: a schema made of them alone accepts any value. */
const ANNOTATIONS = new Set(["description", "title", "example", "examples", "default", "deprecated", "readOnly", "writeOnly", "$comment", "externalDocs", "xml"]);

function acceptsAnyValue(node: unknown, deref: Deref): boolean {
  if (node === true) return true;
  if (!isObject(node)) return false;
  const resolved = typeof node.$ref === "string" ? deref(node) : node;
  return isObject(resolved) && Object.keys(resolved).every((key) => ANNOTATIONS.has(key) || key.startsWith("x-"));
}

/**
 * True only when no JSON value can satisfy the schema, read conservatively: false, an empty enum, not of a schema
 * that accepts anything, allOf with such a part, anyOf or oneOf whose every branch is such, and oneOf with two
 * branches that each accept any value (every value then matches both, never exactly one).
 */
export function acceptsNoValue(node: unknown, deref: Deref, depth = 0): boolean {
  if (node === false) return true;
  if (!isObject(node) || depth > 8) return false;
  const resolved = typeof node.$ref === "string" ? deref(node) : node;
  if (!isObject(resolved)) return false;
  if (Array.isArray(resolved.enum) && resolved.enum.length === 0) return true;
  if (Array.isArray(resolved.type) && resolved.type.length === 0) return true;
  if (resolved.not !== undefined && acceptsAnyValue(resolved.not, deref)) return true;
  if (Array.isArray(resolved.allOf) && resolved.allOf.some((part) => acceptsNoValue(part, deref, depth + 1))) return true;
  for (const key of ["anyOf", "oneOf"] as const) {
    const branches = resolved[key];
    if (Array.isArray(branches) && branches.length && branches.every((branch) => acceptsNoValue(branch, deref, depth + 1))) return true;
  }
  if (Array.isArray(resolved.oneOf) && resolved.oneOf.filter((branch) => acceptsAnyValue(branch, deref)).length >= 2) return true;
  return false;
}

/** The schema a judge finding's pointer names, the failing keyword's own segment removed ("#/.../X/oneOf" is X). */
function schemaAtPointer(pointer: string, keyword: string | undefined, deref: Deref): unknown {
  const owner = keyword && pointer.endsWith(`/${keyword}`) ? pointer.slice(0, -keyword.length - 1) : pointer;
  if (!owner.startsWith("#/")) return undefined;
  const node = deref({ $ref: owner });
  return isObject(node) && Object.keys(node).length ? node : undefined;
}

const WALKED_KEYWORDS = new Set(["required", "enum", "const", "type", "additionalProperties", "unevaluatedProperties"]);
/** Headers a docs page leaves to prose or to the client: never missing-required. */
const AMBIENT_HEADERS = new Set(["content-type", "accept", "user-agent", "authorization"]);

interface CallContext {
  input: JudgeInput;
  block: DocBlock;
  group?: ExampleGroup;
  issues: DocsIssue[];
  claims: ArtifactClaim[];
}

export function createSpecJudge(options: SpecJudgeOptions = {}): Judge {
  return {
    id: "spec",
    async run(input: JudgeInput): Promise<Observation> {
      const observation: Observation = { judge: "spec", judged: [], notJudged: [], issues: [], claims: [] };
      const contracts = options.contracts ?? (input.spec ? contractsFor(input.spec.view, input.spec.paths, input.spec.opened) : []);
      for (const block of input.model.blocks) {
        const wires = block.lowered.filter((item): item is WireCall => item.kind === "wire");
        const responses = block.lowered.filter((item): item is ResponseSample => item.kind === "response");
        const sdkReads = block.lowered.filter((item): item is SdkCall => item.kind === "sdk" && Boolean(item.responseReads?.length));
        if (!wires.length && !responses.length && !sdkReads.length) continue;
        const outside = outsideReason(block);
        if (outside) {
          observation.notJudged.push({ block: block.id, reason: outside });
          continue;
        }
        if (!contracts.length) {
          observation.notJudged.push({ block: block.id, reason: "no-reference", detail: "no spec to compare with" });
          continue;
        }
        const group = groupOf(input.model.groups, block.id);
        const context: CallContext = { input, block, group, issues: observation.issues, claims: observation.claims };
        let judged = true;
        // A call to another company's host inside an API block (a sample that first downloads an image) is not a
        // request to this API: only the block's calls to an API host, or with no host, are judged.
        for (const call of wires) {
          if (call.host && classifyHost(call.host, { apiHosts: input.model.apiHosts, specServers: input.spec?.view.baseUrl ? [input.spec.view.baseUrl] : [], userHosts: [] }) === "third-party") continue;
          judgeCall(context, contracts, call);
          if (call.responseReads?.length) {
            const route = routeOf(contracts, call.method.toUpperCase(), cleanDocPath(call.path));
            if (route.kind === "match") judgeReads(context, contracts, route.key, call.responseReads, call.span);
          }
        }
        for (const call of sdkReads) {
          const key = context.group?.operation ?? call.resolved?.operation;
          const root = input.sdks.find((sdk) => sdk.language === call.language)?.root;
          if (key) judgeReads(context, contracts, key, call.responseReads!, call.span, root);
        }
        for (const sample of responses) {
          const reason = judgeResponse(context, contracts, sample);
          if (reason) {
            observation.notJudged.push({ block: block.id, reason });
            judged = false;
          }
        }
        if (judged) observation.judged.push(block.id);
      }
      judgeParamRows(input, contracts, observation);
      judgeEndpointMentions(input, contracts, observation);
      return observation;
    },
  };
}

/** The spec judge over the spec files the input names. */
export const specJudge: Judge = createSpecJudge();

function severityOf(level: "error" | "warning"): Severity {
  return level === "error" ? "high" : "medium";
}

function holeNamer(block: DocBlock): (hole: number) => string | undefined {
  return (hole) => block.holes[hole]?.name;
}

function contentTypeOf(encoding: NonNullable<WireCall["body"]>["encoding"]): string {
  return encoding === "json" ? "application/json" : encoding === "form" ? "application/x-www-form-urlencoded" : encoding === "multipart" ? "multipart/form-data" : "text/plain";
}

function judgeCall(context: CallContext, contracts: readonly DocsContract[], call: WireCall): void {
  const { block } = context;
  const method = call.method.toUpperCase();
  const path = cleanDocPath(call.path);
  const evidence = blockEvidence(block, "static-resolved", call.span);
  const push = (issue: Omit<DocsIssue, "blocks" | "evidence"> & { evidence?: Evidence[] }, claim?: ArtifactClaim) => {
    context.issues.push({ ...issue, blocks: [block.id], evidence: issue.evidence ?? [evidence] });
    if (claim) context.claims.push(claim);
  };
  const route = routeOf(contracts, method, path);
  const ownKey = safeKey(method, path);
  if (route.kind === "none") {
    const edit = route.nearest ? routeEdit(block, call, route.nearest.path) : undefined;
    push(
      { kind: "unknown-endpoint", severity: severityOf("error"), found: `${method} ${path}`, ...(route.nearest ? { expected: `${route.nearest.method} ${route.nearest.path}` } : {}), ...(edit ? { edit } : {}) },
      ownKey ? docsClaim(ownKey, "operation", undefined, true, evidence) : undefined,
    );
    return;
  }
  const contract = route.contract;
  const swallowed = route.kind === "match" ? swallowedSegment(contract, route.template, route.path, { params: route.params, idSlots: idSlotsOfModel(context.input.model) }) : swallowedSegment(contract, route.template, path);
  if (swallowed) {
    push({ kind: "unknown-endpoint", severity: severityOf("warning"), found: `${method} ${path}`, expected: `${swallowed.value} fills {${swallowed.name}} of ${route.template} (${swallowed.why})` }, ownKey ? docsClaim(ownKey, "operation", undefined, true, evidence) : undefined);
    return;
  }
  if (route.kind === "wrong-method") {
    const key = safeKey(route.allowed[0]!, route.template);
    const edit = route.allowed.length === 1 ? methodEdit(block, call, route.allowed[0]!) : undefined;
    push({ kind: "wrong-method", severity: severityOf("error"), found: method, expected: route.allowed.join(", "), ...(edit ? { edit } : {}) }, key ? docsClaim(key, "method", undefined, method, evidence) : undefined);
    return;
  }

  const op = contract.operation(route.key);
  const node = op?.node ?? contract.graph.operations.get(route.key);
  if (!op || !node) return;
  const deref: Deref = (value) => (op.body?.media[0]?.schema ?? op.params[0]?.schema ?? firstHandle(op))?.deref(value) ?? {};
  const issues: DocsIssue[] = [];
  const local = (issue: Omit<DocsIssue, "blocks" | "evidence" | "operation">, claim?: ArtifactClaim) => {
    issues.push({ ...issue, operation: route.key, blocks: [block.id], evidence: [evidence] });
    if (claim) context.claims.push(claim);
  };

  // The request, holes filled with values the contract accepts.
  const paramNode = (where: "path" | "query" | "header", name: string) => {
    const param = op.params.find((item) => item.decl.in === where && item.decl.wire.toLowerCase() === name.toLowerCase());
    return param ? { node: param.schema.node(), deref: (value: unknown) => param.schema.deref(value), examples: param.examples } : undefined;
  };
  const filledPath = segmentsOf(path)
    .map((segment) => {
      if (!isDocPlaceholder(segment) && !block.holes.some((hole) => hole.raw === segment)) return segment;
      const name = Object.entries(route.params).find(([, value]) => value === segment)?.[0];
      const param = name ? paramNode("path", name) : undefined;
      const sample = param ? (param.examples[0] ?? sampleOf(param.node, param.deref, name!)) : "x";
      return encodeURIComponent(typeof sample === "string" ? sample : JSON.stringify(sample));
    })
    .join("/");
  const queryPairs = call.query.map(([name, value]): string => {
    const param = paramNode("query", name.replace(/\[.*$/, ""));
    const filled = fillValue(value, param?.node, param?.deref ?? deref, name, context.input.set, holeNamer(block));
    // Keep the delimiters of form (explode false) and pipe-delimited arrays as the example wrote them: an encoded
    // "period%2Cdomain" is one value to the judge, and gives a false invalid-enum.
    return `${encodeURIComponent(name)}=${encodeQueryValue(typeof filled === "string" ? filled : JSON.stringify(filled))}`;
  });
  const headers: Array<[string, string]> = call.headers.map(([name, value]) => {
    const param = paramNode("header", name);
    const filled = fillValue(value, param?.node, param?.deref ?? deref, name, context.input.set, holeNamer(block));
    return [name.toLowerCase(), typeof filled === "string" ? filled : JSON.stringify(filled)];
  });
  const media = call.body ? (op.body?.media.find((item) => item.kind === call.body!.encoding) ?? op.body?.media[0]) : undefined;
  const bodyNode = media?.schema?.node();
  const bodyDeref: Deref = (value) => media?.schema?.deref(value) ?? {};
  if (call.body && !headers.some(([name]) => name === "content-type")) headers.push(["content-type", contentTypeOf(call.body.encoding)]);
  const body = call.body ? { encoding: call.body.encoding, json: fillValue(call.body.value, bodyNode, bodyDeref, "body", context.input.set, holeNamer(block)) } : undefined;
  const request = assembleWireRequest({ method, path: `/${filledPath}`, query: queryPairs, headers, ...(body ? { body } : {}) });

  const declaredQuery = op.params.filter((param) => param.decl.in === "query").map((param) => param.decl.wire);
  const sentQuery = call.query.map(([name]) => name.replace(/\[.*$/, ""));
  const multipart = isMultipart(call);
  for (const finding of judgeWireRequest(contract, request, { operation: route.key })) {
    const keyword = finding.anchors?.find((anchor) => anchor.startsWith("keyword:"))?.slice("keyword:".length);
    if (finding.code === "LS-REQ-BODY-SCHEMA" && keyword && WALKED_KEYWORDS.has(keyword)) continue;
    // A schema no value satisfies (Brevo's preview body: oneOf two empty schemas) fails every example: the defect is
    // the spec's, so it is reported once per operation and schema, with blame on the spec, never as the docs' type.
    const pointer = finding.anchors?.find((item) => item.startsWith("schema:"))?.slice("schema:".length);
    if ((finding.code === "LS-REQ-BODY-SCHEMA" || finding.code === "LS-REQ-PARAM-SCHEMA") && pointer) {
      const schema = schemaAtPointer(pointer, keyword, bodyDeref);
      if (schema !== undefined && acceptsNoValue(schema, bodyDeref)) {
        const found = pointer.replace(new RegExp(`/${keyword ?? "$^"}$`), "");
        const known = context.issues.find((issue) => issue.kind === "spec-schema-unsatisfiable" && issue.operation === route.key && issue.found === found);
        if (known) {
          if (!known.blocks.includes(block.id)) known.blocks.push(block.id);
        } else {
          context.issues.push({
            kind: "spec-schema-unsatisfiable",
            operation: route.key,
            blocks: [block.id],
            found,
            ...(keyword ? { expected: keyword } : {}),
            evidence: [evidence, { class: "static-resolved", source: "spec", anchor: found, excerpt: JSON.stringify(schema).slice(0, 200) }],
            blame: "spec",
            severity: severityOf("error"),
          });
        }
        continue;
      }
    }
    // A body the docs do not show (curl -d @file) is not judged: only the route and the parameters are.
    if (call.bodyUnread && (finding.code.startsWith("LS-REQ-BODY") || finding.code === "LS-REQ-CONTENT-TYPE")) continue;
    // A multipart body (curl -F, or a hand-built multipart string in a reader tab) is judged by its part names
    // below, not by the request assembled from it: that assembly is Lockstep's, and its errors are not the docs'
    // (fix-review: Cohere's audio transcription page gave body-malformed and content-type on every tab).
    if (multipart && (finding.code.startsWith("LS-REQ-BODY") || finding.code === "LS-REQ-CONTENT-TYPE" || finding.code === "LS-REQ-PARAM-MISSING" && /body/i.test(finding.claim))) continue;
    // A credential the example builds from a variable (`Bearer ${process.env.KEY}`, a hole) cannot be placed from the
    // text: the filled value is a stand-in, so its scheme says nothing about the docs. Only a literal is judged.
    if (finding.code === "LS-REQ-AUTH-PLACEMENT" && !literalCredential(call)) continue;
    const anchor = (prefix: string) => finding.anchors?.find((item) => item.startsWith(prefix))?.slice(prefix.length);
    const kind = docsKindOf(finding) ?? (KEEP_PR5_KIND.has(finding.code) ? finding.kind : finding.code === "LS-REQ-BODY-MISSING" ? "missing-required" : undefined);
    if (!kind || kind === "unknown-endpoint" || kind === "wrong-method") continue;
    const queryName = anchor("query:");
    const headerName = anchor("header:");
    if (kind === "unknown-param" && queryName !== undefined) {
      const suggestion = nearestName(queryName, declaredQuery.filter((name) => !sentQuery.includes(name)));
      local({ kind, severity: severityOf("error"), found: queryName, ...(suggestion ? { expected: suggestion } : {}) }, docsClaim(route.key, "query-param", queryName, true, evidence));
      continue;
    }
    if (kind === "missing-required" && finding.code === "LS-REQ-HEADER-MISSING") {
      if (call.via !== "curl" && call.via !== "http") continue;
      if (headerName && AMBIENT_HEADERS.has(headerName.toLowerCase())) continue;
      local({ kind, severity: severityOf("warning"), ...(headerName ? { expected: headerName } : {}) });
      continue;
    }
    if (kind === "missing-required" && queryName !== undefined) {
      const renamed = sentQuery.some((name) => !declaredQuery.includes(name) && nearestName(name, [queryName]) === queryName);
      if (renamed) continue;
      local({ kind, severity: severityOf("error"), expected: queryName });
      continue;
    }
    if ((kind === "invalid-type" || kind === "invalid-enum") && (queryName !== undefined || finding.code === "LS-REQ-PARAM-SCHEMA")) {
      const name = queryName ?? anchor("path:") ?? anchor("param:");
      const literal = name !== undefined ? call.query.find(([sent]) => sent.replace(/\[.*$/, "") === name)?.[1] : undefined;
      if (literal && isHoleValue(literal)) continue;
      const text = literal ? docValueText(literal) : name !== undefined ? route.params[name] : undefined;
      if (text !== undefined && isDocPlaceholder(text)) continue;
      // Name the allowed values, not the schema keyword ("the spec allows enum." named nothing).
      const where = queryName !== undefined ? "query" : "path";
      const param = name !== undefined ? paramNode(where, name) : undefined;
      const allowedValues = kind === "invalid-enum" && param ? (enumValues(param.node, param.deref) ?? enumValues(itemsNode(param.node, param.deref), param.deref)) : undefined;
      local({ kind, severity: severityOf("error"), found: name !== undefined && text !== undefined ? `${name}=${text}` : (name ?? finding.claim), expected: allowedValues?.join(", ") ?? keyword ?? kind }, name && text !== undefined ? docsClaim(route.key, kind === "invalid-enum" ? "enum-value" : "type", kind === "invalid-enum" ? `${name}=${text}` : name, true, evidence) : undefined);
      continue;
    }
    local({ kind, severity: severityOf(finding.severity === "low" || finding.severity === "info" ? "warning" : "error"), found: anchor("body:") ?? queryName ?? headerName ?? finding.claim });
  }

  const partialUpdate = method === "PATCH";
  if (call.body && media?.schema && bodyNode && call.body.encoding === "json") {
    walkBody(call.body.value, bodyNode, bodyDeref, (issue) => {
      const where = issue.path.join(".");
      if (issue.kind === "unknown-field") local({ kind: issue.kind, severity: severityOf("error"), found: where, ...(issue.expected ? { expected: [...issue.path.slice(0, -1), issue.expected].join(".") } : {}) }, docsClaim(route.key, "body-field", where, true, evidence));
      else if (issue.kind === "missing-required") {
        // PATCH is a partial update (RFC 5789): an API that reuses its create schema for PATCH still takes a body
        // that leaves required fields out, so a docs example that sends only what it changes is not drift.
        if (!partialUpdate) local({ kind: issue.kind, severity: severityOf("error"), expected: where });
      }
      else if (issue.kind === "invalid-enum") local({ kind: issue.kind, severity: severityOf("error"), found: issue.found, expected: issue.expected }, docsClaim(route.key, "enum-value", `${where}=${issue.found}`, true, evidence));
      else local({ kind: issue.kind, severity: severityOf("error"), found: issue.found, expected: issue.expected }, docsClaim(route.key, "type", where || "body", issue.found ?? null, evidence));
    });
  }
  // Part names read from a hand-built multipart string are not names (the reader split the message as a form).
  const partsRead = call.body?.fields.every((key) => !/[\r\n]|Content-Disposition|^-{2,}/i.test(key)) ?? false;
  if (call.body && bodyNode && partsRead && (call.body.encoding === "form" || call.body.encoding === "multipart")) {
    const view = objectView(bodyNode, bodyDeref);
    if (view?.closed) {
      const sent = new Set(call.body.fields.map((key) => key.replace(/\[.*$/, "")));
      for (const key of sent) {
        if (view.properties.has(key)) continue;
        const suggestion = nearestName(key, [...view.properties.keys()]);
        local({ kind: "unknown-field", severity: severityOf("error"), found: key, ...(suggestion ? { expected: suggestion } : {}) }, docsClaim(route.key, "body-field", key, true, evidence));
      }
      if (!partialUpdate) for (const name of view.required) if (!sent.has(name)) local({ kind: "missing-required", severity: severityOf("error"), expected: name });
    }
  }
  if (!call.body && !call.bodyUnread && op.body?.required && !issues.some((issue) => issue.kind === "missing-required" && issue.found === undefined && issue.expected === undefined)) {
    local({ kind: "missing-required", severity: severityOf("error"), expected: "body" });
  }
  context.issues.push(...dedupe(issues));
}

function firstHandle(op: NonNullable<ReturnType<DocsContract["operation"]>>) {
  for (const response of op.responses) for (const media of response.media) if (media.schema) return media.schema;
  return undefined;
}

function dedupe(issues: DocsIssue[]): DocsIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = JSON.stringify([issue.kind, issue.found, issue.expected]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function safeKey(method: string, path: string): OperationKey | undefined {
  try {
    return operationKey(method, path);
  } catch {
    return undefined;
  }
}

/** The success response schema of an operation: the declared success status, else the first 2xx with JSON. */
function successSchema(contract: DocsContract, key: OperationKey, node: OperationNode | undefined) {
  const op = contract.operation(key);
  if (!op) return undefined;
  const wanted = node?.success?.status;
  const response = op.responses.find((item) => item.status === wanted) ?? op.responses.find((item) => typeof item.status === "number" && item.status >= 200 && item.status < 300) ?? op.responses.find((item) => item.status === "2XX");
  return response?.media.find((item) => item.kind === "json")?.schema ?? response?.media[0]?.schema;
}

/** A small object with a status or code key and a message key: how APIs write an error body. */
function errorShaped(value: DocValue): boolean {
  if (value.t !== "obj") return false;
  const keys = value.fields.map(([key]) => key.toLowerCase());
  const status = keys.some((key) => ["statuscode", "status_code", "code", "error", "errors", "error_code", "type"].includes(key));
  const message = keys.some((key) => ["message", "detail", "error_description", "title"].includes(key));
  return status && message && keys.length <= 5;
}

function judgeResponse(context: CallContext, contracts: readonly DocsContract[], sample: ResponseSample): NotJudgedReason | undefined {
  // An error sample (a status of 300 or more, or an error-shaped body) is not the success response: not judged
  // against the success schema (v1 rule, v1 docs-check index.ts looksLikeErrorBody, ported in stage F2).
  if ((sample.status ?? 0) >= 300 || errorShaped(sample.value)) return "not-api";
  const key = context.group?.operation ?? context.block.contract.operation;
  if (!key) return "unbound";
  const contract = contracts.find((item) => item.graph.operations.has(key));
  if (!contract) return "no-reference";
  const schema = successSchema(contract, key, contract.graph.operations.get(key));
  if (!schema) return undefined;
  const evidence = blockEvidence(context.block, "static-resolved", sample.span);
  const seen = new Set<string>();
  for (const missing of walkResponse(sample.value, schema.node(), (value) => schema.deref(value))) {
    // An array is looked through, as triangulation names fields: data.0.scheduled_at and data.1.scheduled_at are
    // one field, data.scheduled_at, reported once.
    const where = missing.path.filter((segment) => !/^\d+$/.test(String(segment))).join(".");
    if (seen.has(where)) continue;
    seen.add(where);
    context.issues.push({ kind: "unknown-response-field", blocks: [context.block.id], operation: key, found: where, ...(missing.suggestion ? { expected: missing.suggestion } : {}), evidence: [evidence], severity: severityOf("error") });
    context.claims.push(docsClaim(key, "response-field", where, true, evidence));
  }
  return undefined;
}

/**
 * Response fields a code example reads (lower/reads.ts) against the success schema, as a response sample is.
 * Through an SDK, a name the SDK itself writes (or an SDK that converts key case) is not judged: the SDK may
 * rename the field. Evidence is static-lexical, so the finding is never above medium.
 */
function judgeReads(context: CallContext, contracts: readonly DocsContract[], key: OperationKey, reads: readonly string[][], span: WireCall["span"], sdkRoot?: string): void {
  const contract = contracts.find((item) => item.graph.operations.has(key));
  if (!contract) return;
  const schema = successSchema(contract, key, contract.graph.operations.get(key));
  if (!schema) return;
  const evidence = blockEvidence(context.block, "static-lexical", span);
  for (const missing of walkResponse(readsValue(reads), schema.node(), (value) => schema.deref(value))) {
    const name = missing.path.at(-1) ?? "";
    if (sdkRoot && sdkMayName(sdkRoot, name)) continue;
    const where = missing.path.join(".");
    context.issues.push({ kind: "unknown-response-field", blocks: [context.block.id], operation: key, found: where, ...(missing.suggestion ? { expected: missing.suggestion } : {}), evidence: [evidence], severity: severityOf("error") });
    context.claims.push(docsClaim(key, "response-field", where, true, evidence));
  }
}

/** Endpoints named outside code (frontmatter, headings, prose): the route rules only (moved from v1 docs-check index.ts). */
function judgeEndpointMentions(input: JudgeInput, contracts: readonly DocsContract[], observation: Observation): void {
  if (!contracts.length) return;
  for (const mention of input.model.endpoints) {
    const method = mention.method.toUpperCase();
    const path = cleanDocPath(mention.path);
    const evidence: Evidence = { class: "static-lexical", source: "docs", file: mention.file, line: mention.line, excerpt: `${method} ${path}` };
    const ownKey = safeKey(method, path);
    const route = routeOf(contracts, method, path);
    const push = (issue: Omit<DocsIssue, "blocks" | "evidence">) => {
      observation.issues.push({ ...issue, blocks: [], evidence: [evidence] });
      if (ownKey) observation.claims.push(docsClaim(ownKey, "operation", undefined, true, evidence));
    };
    if (route.kind === "none") {
      push({ kind: "unknown-endpoint", severity: severityOf("error"), found: `${method} ${path}`, ...(route.nearest ? { expected: `${route.nearest.method} ${route.nearest.path}` } : {}) });
      continue;
    }
    const swallowed = route.kind === "match" ? swallowedSegment(route.contract, route.template, route.path, { params: route.params, idSlots: idSlotsOfModel(input.model) }) : swallowedSegment(route.contract, route.template, path);
    if (swallowed) {
      push({ kind: "unknown-endpoint", severity: severityOf("warning"), found: `${method} ${path}`, expected: `${swallowed.value} fills {${swallowed.name}} of ${route.template} (${swallowed.why})` });
      continue;
    }
    if (route.kind === "wrong-method") push({ kind: "wrong-method", severity: severityOf("error"), found: method, expected: route.allowed.join(", ") });
  }
}

/* ------------------------------------------------------------------------------------------------------------
 * Parameter rows (moved from v1 docs-check index.ts checkParamDoc).
 * ---------------------------------------------------------------------------------------------------------- */

function sdkOnly(param: ParamDoc): boolean {
  return /\bonly (available|supported|works) (in|with|for|on) the [\w. ]*sdk\b|\bsdk[- ]only\b/i.test(param.description ?? "");
}

function judgeParamRows(input: JudgeInput, contracts: readonly DocsContract[], observation: Observation): void {
  for (const param of input.model.params) {
    if (!param.endpoint || param.nested || param.location === "header" || sdkOnly(param)) continue;
    const route = routeOf(contracts, param.endpoint.method, cleanDocPath(param.endpoint.path));
    if (route.kind !== "match") continue;
    const issue = judgeParamRow(route.contract, route.key, param);
    if (!issue) continue;
    const evidence: Evidence = { class: "static-lexical", source: "docs", file: param.file, line: param.line, excerpt: `${param.name}${param.required === undefined ? "" : param.required ? " (required)" : " (optional)"}` };
    observation.issues.push({ ...issue, blocks: [], operation: route.key, evidence: [evidence] });
    const aspect: ClaimAspect | undefined = issue.kind === "required-mismatch" ? "required" : issue.kind === "unknown-response-field" ? "response-field" : issue.kind === "unknown-field" ? "body-field" : param.location === "query" ? "query-param" : undefined;
    if (aspect) observation.claims.push(docsClaim(route.key, aspect, param.name, aspect === "required" ? param.required === true : true, evidence));
  }
}

function judgeParamRow(contract: DocsContract, key: OperationKey, param: ParamDoc): Omit<DocsIssue, "blocks" | "evidence" | "operation"> | undefined {
  const op = contract.operation(key);
  if (!op) return undefined;
  const leaf = param.name.split(/\.|\[\]\.?/).filter(Boolean).at(-1)!;
  const bodyHandle = op.body?.media.find((item) => item.kind === "json")?.schema ?? op.body?.media[0]?.schema;
  const bodyDeref: Deref = (value) => bodyHandle?.deref(value) ?? {};
  const bodyView = bodyHandle ? objectView(bodyHandle.node(), bodyDeref) : undefined;
  const bodyAll = bodyHandle ? allFieldNames(bodyHandle.node(), bodyDeref) : new Set<string>();
  const response = successSchema(contract, key, op.node);
  const responseAll = response ? allFieldNames(response.node(), (value) => response.deref(value)) : new Set<string>();
  const query = op.params.filter((item) => item.decl.in === "query").map((item) => item.decl.wire);
  const path = op.params.filter((item) => item.decl.in === "path").map((item) => item.decl.wire);
  const headers = op.params.filter((item) => item.decl.in === "header").map((item) => item.decl.wire.toLowerCase());
  const mismatch = (specRequired: boolean): Omit<DocsIssue, "blocks" | "evidence" | "operation"> | undefined =>
    param.required === undefined || param.required === specRequired ? undefined : { kind: "required-mismatch", severity: "medium", found: param.required ? "required" : "optional", expected: specRequired ? "required" : "optional" };
  if (param.location === "response") {
    if (!responseAll.size || responseAll.has(leaf)) return undefined;
    const suggestion = nearestName(leaf, responseAll);
    return { kind: "unknown-response-field", severity: "high", found: param.name, ...(suggestion ? { expected: suggestion } : {}) };
  }
  if (param.location === "path") {
    if (path.length) return undefined;
    return { kind: "unknown-param", severity: "medium", found: param.name };
  }
  if (param.location === "query") {
    const declared = op.params.find((item) => item.decl.in === "query" && item.decl.wire === leaf);
    if (declared) return mismatch(declared.decl.required);
    const suggestion = nearestName(leaf, query);
    return { kind: "unknown-param", severity: "high", found: param.name, ...(suggestion ? { expected: suggestion } : {}) };
  }
  if (param.location === "body") {
    if (!op.body) return { kind: "unknown-field", severity: "high", found: param.name };
    if (bodyView?.properties.has(leaf)) return mismatch(bodyView.required.includes(leaf));
    if (bodyAll.has(leaf) || !bodyView?.closed) return undefined;
    const suggestion = nearestName(leaf, bodyView.properties.keys());
    return { kind: "unknown-field", severity: "high", found: param.name, ...(suggestion ? { expected: suggestion } : {}) };
  }
  if (query.includes(leaf) || path.includes(leaf) || bodyAll.has(leaf) || headers.includes(leaf.toLowerCase())) {
    if (bodyView?.properties.has(leaf)) return mismatch(bodyView.required.includes(leaf));
    const declared = op.params.find((item) => item.decl.in === "query" && item.decl.wire === leaf);
    return declared ? mismatch(declared.decl.required) : undefined;
  }
  if (responseAll.has(leaf)) return undefined;
  if (!bodyView?.closed && op.body) return undefined;
  const suggestion = nearestName(leaf, [...query, ...path, ...bodyAll]);
  return { kind: "unknown-param", severity: "high", found: param.name, ...(suggestion ? { expected: suggestion } : {}) };
}

/** encodeURIComponent, with "," and "|" left as written (array delimiters in query style form and pipeDelimited). */
export function encodeQueryValue(value: string): string {
  return encodeURIComponent(value).replace(/%2C/gi, ",").replace(/%7C/gi, "|");
}

/** The items schema of an array node (query arrays carry their enum there). */
function itemsNode(node: RawNode | undefined, deref: Deref): RawNode | undefined {
  if (!node) return undefined;
  const items = (node as { items?: unknown }).items;
  if (!items || typeof items !== "object") return undefined;
  return deref(items) as RawNode;
}

/** True unless a credential-looking header of the call is built from a variable, an interpolation or a placeholder. */
function literalCredential(call: WireCall): boolean {
  const credentials = call.headers.filter(([name]) => /^(authorization|proxy-authorization|x-api-key|api-key|apikey|x-auth-token)$/i.test(name));
  return credentials.every(([, value]) => value.t === "lit" && typeof value.v === "string" && !/\$\{|\{\{|<[^>]+>|\$[A-Z_]/.test(value.v) && !isDocPlaceholder(value.v.replace(/^(Bearer|Basic|Token)\s+/i, "")));
}

/**
 * The corrected path as an edit of the block (v1 printed it as "suggested:"): the written path with each literal
 * segment of the nearest route put in, ids and placeholders kept, aligned from the end so a base path stays. Only
 * when the written path occurs once in the block.
 */
export function routeEdit(block: DocBlock, call: WireCall, nearest: string): DocsIssue["edit"] {
  const written = call.path.split("?")[0]!;
  const segments = written.split("/");
  const template = nearest.split("/").filter(Boolean);
  if (segments.length - 1 < template.length) return undefined;
  const offset = segments.length - template.length;
  const fixed = segments.map((segment, index) => {
    const wanted = index >= offset ? template[index - offset]! : undefined;
    return wanted === undefined || wanted.startsWith("{") ? segment : wanted;
  });
  const text = fixed.join("/");
  if (text === written) return undefined;
  const at = block.code.indexOf(written);
  if (at < 0 || block.code.indexOf(written, at + 1) >= 0) return undefined;
  return { block: block.id, start: at, end: at + written.length, text };
}

/** The method token of the call (`-X POST`, `--request POST`, an HTTP request line) as an edit, when it is written once. */
export function methodEdit(block: DocBlock, call: WireCall, allowed: string): DocsIssue["edit"] {
  const span = block.code.slice(call.span.start, call.span.end);
  const found = new RegExp(`(?:-X\\s*|--request[=\\s]+|^)['"]?(${call.method})\\b`, "im").exec(span);
  if (!found) return undefined;
  const start = call.span.start + found.index + found[0].length - found[1]!.length;
  return { block: block.id, start, end: start + found[1]!.length, text: allowed };
}

/** A multipart body: curl -F, a multipart content type, or a text body that is a hand-built multipart message. */
export function isMultipart(call: WireCall): boolean {
  if (call.body?.encoding === "multipart") return true;
  if (call.headers.some(([name, value]) => name.toLowerCase() === "content-type" && value.t === "lit" && /multipart\//i.test(String(value.v)))) return true;
  return call.body?.encoding === "text" && call.body.value.t === "lit" && /Content-Disposition:\s*form-data/i.test(String(call.body.value.v));
}
