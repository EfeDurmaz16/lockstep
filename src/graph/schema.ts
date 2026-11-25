import type { OperationKey } from "../match/key.js";
import type { NodeCursor } from "../source/cursor.js";
import { cursorAt } from "../source/cursor.js";
import type { Dialect, SourceDocument } from "../source/document.js";
import { isRecord, type JsonObject, type JsonValue } from "../source/json.js";
import { isConstraintOnlySchema, keywordRule, type KeywordContext } from "../source/keywords.js";
import { pointerChild, pointerGet, type JsonPointer } from "../source/pointers.js";
import {
  aggregateOccurrences,
  DIAGNOSTIC_CODES,
  SEMANTIC_CODE_TABLE,
  sortDiagnostics,
  type Diagnostic,
  type DiagnosticOccurrence,
  type DiagnosticSeverity,
  type SemanticCode,
} from "./diagnostics.js";
import { CanonicalHasher } from "./hash.js";
import { readTypeHints } from "./hints.js";
import { resolveUse } from "./resolve.js";
import type {
  ArrayConstraints,
  Deprecation,
  Doc,
  Field,
  NameHint,
  NumberConstraints,
  Scalar,
  ScalarUse,
  Shape,
  StringConstraints,
  TypeDecl,
  TypeHints,
  TypeId,
  TypeRef,
  TypeSite,
  TypeTable,
  Use,
} from "./types.js";

export type { TypeSite, TypeTable } from "./types.js";

/*
 * The type table: every composite shape the document declares or writes inline
 * is one decl with a TypeId; scalars stay at the use (design-pr3 3.2, 4.2).
 *
 * Components are declared before any shape is lowered, so a `$ref` to one is a
 * TypeRef to an id that already exists and cycles need no `seen` set. An inline
 * shape's id is its breadcrumb: the owner, then the property and structural
 * steps from the owner's site, so the id never depends on traversal order.
 *
 * The lowering follows the decisions v1 made in `schemaFromOpenApi`
 * (src/parse.ts) wherever the graph can say the same thing, because the legacy
 * view built from this table must reproduce v1's IR for the emitters that still
 * read it. Where the graph says more (requiredOneOf, constraints, int64, tuples,
 * maps, readOnly, numeric enums) the legacy view drops it again.
 */

/* ------------------------------------------------------------------------
 * Breadcrumbs
 * --------------------------------------------------------------------- */

/** A name inside a breadcrumb step: "~" as "~0", "/" as "~1", "." as "~2". */
export function breadcrumbName(name: string): string {
  return /[~/.]/.test(name) ? name.replace(/~/g, "~0").replace(/\//g, "~1").replace(/\./g, "~2") : name;
}

/** The id of the inline shape at `site`: "i:" owner "/" steps. */
export function inlineTypeId(site: Pick<TypeSite, "owner" | "steps">): TypeId {
  return `i:${site.owner}/${site.steps.join("/")}` as TypeId;
}

/** The owner token of shapes inside the component schema `name`. */
export function componentOwner(name: string): string {
  return `c:${breadcrumbName(name)}`;
}

/** The TypeId of the component schema `name`. */
export function componentTypeId(name: string): TypeId {
  return `c:${name}` as TypeId;
}

/** A site one step further down, with the property word added when the step names a property. */
export function childSite(site: TypeSite, step: string, word?: string): TypeSite {
  return { owner: site.owner, steps: [...site.steps, step], role: site.role, words: word === undefined ? site.words : [...site.words, word] };
}

/* ------------------------------------------------------------------------
 * Diagnostics and the keyword registry
 * --------------------------------------------------------------------- */

/** Where a diagnostic belongs, beyond its pointer. */
export interface DiagnosticWhere {
  readonly operation?: OperationKey;
  readonly path?: string;
  readonly method?: string;
}

export interface LowerDiagnosticOptions {
  /** Tests: a keyword the registry says the graph carries, left unconsumed, throws instead of writing a diagnostic. */
  readonly strictKeywords?: boolean;
}

/** The code written when a keyword the registry calls `lowered` was not taken by the lowerer. */
export const KEYWORD_NOT_CONSUMED = "lockstep.keywordNotConsumed" satisfies SemanticCode;

/**
 * Collects what lowering says about the document. Every node the lowerer reads
 * is handed to `rest` once it is done with it; the keywords nobody took go
 * through the keyword registry (design-pr3 4.3). A node is reported once even
 * when two operations reach it through the same `$ref`.
 */
export class DiagnosticSink {
  private readonly occurrences: DiagnosticOccurrence[] = [];
  private readonly reported = new Set<string>();
  /** Info codes the registry writes that the code table does not know: folded to one row each. */
  private readonly folded = new Map<string, { pointer: JsonPointer; count: number; details: Set<string>; why: string }>();
  /** Every lowered keyword left unconsumed: "context keyword" with its count. */
  readonly notConsumed = new Map<string, number>();

  constructor(readonly dialect: Dialect, private readonly options: LowerDiagnosticOptions = {}) {}

  add(occurrence: DiagnosticOccurrence): void {
    this.occurrences.push(occurrence);
  }

  /** A row with its own severity and message (codes the table does not hold). */
  note(code: string, severity: DiagnosticSeverity, message: string, pointer: JsonPointer, where: DiagnosticWhere = {}): void {
    this.occurrences.push({ code, severity, message, pointer, ...where });
  }

  /** A semantic row: the severity comes from the code table, the message names the instance. */
  semantic(code: SemanticCode, message: string, pointer: JsonPointer, where: DiagnosticWhere = {}): void {
    this.note(code, SEMANTIC_CODE_TABLE[code].severity, message, pointer, where);
  }

  /** The keywords at `cursor` nobody took, through the registry. Once per pointer and context. */
  rest(cursor: NodeCursor, where: DiagnosticWhere = {}): void {
    const key = `${cursor.context} ${cursor.pointer}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    for (const keyword of cursor.rest()) this.keyword(cursor.context, keyword, cursor.pointer, where);
  }

  /**
   * Keywords the lowerer reads past on purpose at `cursor`: each one the registry says the graph carries
   * is taken and named with `why`, as a row rather than a lowerer bug (strict keywords do not throw here).
   */
  passOver(cursor: NodeCursor, why: string): void {
    for (const keyword of cursor.rest()) {
      if (keywordRule(cursor.context, keyword, this.dialect)?.rule.fate !== "lowered") continue;
      cursor.take(keyword);
      const name = `${cursor.context} ${keyword}`;
      this.notConsumed.set(name, (this.notConsumed.get(name) ?? 0) + 1);
      this.semantic(KEYWORD_NOT_CONSUMED, `${keyword} ${why}`, pointerChild(cursor.pointer, keyword));
    }
  }

  private keyword(context: KeywordContext, keyword: string, at: JsonPointer, where: DiagnosticWhere): void {
    const rule = keywordRule(context, keyword, this.dialect);
    const pointer = pointerChild(at, keyword);
    if (!rule) {
      if (keyword.startsWith("x-")) return;
      this.add({ code: "keyword.unknown", pointer, detail: keyword, ...where });
      return;
    }
    const fate = rule.rule;
    if (fate.fate === "structural") return;
    if (fate.fate === "lowered") {
      if (this.options.strictKeywords) throw new Error(`${context} keyword ${keyword} at ${at} is lowered by the registry but the lowerer did not take it`);
      const name = `${context} ${keyword}`;
      this.notConsumed.set(name, (this.notConsumed.get(name) ?? 0) + 1);
      this.semantic(KEYWORD_NOT_CONSUMED, `${keyword} is a keyword the graph carries, but the lowerer did not read it here; it has no effect on the kit`, pointer, where);
      return;
    }
    if (DIAGNOSTIC_CODES[fate.code]) {
      this.add({ code: fate.code, pointer, detail: keyword, ...where });
      return;
    }
    // A code only the registry knows (spec.metadata, spec.annotation, ...; all info today): one row with a count.
    const entry = this.folded.get(fate.code) ?? { pointer, count: 0, details: new Set<string>(), why: fate.why };
    entry.count += 1;
    entry.details.add(keyword);
    this.folded.set(fate.code, entry);
  }

  /** Every row, aggregated where the code table says so, sorted. */
  collect(): Diagnostic[] {
    const rows = aggregateOccurrences(this.occurrences);
    for (const [code, entry] of this.folded) {
      const details = [...entry.details].sort();
      rows.push({
        code,
        severity: "info",
        message: details.length <= 16 ? `${entry.why} (${details.join(", ")})` : entry.why,
        pointer: entry.pointer,
        path: entry.pointer,
        count: entry.count,
      });
    }
    return sortDiagnostics(rows);
  }
}

/**
 * `sameAs`: inline decls with the same structural digest and the same last hint word form a group, and the
 * smallest id stands for the rest. Maps every other id of a group to that id. finish() fills `sameAs` with
 * it, and graph.ndjson (serialize.ts) predicts the field with it instead of writing it.
 */
export function sameAsGroups(decls: Iterable<Pick<TypeDecl, "id" | "origin" | "structural" | "hint">>): Map<TypeId, TypeId> {
  const groups = new Map<string, TypeId[]>();
  for (const decl of decls) {
    if (decl.origin !== "inline") continue;
    const key = `${decl.structural} ${decl.hint.words.at(-1) ?? ""}`;
    const list = groups.get(key);
    if (list) list.push(decl.id);
    else groups.set(key, [decl.id]);
  }
  const out = new Map<TypeId, TypeId>();
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const first = ids.reduce((a, b) => (b < a ? b : a));
    for (const id of ids) if (id !== first) out.set(id, first);
  }
  return out;
}

/* ------------------------------------------------------------------------
 * The table
 * --------------------------------------------------------------------- */

/** A decl while the table is open: `structural` and `sameAs` are filled by finish(). */
type OpenDecl = { -readonly [K in keyof TypeDecl]: TypeDecl[K] };

/** The table as the lowerer uses it while it is open. */
export interface LoweringTypeTable extends TypeTable {
  readonly sink: DiagnosticSink;
  readonly doc: SourceDocument;
  /** Lowers every component schema, in document order. */
  lowerComponents(): void;
  /** A decl registered so far (components are complete once lowerComponents ran). */
  lookup(id: TypeId): TypeDecl | undefined;
  /** The TypeId a `$ref` names when it points at the root of a component schema. */
  componentOf(ref: string): TypeId | undefined;
  /** The component schemas in document order: name and id. */
  components(): ReadonlyArray<{ name: string; id: TypeId }>;
  /** Sets `hint.owner` on inline decls once operation keys are final: owner token to key. */
  setOwnerKeys(keys: ReadonlyMap<string, OperationKey>): void;
  /** Registers an inline decl the lowerer built itself (a Swagger 2 form body). */
  declareInline(site: TypeSite, shape: Shape, pointer: JsonPointer): TypeId;
  /** Removes every inline decl an owner registered: the operation was refused. */
  discardOwner(owner: string): void;
}

export interface TypeTableOptions extends LowerDiagnosticOptions {
  readonly sink?: DiagnosticSink;
  /** Default true. False leaves owner type names (x-fern-type-name, x-speakeasy-name-override) unread. */
  readonly readOwnerHints?: boolean;
}

export function createTypeTable(doc: SourceDocument, options: TypeTableOptions = {}): LoweringTypeTable {
  return new Table(doc, options.sink ?? new DiagnosticSink(doc.dialect, options), options.readOwnerHints !== false);
}

const SCALAR_UNKNOWN: Scalar = { kind: "unknown" };

/** Keys beside `$ref` that would change the shape if they were read (v1's REF_SHAPE_SIBLINGS). */
const REF_SHAPE_SIBLINGS = ["type", "properties", "required", "items", "allOf", "oneOf", "anyOf", "enum", "const", "additionalProperties"];
/** Annotations beside `$ref`: a use site has nowhere to keep them unless the caller took them first. */
const REF_ANNOTATIONS = ["title", "description", "example", "examples", "default", "deprecated", "externalDocs", "readOnly", "writeOnly"];
const STRING_CONSTRAINTS = ["minLength", "maxLength", "pattern"] as const;
const NUMBER_CONSTRAINTS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"] as const;
const ARRAY_CONSTRAINTS = ["minItems", "maxItems", "uniqueItems"] as const;
const ALL_CONSTRAINTS = [...STRING_CONSTRAINTS, ...NUMBER_CONSTRAINTS, ...ARRAY_CONSTRAINTS];

/** What lowering one node gives before the table decides whether it is a decl. */
interface Lowered {
  nullable: boolean;
  /** The node is a `$ref` (or resolves to one) to a component decl. */
  ref?: TypeRef;
  scalar?: Scalar;
  shape?: Shape;
  doc?: Doc;
  examples?: JsonValue[];
  default?: JsonValue;
  deprecated?: Deprecation;
}

/** How one allOf member can take part in a merge, read from the document without lowering anything. */
type MergePlan =
  | { kind: "fields"; cursor: NodeCursor; raw: JsonObject; site: TypeSite; own?: boolean }
  | { kind: "component"; id: TypeId; cursor: NodeCursor }
  | { kind: "constraint"; required: string[]; cursor: NodeCursor }
  | { kind: "nested"; parts: MergePlan[]; cursor: NodeCursor; ref?: boolean }
  | { kind: "other" };

class Table implements LoweringTypeTable {
  readonly diagnostics: Diagnostic[] = [];
  private readonly decls = new Map<TypeId, OpenDecl>();
  private readonly componentPointers = new Map<string, TypeId>();
  private readonly componentList: Array<{ name: string; id: TypeId; pointer: JsonPointer }> = [];
  private readonly componentById = new Map<TypeId, { name: string; id: TypeId; pointer: JsonPointer }>();
  private readonly lowering = new Set<TypeId>();
  private readonly lowered = new Set<TypeId>();
  /** The own fields of a component that is a union with sibling properties (a discriminated base), by id. */
  private readonly baseFields = new Map<TypeId, MemberFields>();
  private readonly deepRefs: string[] = [];
  /** The owner token each inline decl was registered under. */
  private readonly owners = new Map<TypeId, string>();
  private declared = false;
  private finished: ReadonlyMap<TypeId, TypeDecl> | undefined;

  constructor(readonly doc: SourceDocument, readonly sink: DiagnosticSink, private readonly ownerHints = true) {}

  declareComponents(): void {
    if (this.declared) return;
    this.declared = true;
    const root = this.doc.root;
    const components = isRecord(root.components) ? root.components : undefined;
    // v1 reads components.schemas, or Swagger 2 definitions when there is no components.schemas.
    const table = components && isRecord(components.schemas)
      ? { schemas: components.schemas, base: ["components", "schemas"] }
      : isRecord(root.definitions)
        ? { schemas: root.definitions, base: ["definitions"] }
        : undefined;
    if (!table) return;
    for (const name of Object.keys(table.schemas)) {
      const id = componentTypeId(name);
      const pointer = pointerChild("#", ...table.base, name);
      this.componentPointers.set(pointer, id);
      const entry = { name, id, pointer };
      this.componentList.push(entry);
      this.componentById.set(id, entry);
      // Placeholder now, so the map lists components in document order whatever order they finish in.
      this.decls.set(id, undefined as unknown as OpenDecl);
    }
  }

  components(): ReadonlyArray<{ name: string; id: TypeId }> {
    return this.componentList;
  }

  componentOf(ref: string): TypeId | undefined {
    return this.componentPointers.get(ref);
  }

  lookup(id: TypeId): TypeDecl | undefined {
    return this.decls.get(id);
  }

  lowerComponents(): void {
    this.declareComponents();
    for (const component of this.componentList) this.lowerComponent(component.id);
  }

  setOwnerKeys(keys: ReadonlyMap<string, OperationKey>): void {
    for (const [id, owner] of this.owners) {
      const key = keys.get(owner);
      const decl = this.decls.get(id);
      if (key && decl) decl.hint = { ...decl.hint, owner: key };
    }
  }

  declareInline(site: TypeSite, shape: Shape, pointer: JsonPointer): TypeId {
    const id = this.uniqueInlineId(site);
    this.owners.set(id, site.owner);
    this.decls.set(id, { id, origin: "inline", hint: { role: site.role, words: site.words }, shape, nullable: false, pointer, structural: "sha256:" as TypeDecl["structural"] });
    return id;
  }

  discardOwner(owner: string): void {
    for (const [id, token] of this.owners) {
      if (token !== owner) continue;
      this.decls.delete(id);
      this.owners.delete(id);
    }
  }

  use(cursor: NodeCursor, site: TypeSite): Use {
    this.declareComponents();
    const lowered = this.lowerAt(cursor, site);
    // An inline shape can carry an owner type name too (Fern documents x-fern-type-name on any schema).
    const hints = this.ownerHints && lowered.shape && !lowered.ref && !lowered.scalar ? readTypeHints(cursor) : undefined;
    return this.useOf(lowered, cursor.pointer, site, hints);
  }

  finish(): ReadonlyMap<TypeId, TypeDecl> {
    if (this.finished) return this.finished;
    for (const [id, decl] of this.decls) {
      if (!decl) throw new Error(`type table: component ${id} was declared and never lowered`);
      decl.structural = structuralDigest(decl);
      LOWERED_STRUCTURAL.set(decl.shape, { nullable: decl.nullable, digest: decl.structural });
    }
    for (const [id, first] of sameAsGroups(this.decls.values())) this.decls.get(id)!.sameAs = first;
    for (const decl of this.decls.values()) deepFreeze(decl);
    this.diagnostics.push(...this.sink.collect());
    this.finished = this.decls as ReadonlyMap<TypeId, TypeDecl>;
    return this.finished;
  }

  /* ---------------------------------------------------------------- */

  private lowerComponent(id: TypeId): void {
    if (this.lowered.has(id) || this.lowering.has(id)) return;
    const component = this.componentById.get(id);
    if (!component) return;
    this.lowering.add(id);
    const cursor = cursorAt(this.doc, component.pointer, "schema");
    const site: TypeSite = { owner: componentOwner(component.name), steps: [], role: "component", words: [component.name] };
    const lowered = this.lowerAt(cursor, site);
    const hints = this.ownerHints ? readTypeHints(cursor) : undefined;
    let shape: Shape;
    let nullable = lowered.nullable;
    if (lowered.ref) {
      shape = { kind: "alias", target: lowered.ref };
      nullable = false;
    } else if (lowered.scalar) {
      shape = { kind: "scalar", scalar: lowered.scalar };
    } else {
      shape = lowered.shape!;
    }
    this.decls.set(id, {
      id,
      origin: "component",
      hint: { authored: component.name, role: "component", words: [component.name] },
      shape,
      nullable,
      ...(lowered.doc ? { doc: lowered.doc } : {}),
      ...(lowered.examples ? { examples: lowered.examples } : {}),
      ...(lowered.default !== undefined ? { default: lowered.default } : {}),
      ...(lowered.deprecated ? { deprecated: lowered.deprecated } : {}),
      ...(hints ? { hints } : {}),
      pointer: component.pointer,
      structural: "sha256:" as TypeDecl["structural"],
    });
    this.lowering.delete(id);
    this.lowered.add(id);
  }

  private useOf(lowered: Lowered, origin: JsonPointer, site: TypeSite, hints?: TypeHints): Use {
    if (lowered.ref) return { ...lowered.ref, nullable: lowered.ref.nullable || lowered.nullable };
    if (lowered.scalar) {
      return {
        scalar: lowered.scalar,
        nullable: lowered.nullable,
        origin,
        ...(lowered.default !== undefined ? { default: lowered.default } : {}),
        ...(lowered.examples ? { examples: lowered.examples } : {}),
      } satisfies ScalarUse;
    }
    const id = this.uniqueInlineId(site);
    const hint: NameHint = { role: site.role, words: site.words };
    this.owners.set(id, site.owner);
    this.decls.set(id, {
      id,
      origin: "inline",
      hint,
      shape: lowered.shape!,
      nullable: false,
      ...(lowered.doc ? { doc: lowered.doc } : {}),
      ...(lowered.examples ? { examples: lowered.examples } : {}),
      ...(lowered.default !== undefined ? { default: lowered.default } : {}),
      ...(lowered.deprecated ? { deprecated: lowered.deprecated } : {}),
      ...(hints ? { hints } : {}),
      pointer: origin,
      structural: "sha256:" as TypeDecl["structural"],
    });
    return { id, nullable: lowered.nullable, origin };
  }

  /** A site is lowered once; a second shape at the same breadcrumb (a document that reaches one site twice) gets "~n". */
  private uniqueInlineId(site: TypeSite): TypeId {
    const base = inlineTypeId(site);
    if (!this.decls.has(base)) return base;
    for (let n = 2; ; n += 1) {
      const id = `${base}~${n}` as TypeId;
      if (!this.decls.has(id)) return id;
    }
  }

  /** The node at `cursor`, as v1's schemaFromOpenApi reads it. Reports the node's leftover keywords. */
  private lowerAt(cursor: NodeCursor, site: TypeSite, forcedType?: string): Lowered {
    const raw = this.doc.get(cursor.pointer);
    if (!isRecord(raw)) return { nullable: false, scalar: SCALAR_UNKNOWN };
    const out = this.lowerRecord(cursor, raw, site, forcedType);
    if (!forcedType) {
      this.leftovers(cursor);
      this.sink.rest(cursor);
    }
    return out;
  }

  /**
   * Keywords that mean nothing for the kind the node was read as: a constraint
   * for another type is not enforced (schema.constraints, as v1 named it),
   * `required` beside no object constrains nothing, and readOnly or writeOnly
   * where no field carries it is named as v1 named it.
   */
  private leftovers(cursor: NodeCursor): void {
    for (const key of cursor.rest()) {
      if ((ALL_CONSTRAINTS as readonly string[]).includes(key)) {
        cursor.take(key);
        this.sink.add({ code: "schema.constraints", pointer: pointerChild(cursor.pointer, key), detail: key });
      } else if (key === "required") {
        cursor.take(key);
      } else if (key === "readOnly" || key === "writeOnly") {
        cursor.take(key);
        this.sink.add({ code: "schema.readWriteOnly", pointer: pointerChild(cursor.pointer, key), detail: key });
      }
    }
  }

  private lowerRecord(cursor: NodeCursor, source: JsonObject, site: TypeSite, forcedType?: string): Lowered {
    const raw: JsonObject = forcedType ? { ...source, type: forcedType, nullable: undefined, "x-nullable": undefined } : source;
    if (typeof raw.$ref === "string") return this.lowerRef(cursor, raw, site);

    const annotations = this.annotations(cursor, raw);
    const choicesKey = raw.oneOf !== undefined && raw.oneOf !== null ? "oneOf" : "anyOf";
    const choices = raw[choicesKey];
    // `{ properties: {a, b}, anyOf: [{ required: [a] }, { required: [b] }] }`: the object is the shape, the arms say which fields must be present.
    const constraintArms = Array.isArray(choices) && choices.length > 0 && choices.every(isConstraintOnlySchema)
      && (raw.type === "object" || (isRecord(raw.properties) && Object.keys(raw.properties).length > 0));
    const nullable = raw.nullable === true || raw["x-nullable"] === true || raw.type === "null"
      || (Array.isArray(raw.type) && raw.type.includes("null"))
      || (Array.isArray(raw.enum) && raw.enum.includes(null))
      || (!constraintArms && Array.isArray(choices) && choices.some((item) => isRecord(item) && item.type === "null"));
    if (!forcedType) {
      cursor.take("nullable");
      cursor.take("x-nullable");
    }
    const finished = (lowered: Omit<Lowered, "nullable" | "doc" | "examples" | "default" | "deprecated">): Lowered => ({ nullable, ...annotations, ...lowered });

    if (constraintArms) {
      cursor.take(choicesKey);
      const requiredOneOf = (choices as unknown[]).map((arm) => (isRecord(arm) && Array.isArray(arm.required) ? arm.required.filter((name): name is string => typeof name === "string") : []));
      if ((choices as unknown[]).some((arm) => isRecord(arm) && Object.keys(arm).some((key) => key !== "required" && key !== "description" && key !== "title"))) {
        this.sink.add({ code: "schema.constraintUnion", pointer: pointerChild(cursor.pointer, choicesKey), detail: choicesKey });
      }
      const objectTyped = raw.type === undefined || raw.type === "object"
        || (Array.isArray(raw.type) && raw.type.filter((entry) => entry !== "null").every((entry) => entry === "object"));
      if (objectTyped) {
        cursor.take("type");
        return finished({ shape: this.objectShape(cursor, raw, site, requiredOneOf.some((group) => group.length) ? requiredOneOf : undefined) });
      }
      // Another type beside properties and constraint arms: v1 read the schema without its arms, so the type decides the shape.
    }

    if (!constraintArms && (Array.isArray(raw.oneOf) || Array.isArray(raw.anyOf))) {
      const mode = Array.isArray(raw.oneOf) ? "oneOf" : "anyOf";
      const list = raw[mode] as unknown[];
      cursor.take(mode);
      // The arms carry the types. Properties beside them are a discriminated base's own fields; a use of the union reads only the arms.
      cursor.take("type");
      if (isRecord(raw.properties) || raw.type === "object") {
        for (const key of ["properties", "required", "type", "additionalProperties"]) cursor.take(key);
        this.sink.add({ code: "schema.unionSiblings", pointer: cursor.pointer });
      }
      const variants: Use[] = [];
      list.forEach((item, index) => {
        if (isRecord(item) && item.type === "null") return;
        variants.push(this.childUse(cursor, mode, index, childSite(site, `${mode}.${index}`)));
      });
      const discriminator = this.discriminatorOf(cursor, raw, variants);
      return finished({ shape: { kind: "union", variants, mode, ...(discriminator ? { discriminator } : {}) } });
    }

    if (Array.isArray(raw.allOf) && raw.allOf.length > 0) return this.lowerAllOf(cursor, raw, site, nullable, annotations);
    if (Array.isArray(raw.allOf)) cursor.take("allOf");

    if (Array.isArray(raw.type)) {
      const kinds = [...new Set(raw.type.filter((type): type is string => typeof type === "string" && type !== "null"))];
      if (kinds.length > 1) {
        cursor.take("type");
        const variants = kinds.map((kind) => this.useOf(this.lowerRecord(cursor, raw, childSite(site, `type.${breadcrumbName(kind)}`), kind), cursor.pointer, childSite(site, `type.${breadcrumbName(kind)}`)));
        return finished({ shape: { kind: "union", variants, mode: "typeArray" } });
      }
    }
    const type = Array.isArray(raw.type) ? raw.type.find((entry) => entry !== "null") : raw.type;
    if (raw.type !== undefined && !forcedType) cursor.take("type");
    // `items`, `properties` and `additionalProperties` beside a scalar type apply to no value of that type
    // (JSON Schema): the declared type wins, as in v1, and there is nothing to carry.
    if (!forcedType && (type === "string" || type === "integer" || type === "number" || type === "boolean")) {
      for (const key of ["items", "properties", "additionalProperties"]) if (raw[key] !== undefined) cursor.take(key);
    }

    if (type === "array" || (!type && Array.isArray(raw.prefixItems))) return finished({ shape: this.arrayShape(cursor, raw, site) });

    const patterned = isRecord(raw.patternProperties) && Object.keys(raw.patternProperties).length > 0;
    if (type === "object" || (!type && (raw.properties || patterned))) return finished({ shape: this.objectShape(cursor, raw, site) });

    if (type === "integer") return finished(this.integerOrEnum(cursor, raw, site));
    if (type === "number") return finished(this.numberOrEnum(cursor, raw));
    if (type === "boolean") {
      const values = Array.isArray(raw.enum) ? raw.enum.filter((value) => value !== null) : [];
      cursor.take("enum");
      if (typeof raw.const === "boolean") {
        cursor.take("const");
        return finished({ scalar: { kind: "literal", value: raw.const } });
      }
      if (values.length === 1 && typeof values[0] === "boolean") return finished({ scalar: { kind: "literal", value: values[0] } });
      return finished({ scalar: { kind: "boolean" } });
    }
    if (!type && (typeof raw.const === "number" || typeof raw.const === "boolean")) {
      cursor.take("const");
      return finished({ scalar: { kind: "literal", value: raw.const } });
    }
    const members = Array.isArray(raw.enum) ? raw.enum.filter((value) => value !== null) : [];
    if (!type && members.length && !members.some((value) => typeof value === "string")) {
      if (members.every((value) => typeof value === "boolean")) {
        cursor.take("enum");
        return finished({ scalar: members.length === 1 ? { kind: "literal", value: members[0] as boolean } : { kind: "boolean" } });
      }
      if (members.every((value) => typeof value === "number")) {
        cursor.take("enum");
        const base = members.every((value) => Number.isInteger(value)) ? "integer" : "number";
        return finished({ shape: { kind: "enum", base, values: members as number[], open: false } });
      }
    }
    const contentFormat = this.contentFormat(cursor, raw);
    const extensible = Array.isArray(raw["x-extensible-enum"]) ? raw["x-extensible-enum"].filter((value): value is string => typeof value === "string") : [];
    if (type === "string" || raw.enum || typeof raw.const === "string" || (!type && contentFormat)) {
      const format = typeof raw.format === "string" && raw.format ? raw.format : contentFormat?.format;
      if (raw.format !== undefined) cursor.take("format");
      const stringEnum = Array.isArray(raw.enum)
        ? raw.enum.filter((value): value is string => typeof value === "string")
        : undefined;
      if (raw.enum !== undefined) cursor.take("enum");
      if (Array.isArray(raw.enum) && raw.enum.some((value) => value !== null && typeof value !== "string")) {
        this.sink.add({ code: "schema.mixedEnum", pointer: pointerChild(cursor.pointer, "enum") });
      }
      const constraints = this.takeConstraints(cursor, raw, "string");
      if (stringEnum && stringEnum.length) {
        if (typeof raw.const === "string") cursor.take("const");
        return finished({ shape: { kind: "enum", base: "string", values: stringEnum, open: false, ...(format ? { format } : {}) } });
      }
      if (typeof raw.const === "string" && !stringEnum) {
        cursor.take("const");
        return finished({ scalar: { kind: "literal", value: raw.const } });
      }
      if (extensible.length) {
        cursor.take("x-extensible-enum");
        return finished({ shape: { kind: "enum", base: "string", values: extensible, open: true, ...(format ? { format } : {}) } });
      }
      if (format === "binary" || contentFormat?.binary) {
        return finished({ scalar: { kind: "binary", ...(contentFormat?.media ? { media: contentFormat.media } : {}) } });
      }
      return finished({ scalar: { kind: "string", ...(format ? { format } : {}), ...(constraints ? { constraints: constraints as StringConstraints } : {}) } });
    }
    if (type === "null") return finished({ scalar: { kind: "null" } });
    return finished({ scalar: type === undefined ? SCALAR_UNKNOWN : { kind: "unknown", reason: `type ${String(type)} is not modeled` } });
  }

  /** `$ref`: a component is a TypeRef; any other pointer is lowered in place; nothing there is unknown. */
  private lowerRef(cursor: NodeCursor, raw: JsonObject, site: TypeSite): Lowered {
    const ref = raw.$ref as string;
    cursor.take("$ref");
    const nullable = raw.nullable === true || raw["x-nullable"] === true;
    cursor.take("nullable");
    cursor.take("x-nullable");
    const siblings = REF_SHAPE_SIBLINGS.filter((key) => key in raw);
    if (siblings.length) {
      for (const key of siblings) cursor.take(key);
      this.sink.add({ code: "schema.refSiblings", pointer: cursor.pointer, detail: siblings.join(", ") });
    }
    for (const key of REF_ANNOTATIONS) cursor.take(key);
    const component = this.componentOf(ref);
    if (component) return { nullable: false, ref: { id: component, nullable, origin: cursor.pointer } };
    if (ref.startsWith("#")) {
      const target = pointerGet(this.doc.root, ref);
      if (isRecord(target)) {
        if (this.deepRefs.includes(ref)) {
          return { nullable, scalar: { kind: "unknown", reason: `$ref ${ref} refers to itself` } };
        }
        this.deepRefs.push(ref);
        try {
          const inner = this.lowerAt(cursorAt(this.doc, (ref === "#/" ? "#" : ref) as JsonPointer, "schema"), site);
          return { ...inner, nullable: inner.nullable || nullable };
        } finally {
          this.deepRefs.pop();
        }
      }
      this.sink.add({ code: "ref.unresolved", pointer: cursor.pointer, detail: ref });
    } else {
      this.sink.add({ code: /^https?:\/\//i.test(ref) ? "ref.remote" : "ref.file", pointer: cursor.pointer, detail: ref });
    }
    return { nullable, scalar: { kind: "unknown", reason: `${UNRESOLVED_REF} ${ref}` } };
  }

  /** title, description, examples, default, deprecated, externalDocs: what any node may carry. */
  private annotations(cursor: NodeCursor, raw: JsonObject): Pick<Lowered, "doc" | "examples" | "default" | "deprecated"> {
    const doc: Doc = {};
    const title = cursor.take<unknown>("title");
    if (typeof title === "string" && title) doc.title = title;
    const description = cursor.take<unknown>("description");
    if (typeof description === "string" && description) doc.description = description;
    const external = cursor.take<unknown>("externalDocs");
    if (isRecord(external) && typeof external.url === "string") doc.externalDocs = external.url;
    const examples: JsonValue[] = [];
    if (raw.example !== undefined) examples.push(cursor.take("example") as JsonValue);
    const list = cursor.take<unknown>("examples");
    if (Array.isArray(list)) examples.push(...(list as JsonValue[]));
    const fallback = cursor.take<JsonValue>("default");
    const deprecated = cursor.take<unknown>("deprecated") === true ? { pointer: pointerChild(cursor.pointer, "deprecated") } : undefined;
    return {
      ...(Object.keys(doc).length ? { doc } : {}),
      ...(examples.length ? { examples } : {}),
      ...(fallback !== undefined ? { default: fallback } : {}),
      ...(deprecated ? { deprecated } : {}),
    };
  }

  private childUse(cursor: NodeCursor, keyword: string, index: string | number | undefined, site: TypeSite): Use {
    const child = cursor.child(keyword, "schema", index);
    if (!child) return { scalar: SCALAR_UNKNOWN, nullable: false, origin: index === undefined ? pointerChild(cursor.pointer, keyword) : pointerChild(cursor.pointer, keyword, index) };
    return this.use(child, site);
  }

  private discriminatorOf(cursor: NodeCursor, raw: JsonObject, variants: readonly Use[]): { property: string; mapping: Record<string, TypeId> } | undefined {
    const value = raw.discriminator;
    if (typeof value === "string") {
      // The Swagger 2 shape (a bare property name, no mapping) written in an OpenAPI 3 document: named, as v1 named it.
      cursor.take("discriminator");
      this.sink.add({ code: "schema.discriminatorName", pointer: pointerChild(cursor.pointer, "discriminator"), detail: value });
      return undefined;
    }
    if (!isRecord(value) || typeof value.propertyName !== "string" || !value.propertyName) return undefined;
    cursor.take("discriminator");
    const mapping: Record<string, TypeId> = {};
    if (isRecord(value.mapping)) {
      for (const [tag, target] of Object.entries(value.mapping)) {
        if (typeof target !== "string") continue;
        mapping[tag] = this.componentOf(target) ?? componentTypeId(target.split("/").at(-1) ?? target);
      }
    }
    if (!Object.keys(mapping).length) {
      // OpenAPI's implicit mapping: each arm that is a component (or a titled inline object) answers to its name.
      for (const variant of variants) {
        if (!("id" in variant)) continue;
        const name = this.implicitTag(variant.id);
        if (name) mapping[name] = variant.id;
      }
    }
    return { property: value.propertyName, mapping };
  }

  /** The name a discriminator arm answers to with no mapping: what v1 read as the arm's name. */
  private implicitTag(id: TypeId): string | undefined {
    if (this.componentById.has(id)) {
      // A component that is not an object has no name in v1's tree (it was inlined), unless it was cut at a cycle.
      this.lowerComponent(id);
      if (this.lowering.has(id)) return id.slice(2);
      return objectLike(this.decls.get(id)?.shape, (target) => this.decls.get(target)) ? id.slice(2) : undefined;
    }
    const decl = this.decls.get(id);
    return decl && decl.shape.kind === "object" ? decl.doc?.title : undefined;
  }

  private arrayShape(cursor: NodeCursor, raw: JsonObject, site: TypeSite): Shape {
    const constraints = this.takeConstraints(cursor, raw, "array") as ArrayConstraints | undefined;
    if (Array.isArray(raw.prefixItems) && raw.prefixItems.length) {
      cursor.take("prefixItems");
      const prefix = raw.prefixItems.map((_item, index) => this.childUse(cursor, "prefixItems", index, childSite(site, `prefix.${index}`)));
      const rest = isRecord(raw.items) ? this.childUse(cursor, "items", undefined, childSite(site, "items")) : undefined;
      if (!rest) cursor.take("items");
      return { kind: "tuple", prefix, ...(rest ? { rest } : {}) };
    }
    cursor.take("prefixItems");
    const items = raw.items !== undefined
      ? this.childUse(cursor, "items", undefined, childSite(site, "items"))
      : { scalar: SCALAR_UNKNOWN, nullable: false, origin: pointerChild(cursor.pointer, "items") };
    return { kind: "array", items, ...(constraints ? { constraints } : {}) };
  }

  private objectShape(cursor: NodeCursor, raw: JsonObject, site: TypeSite, requiredOneOf?: string[][]): Shape {
    const props = isRecord(raw.properties) ? raw.properties : {};
    cursor.take("properties");
    const patterned = isRecord(raw.patternProperties) && Object.keys(raw.patternProperties).length > 0;
    const declared = Array.isArray(raw.required) ? raw.required.filter((name): name is string => typeof name === "string") : [];
    cursor.take("required");
    const fields = Object.keys(props).map((name) => this.field(cursor, name, declared.includes(name), site));
    const extra = this.extraOf(cursor, raw, site, patterned, fields.length === 0);
    if (extra.map) {
      return { kind: "map", values: extra.map.values, ...(extra.map.keys ? { keys: extra.map.keys } : {}) };
    }
    const undeclared = [...new Set(declared.filter((name) => !Object.hasOwn(props, name)))];
    // `enum: [null]` beside an object says only that the value may be null, which the use already reads as nullable.
    if (Array.isArray(raw.enum) && raw.enum.length > 0 && raw.enum.every((value) => value === null)) cursor.take("enum");
    // A discriminator on an object with no oneOf or anyOf: a polymorphic base. Only an explicit mapping names its subtypes.
    const discriminator = this.discriminatorOf(cursor, raw, []);
    return {
      kind: "object",
      fields,
      extra: extra.extra,
      ...(requiredOneOf ? { requiredOneOf } : {}),
      ...(undeclared.length ? { requiredUndeclared: undeclared } : {}),
      ...(discriminator ? { discriminator } : {}),
    };
  }

  /** additionalProperties and patternProperties: closed, open, typed extra keys, or a map when nothing else is declared. */
  private extraOf(cursor: NodeCursor, raw: JsonObject, site: TypeSite, patterned: boolean, noFields: boolean): {
    extra: "closed" | "open" | { values: Use };
    map?: { values: Use; keys?: { pattern?: string } };
  } {
    const additional = raw.additionalProperties;
    const requiredNames = Array.isArray(raw.required) && raw.required.length > 0;
    let extra: "closed" | "open" | { values: Use } = additional === false ? "closed" : "open";
    let map: { values: Use; keys?: { pattern?: string } } | undefined;
    if (isRecord(additional) && Object.keys(additional).length > 0) {
      const values = this.childUse(cursor, "additionalProperties", undefined, childSite(site, "values"));
      if (noFields && !patterned && !requiredNames) map = { values };
      else extra = { values };
    } else {
      cursor.take("additionalProperties");
    }
    if (patterned) {
      const patterns = Object.keys(raw.patternProperties as JsonObject);
      if (noFields && !map && additional === undefined && patterns.length === 1 && !requiredNames) {
        const values = this.childUse(cursor, "patternProperties", patterns[0]!, childSite(site, "values"));
        map = { values, keys: { pattern: patterns[0]! } };
      } else {
        // Keys the schema does not name are admitted; their pattern is not carried.
        cursor.take("patternProperties");
        if (extra === "closed") extra = "open";
        this.sink.add({ code: "schema.patternProperties", pointer: pointerChild(cursor.pointer, "patternProperties"), detail: patterns.join(", ") });
      }
    }
    return { extra, ...(map ? { map } : {}) };
  }

  private field(cursor: NodeCursor, name: string, required: boolean, site: TypeSite): Field {
    const child = cursor.child("properties", "schema", name);
    const pointer = pointerChild(cursor.pointer, "properties", name);
    const fieldSite = childSite(site, `p.${breadcrumbName(name)}`, name);
    if (!child) return { wire: name, type: { scalar: SCALAR_UNKNOWN, nullable: false, origin: pointer }, required, access: "readWrite", pointer };
    // The field's doc: its own description, else (for a `$ref`) the referenced schema's, as v1 read it.
    const own = child.take<unknown>("description");
    const description = typeof own === "string" && own ? own : this.refDescription(pointer);
    // readOnly may sit on the property or on one of its allOf members ({ allOf: [{ $ref }, { readOnly: true }] }).
    const raw = this.doc.get(pointer);
    const members = isRecord(raw) && Array.isArray(raw.allOf) ? raw.allOf.filter(isRecord) : [];
    const readOnly = child.take<unknown>("readOnly") === true || members.some((member) => member.readOnly === true);
    const writeOnly = child.take<unknown>("writeOnly") === true || members.some((member) => member.writeOnly === true);
    const deprecated = this.doc.get(pointerChild(pointer, "deprecated")) === true;
    const type = this.use(child, fieldSite);
    return {
      wire: name,
      type,
      required,
      access: readOnly && !writeOnly ? "readOnly" : writeOnly && !readOnly ? "writeOnly" : "readWrite",
      ...("scalar" in type && type.default !== undefined ? { default: type.default } : {}),
      ...("scalar" in type && type.examples ? { examples: type.examples } : {}),
      ...(typeof description === "string" && description ? { doc: { description } } : {}),
      ...(deprecated ? { deprecated: { pointer: pointerChild(pointer, "deprecated") } } : {}),
      pointer,
    };
  }

  /** The description of the schema a `$ref` at `pointer` names, one level down. */
  private refDescription(pointer: JsonPointer): string | undefined {
    const raw = this.doc.get(pointer);
    if (!isRecord(raw) || typeof raw.$ref !== "string" || !raw.$ref.startsWith("#")) return undefined;
    const target = pointerGet(this.doc.root, raw.$ref, { intoArrays: false });
    return isRecord(target) && typeof target.description === "string" && target.description ? target.description : undefined;
  }

  private integerOrEnum(cursor: NodeCursor, raw: JsonObject, _site: TypeSite): Pick<Lowered, "scalar" | "shape"> {
    const written = typeof raw.format === "string" ? raw.format : undefined;
    const format = written === "unixtime" ? "unix-time" : written;
    const known = format === "int32" || format === "int64" || format === "unix-time";
    cursor.take("format");
    if (written !== undefined && !known) this.sink.add({ code: "schema.integerFormat", pointer: pointerChild(cursor.pointer, "format"), detail: written });
    const constraints = this.takeConstraints(cursor, raw, "number") as NumberConstraints | undefined;
    const values = Array.isArray(raw.enum) ? raw.enum.filter((value): value is number => typeof value === "number") : [];
    if (raw.enum !== undefined) cursor.take("enum");
    if (typeof raw.const === "number") {
      cursor.take("const");
      return { scalar: { kind: "literal", value: raw.const } };
    }
    if (values.length) return { shape: { kind: "enum", base: "integer", values, open: false } };
    return { scalar: { kind: "integer", format: known ? (format as "int32" | "int64" | "unix-time") : "unspecified", ...(constraints ? { constraints } : {}) } };
  }

  private numberOrEnum(cursor: NodeCursor, raw: JsonObject): Pick<Lowered, "scalar" | "shape"> {
    const format = typeof raw.format === "string" && raw.format ? raw.format : undefined;
    cursor.take("format");
    const constraints = this.takeConstraints(cursor, raw, "number") as NumberConstraints | undefined;
    const values = Array.isArray(raw.enum) ? raw.enum.filter((value): value is number => typeof value === "number") : [];
    if (raw.enum !== undefined) cursor.take("enum");
    if (raw.const !== undefined) {
      // A number const is read as the bare number: a literal would not say whether 5 was written as a number or an integer.
      cursor.take("const");
      this.sink.add({ code: "schema.constValue", pointer: pointerChild(cursor.pointer, "const"), detail: "const" });
    }
    if (values.length) return { shape: { kind: "enum", base: "number", values, open: false, ...(format ? { format } : {}) } };
    return { scalar: { kind: "number", ...(format ? { format } : {}), ...(constraints ? { constraints } : {}) } };
  }

  /**
   * The constraints the graph carries, taken from the node. A constraint that does not fit the
   * kind (maxLength on an integer) is not enforced anywhere, so it is named as schema.constraints.
   */
  private takeConstraints(cursor: NodeCursor, raw: JsonObject, kind: "string" | "number" | "array"): StringConstraints | NumberConstraints | ArrayConstraints | undefined {
    const fits: readonly string[] = kind === "string" ? STRING_CONSTRAINTS : kind === "number" ? NUMBER_CONSTRAINTS : ARRAY_CONSTRAINTS;
    const out: Record<string, unknown> = {};
    for (const key of ALL_CONSTRAINTS) {
      if (!(key in raw) || raw[key] === undefined) continue;
      const value = cursor.take(key);
      if (!fits.includes(key)) {
        this.sink.add({ code: "schema.constraints", pointer: pointerChild(cursor.pointer, key), detail: key });
        continue;
      }
      if (key === "pattern" ? typeof value === "string" : key === "uniqueItems" ? value === true : typeof value === "number") out[key] = value;
    }
    return Object.keys(out).length ? (out as StringConstraints) : undefined;
  }

  /** contentEncoding and contentMediaType, as v1 read them: base64 content is "byte", non-text media is binary. */
  private contentFormat(cursor: NodeCursor, raw: JsonObject): { format?: string; binary?: boolean; media?: string } | undefined {
    const encoding = typeof raw.contentEncoding === "string" ? raw.contentEncoding.toLowerCase() : "";
    const mediaRaw = typeof raw.contentMediaType === "string" ? raw.contentMediaType : "";
    if (raw.contentEncoding !== undefined) cursor.take("contentEncoding");
    if (raw.contentMediaType !== undefined) cursor.take("contentMediaType");
    if (encoding === "base64" || encoding === "base64url") return { format: "byte" };
    const media = (mediaRaw.split(";")[0] ?? "").trim().toLowerCase();
    if (!media || media.startsWith("text/") || /(^|[/+])json$/.test(media) || /(^|[/+])xml$/.test(media)) return undefined;
    return { format: "binary", binary: true, media: mediaRaw };
  }

  /* ---------------------------------------------------------------- allOf */

  private lowerAllOf(cursor: NodeCursor, raw: JsonObject, site: TypeSite, nullable: boolean, annotations: Pick<Lowered, "doc" | "examples" | "default" | "deprecated">): Lowered {
    const members = raw.allOf as unknown[];
    cursor.take("allOf");
    // The members carry the type; v1 read none of the keywords beside allOf.
    cursor.take("type");
    // Properties or required names beside allOf are one more member (v1 read only the allOf).
    const siblings = isRecord(raw.properties) || (Array.isArray(raw.required) && raw.required.length > 0);
    if (members.length === 1 && !siblings) {
      const member = cursor.child("allOf", "schema", 0);
      if (!member) return { nullable: false, scalar: SCALAR_UNKNOWN };
      const plan = this.mergePlan(member, site);
      // A discriminated base contributes its own fields, not its union of subtypes (v1's allOfPartSchema).
      if ((plan.kind === "fields" && this.isBase(plan.raw)) || (plan.kind === "component" && this.baseOf(plan.id))) {
        return { nullable, ...annotations, shape: this.holderDiscriminator(cursor, raw, [plan], this.mergedShape([plan])) };
      }
      // allOf with one member is that member: a ref stays a ref, an inline shape is lowered at this site.
      const inner = this.lowerAt(member, site);
      if (inner.ref) return { nullable: false, ref: { ...inner.ref, nullable: nullable || inner.ref.nullable } };
      if (inner.shape) return { ...inner, doc: inner.doc ?? annotations.doc, nullable };
      const unresolved = inner.scalar?.kind === "unknown" && inner.scalar.reason?.startsWith(UNRESOLVED_REF);
      return { ...inner, nullable: inner.nullable || (unresolved === true && nullable) };
    }
    const plans = members.map((_item, index): MergePlan => {
      const member = cursor.child("allOf", "schema", index);
      return member ? this.mergePlan(member, site) : { kind: "other" };
    });
    if (siblings) plans.push({ kind: "fields", cursor, raw, site, own: true });
    // One member beside members that only annotate or constrain it ({ allOf: [{ $ref: Url }, { format: uri }] }):
    // the shape is that member's (a component stays a ref), and the constraints are reported where they sit.
    // A member that adds required names changes the object, so that case is merged above.
    const shaped = plans.map((plan, index) => ({ plan, index })).filter(({ plan }) => plan.kind !== "constraint");
    const onlyAnnotations = plans.every((plan) => plan.kind !== "constraint" || plan.required.length === 0);
    const single = shaped.length === 1 ? shaped[0]!.plan : undefined;
    const plain = single && (single.kind === "other"
      || (single.kind === "component" && !this.baseOf(single.id))
      || (single.kind === "fields" && !single.own && !this.isBase(single.raw)));
    if (!siblings && plain && onlyAnnotations) {
      for (const plan of plans) {
        if (plan.kind === "constraint") this.finishMember(plan.cursor, false, "sits in an allOf member that only annotates another; the graph keeps the other member's shape, so it has no effect on the kit");
      }
      const member = cursor.child("allOf", "schema", shaped[0]!.index)!;
      const inner = this.lowerAt(member, site);
      if (inner.ref) return { nullable: false, ref: { ...inner.ref, nullable: nullable || inner.ref.nullable } };
      return { ...inner, doc: inner.doc ?? annotations.doc, nullable: nullable || inner.nullable };
    }
    if (plans.every((plan) => this.mergeable(plan))) return { nullable, ...annotations, shape: this.holderDiscriminator(cursor, raw, plans, this.mergedShape(plans)) };
    // A member that is not an object (a scalar, a union, a component still being lowered): read as a union of
    // the members, as v1 did. The graph's union has no allOf mode, so the decl says anyOf and a diagnostic says why.
    if (siblings) {
      for (const key of ["properties", "required", "additionalProperties", "type"]) cursor.take(key);
    }
    this.sink.semantic("schema.allOfConflict", "allOf members that are not all objects are read as a union of the members", pointerChild(cursor.pointer, "allOf"));
    const variants = members.map((_item, index) => this.childUse(cursor, "allOf", index, childSite(site, `allOf.${index}`)));
    const discriminator = this.discriminatorOf(cursor, raw, variants);
    return { nullable, ...annotations, shape: { kind: "union", variants, mode: "anyOf", ...(discriminator ? { discriminator } : {}) } };
  }

  /**
   * A discriminator written beside allOf members that merge into one object belongs to the merged object (v1 put it there).
   * With no mapping, each member that is a component answers to its name, as v1 mapped the parts.
   */
  private holderDiscriminator(cursor: NodeCursor, raw: JsonObject, plans: readonly MergePlan[], shape: Shape): Shape {
    if (shape.kind !== "object") return shape;
    const members = plans.flatMap((plan): Use[] => (plan.kind === "component" ? [{ id: plan.id, nullable: false, origin: plan.cursor.pointer }] : []));
    const discriminator = this.discriminatorOf(cursor, raw, members);
    return discriminator ? { ...shape, discriminator } : shape;
  }

  /** A union with its own properties: a discriminated base whose arms extend it. */
  private isBase(raw: JsonObject): boolean {
    return (Array.isArray(raw.oneOf) || Array.isArray(raw.anyOf)) && isRecord(raw.properties);
  }

  private baseOf(id: TypeId): boolean {
    const component = this.componentById.get(id);
    if (!component) return false;
    const raw = this.doc.get(component.pointer);
    return isRecord(raw) && this.isBase(raw);
  }

  /** How one member takes part, read from the document. Components are lowered on demand; nothing inline is lowered yet. */
  private mergePlan(member: NodeCursor, site: TypeSite): MergePlan {
    const raw = this.doc.get(member.pointer);
    if (!isRecord(raw)) return { kind: "other" };
    if (typeof raw.$ref === "string") {
      const id = this.componentOf(raw.$ref);
      if (id) {
        if (this.baseOf(id)) return { kind: "component", id, cursor: member };
        this.lowerComponent(id);
        if (this.lowering.has(id)) return { kind: "other" };
        return objectLike(this.decls.get(id)?.shape, (target) => this.decls.get(target)) ? { kind: "component", id, cursor: member } : { kind: "other" };
      }
      if (raw.$ref.startsWith("#") && isRecord(pointerGet(this.doc.root, raw.$ref)) && !this.deepRefs.includes(raw.$ref)) {
        const target = cursorAt(this.doc, raw.$ref as JsonPointer, "schema");
        this.deepRefs.push(raw.$ref);
        try {
          const inner = this.mergePlan(target, site);
          return inner.kind === "other" ? inner : { kind: "nested", parts: [inner], cursor: member, ref: true };
        } finally {
          this.deepRefs.pop();
        }
      }
      return { kind: "other" };
    }
    if (this.isBase(raw)) return { kind: "fields", cursor: member, raw, site };
    if (Array.isArray(raw.allOf) && raw.allOf.length > 0 && !isRecord(raw.properties)) {
      const parts = raw.allOf.map((_item, index): MergePlan => {
        const child = member.child("allOf", "schema", index);
        return child ? this.mergePlan(child, site) : { kind: "other" };
      });
      return { kind: "nested", parts, cursor: member };
    }
    if (isConstraintOnlySchema(raw)) {
      return { kind: "constraint", required: Array.isArray(raw.required) ? raw.required.filter((name): name is string => typeof name === "string") : [], cursor: member };
    }
    const type = Array.isArray(raw.type) ? raw.type.find((entry) => entry !== "null") : raw.type;
    const patterned = isRecord(raw.patternProperties) && Object.keys(raw.patternProperties).length > 0;
    const choices = raw.oneOf ?? raw.anyOf;
    if (Array.isArray(choices) && !choices.every(isConstraintOnlySchema)) return { kind: "other" };
    // An untyped member that only says additionalProperties is an object constraint too.
    if (type === "object" || (!type && (raw.properties || patterned || raw.additionalProperties !== undefined))) return { kind: "fields", cursor: member, raw, site };
    return { kind: "other" };
  }

  private mergeable(plan: MergePlan): boolean {
    if (plan.kind === "nested") return plan.parts.every((part) => this.mergeable(part));
    return plan.kind !== "other";
  }

  /** One object from members that are all objects: fields in order (a later member's field wins), required united. */
  private mergedShape(plans: readonly MergePlan[]): Shape {
    const fields = new Map<string, Field>();
    const required = new Set<string>();
    const groups: string[][] = [];
    let open = false;
    let extraValues: Use | undefined;
    const take = (own: MemberFields): void => {
      for (const field of own.fields) {
        // A later member's field wins; a description it does not repeat is kept from the earlier one (v1 merged descriptions apart).
        const earlier = fields.get(field.wire);
        if (earlier && earlier !== field && !sameUse(earlier.type, field.type)) {
          this.sink.semantic("schema.allOfConflict", `allOf members declare ${field.wire} with different types; the last member's type is kept`, field.pointer);
        }
        fields.set(field.wire, earlier?.doc && !field.doc ? { ...field, doc: earlier.doc } : field);
      }
      for (const name of own.required) required.add(name);
      if (own.open) open = true;
      if (own.values && !extraValues) extraValues = own.values;
      if (own.groups) groups.push(...own.groups.map((group) => [...group]));
    };
    const addMerge = (plan: MergePlan): void => {
      if (plan.kind === "other") return;
      if (plan.kind === "nested") {
        if (!plan.ref) plan.cursor.take("allOf");
        for (const part of plan.parts) addMerge(part);
        this.finishMember(plan.cursor, plan.ref === true);
        return;
      }
      if (plan.kind === "constraint") {
        plan.cursor.take("required");
        for (const name of plan.required) required.add(name);
        this.finishMember(plan.cursor, false);
        return;
      }
      if (plan.kind === "component") {
        take(this.baseOf(plan.id) ? this.componentBaseFields(plan.id) : this.componentFields(plan.id));
        this.finishMember(plan.cursor, true);
        return;
      }
      take(this.inlineFields(plan.cursor, plan.raw, plan.site));
      if (!plan.own) this.finishMember(plan.cursor, false);
    };
    for (const plan of plans) addMerge(plan);
    const merged = [...fields.values()].map((field) => (required.has(field.wire) === field.required ? field : { ...field, required: required.has(field.wire) }));
    const undeclared = [...required].filter((name) => !fields.has(name));
    return {
      kind: "object",
      fields: merged,
      extra: extraValues ? { values: extraValues } : open ? "open" : "closed",
      ...(groups.length ? { requiredOneOf: groups } : {}),
      ...(undeclared.length ? { requiredUndeclared: undeclared } : {}),
    };
  }

  /**
   * A member's own annotations have no slot on the merged object; its leftover keywords are reported. With
   * `passedOver`, the keywords the graph would carry elsewhere are named with that reason (sink.passOver).
   */
  private finishMember(cursor: NodeCursor, ref: boolean, passedOver?: string): void {
    if (ref) {
      for (const key of ["$ref", "nullable", "x-nullable", ...REF_ANNOTATIONS]) cursor.take(key);
    } else {
      for (const key of ["title", "description", "example", "examples", "default", "deprecated", "externalDocs", "nullable", "x-nullable", "readOnly", "writeOnly", "required"]) cursor.take(key);
    }
    if (passedOver) this.sink.passOver(cursor, passedOver);
    this.sink.rest(cursor);
  }

  /** The fields an object member declares inline, lowered at the merged site. */
  private inlineFields(cursor: NodeCursor, raw: JsonObject, site: TypeSite): MemberFields {
    const props = isRecord(raw.properties) ? raw.properties : {};
    cursor.take("properties");
    cursor.take("required");
    if (raw.type === "object" || (Array.isArray(raw.type) && raw.type.includes("object"))) cursor.take("type");
    const declared = Array.isArray(raw.required) ? raw.required.filter((name): name is string => typeof name === "string") : [];
    const fields = Object.keys(props).map((name) => this.field(cursor, name, declared.includes(name), site));
    const patterned = isRecord(raw.patternProperties) && Object.keys(raw.patternProperties).length > 0;
    const additional = raw.additionalProperties;
    const open = additional !== false || patterned;
    if (this.isBase(raw)) {
      // A discriminated base contributes its own fields; its arms are the subtypes, not part of this object.
      for (const key of ["oneOf", "anyOf", "discriminator"]) cursor.take(key);
    }
    let values: Use | undefined;
    if (isRecord(additional) && Object.keys(additional).length > 0) values = this.childUse(cursor, "additionalProperties", undefined, childSite(site, "values"));
    else cursor.take("additionalProperties");
    if (patterned) {
      cursor.take("patternProperties");
      this.sink.add({ code: "schema.patternProperties", pointer: pointerChild(cursor.pointer, "patternProperties") });
    }
    // A closed member's required names are its own properties only (v1's rule for a closed object).
    return { fields, required: open ? declared : declared.filter((name) => name in props), open, ...(values ? { values } : {}) };
  }

  private componentFields(id: TypeId): MemberFields {
    let decl = this.decls.get(id);
    const seen = new Set<TypeId>();
    while (decl && decl.shape.kind === "alias" && "id" in decl.shape.target && !seen.has(decl.id)) {
      seen.add(decl.id);
      this.lowerComponent(decl.shape.target.id);
      decl = this.decls.get(decl.shape.target.id);
    }
    if (!decl) return { fields: [], required: [], open: true };
    if (decl.shape.kind === "map") return { fields: [], required: [], open: true, values: decl.shape.values };
    if (decl.shape.kind !== "object") return { fields: [], required: [], open: true };
    const { fields, extra, requiredOneOf, requiredUndeclared } = decl.shape;
    return {
      fields,
      // A closed member's required names are its own properties only (v1's rule for a closed object).
      required: [...fields.filter((field) => field.required).map((field) => field.wire), ...(extra !== "closed" ? requiredUndeclared ?? [] : [])],
      open: extra !== "closed",
      ...(typeof extra === "object" ? { values: extra.values } : {}),
      ...(requiredOneOf ? { groups: requiredOneOf.map((group) => [...group]) } : {}),
    };
  }

  /** A discriminated base's own fields, lowered once under the component's owner. */
  private componentBaseFields(id: TypeId): MemberFields {
    const cached = this.baseFields.get(id);
    if (cached) return cached;
    const component = this.componentById.get(id)!;
    const cursor = cursorAt(this.doc, component.pointer, "schema");
    const raw = this.doc.get(component.pointer) as JsonObject;
    const own = this.inlineFields(cursor, raw, { owner: componentOwner(component.name), steps: [], role: "component", words: [component.name] });
    this.baseFields.set(id, own);
    return own;
  }
}

/** What one allOf member contributes to the merged object. */
interface MemberFields {
  readonly fields: readonly Field[];
  readonly required: readonly string[];
  readonly open: boolean;
  readonly values?: Use;
  readonly groups?: readonly (readonly string[])[];
}

/** v1 printed this reason's subject as `{ kind: "ref", name }`; the legacy view reads it back. */
export const UNRESOLVED_REF = "unresolved $ref";

/** Two uses say the same type: the same decl, or the same scalar (pointers and examples aside). */
function sameUse(a: Use, b: Use): boolean {
  if ("id" in a || "id" in b) return "id" in a && "id" in b && a.id === b.id && a.nullable === b.nullable;
  return a.nullable === b.nullable && JSON.stringify(a.scalar) === JSON.stringify(b.scalar);
}

/** True when the shape is an object or a map (through aliases): what v1 typed as an object node. */
export function objectLike(shape: Shape | undefined, lookup: (id: TypeId) => TypeDecl | undefined): boolean {
  if (!shape) return false;
  if (shape.kind === "object" || shape.kind === "map") return true;
  if (shape.kind !== "alias") return false;
  const resolved = resolveUse(lookup, shape.target);
  return Boolean(resolved.decl && (resolved.decl.shape.kind === "object" || resolved.decl.shape.kind === "map"));
}

/* ------------------------------------------------------------------------
 * Structural digest (design-pr3 4.6)
 * --------------------------------------------------------------------- */

/** CanonicalHasher over the shape with children named by id; pointers, origins, docs and examples left out. */
export function structuralDigest(decl: Pick<TypeDecl, "shape" | "nullable">): TypeDecl["structural"] {
  const lowered = LOWERED_STRUCTURAL.get(decl.shape);
  if (lowered && lowered.nullable === decl.nullable && Object.isFrozen(decl.shape)) return lowered.digest;
  return new CanonicalHasher().update({ nullable: decl.nullable, shape: structuralShape(decl.shape) }).digest();
}

/**
 * The digest the type table computed for a shape it then froze with its decl (`finish`), by the shape object.
 * The graph writer asks for every decl's structural digest again, to leave out the ones it can predict, and a
 * frozen shape cannot have changed since. Only `finish` writes here, so a shape built anywhere else is hashed.
 */
const LOWERED_STRUCTURAL = new WeakMap<object, { nullable: boolean; digest: TypeDecl["structural"] }>();

function structuralUse(use: Use): unknown {
  if ("id" in use) return { ref: use.id, nullable: use.nullable };
  return { scalar: use.scalar, nullable: use.nullable, default: use.default };
}

function structuralShape(shape: Shape): unknown {
  switch (shape.kind) {
    case "object":
      return {
        kind: "object",
        fields: shape.fields.map((field) => ({ wire: field.wire, type: structuralUse(field.type), required: field.required, access: field.access, default: field.default, deprecated: Boolean(field.deprecated) })),
        extra: typeof shape.extra === "object" ? { values: structuralUse(shape.extra.values) } : shape.extra,
        requiredOneOf: shape.requiredOneOf,
        requiredUndeclared: shape.requiredUndeclared,
        discriminator: shape.discriminator,
      };
    case "map":
      return { kind: "map", values: structuralUse(shape.values), keys: shape.keys };
    case "array":
      return { kind: "array", items: structuralUse(shape.items), constraints: shape.constraints };
    case "tuple":
      return { kind: "tuple", prefix: shape.prefix.map(structuralUse), rest: shape.rest ? structuralUse(shape.rest) : undefined };
    case "union":
      return { kind: "union", mode: shape.mode, variants: shape.variants.map(structuralUse), discriminator: shape.discriminator };
    case "alias":
      return { kind: "alias", target: structuralUse(shape.target) };
    default:
      return shape;
  }
}

/**
 * Freezes a value and everything under it (decls, legacy nodes and the client
 * model are shared, so nothing may mutate them). A Map's keys and values and a
 * Set's members are frozen too; the Map or Set itself is frozen as an object,
 * which keeps its own properties fixed but cannot stop set() or add().
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (value instanceof Map) {
    for (const [key, entry] of value) {
      deepFreeze(key);
      deepFreeze(entry);
    }
  } else if (value instanceof Set) {
    for (const member of value) deepFreeze(member);
  }
  for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  return value;
}
