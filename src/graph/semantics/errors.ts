import { CanonicalHasher } from "../hash.js";
import { resolveUse } from "../resolve.js";
import {
  isTypeRef,
  type ErrorTypeDecl,
  type ErrorTypeId,
  type Fact,
  type Field,
  type MediaBody,
  type OperationNode,
  type ResponseId,
  type ResponseTable,
  type Shape,
  type TypeDecl,
  type TypeId,
  type Use,
  type ValuePath,
} from "../types.js";

/**
 * Error bodies decided once. Every error case of every operation whose
 * response carries a body is grouped by the structural digest of that body:
 * Stripe's `error` component referenced by 612 operations is one error type,
 * and two inline bodies that say the same thing are one error type too.
 *
 * The id is `err:` plus the smallest decl id in the group (`err:c:Error`), or
 * `err:` plus the digest for a body that is a scalar. It depends only on the
 * group, never on the order operations are read.
 *
 * Where the code, message and param live is found by name, at the top of the
 * body or inside an `error` object (Stripe, OpenAI): inferred facts with the
 * field's pointer. Nothing is found inside arrays (`errors[0]`).
 */

const CODE_KEYS = ["code", "error_code", "errorCode"];
const MESSAGE_KEYS = ["message", "error_message", "errorMessage", "detail", "error_description", "title"];
const PARAM_KEYS = ["param", "parameter", "field"];
/** Where an error body nests its fields, outermost first. `""` is the body itself. */
const ERROR_ENVELOPES = ["", "error"];

export function errorTypesOf(
  operations: Iterable<OperationNode>,
  responses: ResponseTable,
  types: ReadonlyMap<TypeId, TypeDecl>,
): { errorTypes: Map<ErrorTypeId, ErrorTypeDecl>; byResponse: Map<ResponseId, ErrorTypeId> } {
  const declOf = (id: TypeId): TypeDecl | undefined => types.get(id);
  const groups = new Map<string, { body: Use; representative: string; responses: ResponseId[] }>();
  const seenResponses = new Set<ResponseId>();
  for (const operation of operations) {
    for (const errorCase of operation.errors) {
      if (seenResponses.has(errorCase.response)) continue;
      seenResponses.add(errorCase.response);
      const response = responses.byId.get(errorCase.response);
      const body = response ? errorBody(response.content) : undefined;
      if (!body) continue;
      const resolved = resolveUse(declOf, body);
      const digest = resolved.decl?.structural ?? new CanonicalHasher().update({ scalar: resolved.scalar ?? { kind: "unknown" } }).digest();
      const representative = resolved.decl?.id ?? digest;
      const group = groups.get(digest);
      if (!group) groups.set(digest, { body, representative, responses: [errorCase.response] });
      else {
        group.responses.push(errorCase.response);
        if (representative < group.representative) {
          group.representative = representative;
          group.body = body;
        }
      }
    }
  }
  const errorTypes = new Map<ErrorTypeId, ErrorTypeDecl>();
  const byResponse = new Map<ResponseId, ErrorTypeId>();
  const entries = [...groups.values()].sort((left, right) => (left.representative < right.representative ? -1 : left.representative > right.representative ? 1 : 0));
  for (const group of entries) {
    const id = `err:${group.representative}` as ErrorTypeId;
    errorTypes.set(id, { id, body: group.body, ...errorFieldsOf(group.body, declOf) });
    for (const response of group.responses) byResponse.set(response, id);
  }
  return { errorTypes, byResponse };
}

/** The JSON body of an error response: the first JSON media with a type, else the first media with a type. */
function errorBody(content: readonly MediaBody[]): Use | undefined {
  return (content.find((media) => media.kind === "json" && media.type) ?? content.find((media) => media.type))?.type;
}

function objectShape(use: Use, lookup: (id: TypeId) => TypeDecl | undefined): Extract<Shape, { kind: "object" }> | undefined {
  const shape = resolveUse(lookup, use).decl?.shape;
  return shape?.kind === "object" ? shape : undefined;
}

function isStringish(use: Use, lookup: (id: TypeId) => TypeDecl | undefined): boolean {
  const resolved = resolveUse(lookup, use);
  if (resolved.scalar) return resolved.scalar.kind === "string" || resolved.scalar.kind === "integer" || resolved.scalar.kind === "literal";
  return resolved.decl?.shape.kind === "enum";
}

function errorFieldsOf(body: Use, lookup: (id: TypeId) => TypeDecl | undefined): Pick<ErrorTypeDecl, "code" | "message" | "param"> {
  const out: { code?: Fact<ValuePath>; message?: Fact<ValuePath>; param?: Fact<ValuePath> } = {};
  if (!isTypeRef(body)) return out;
  const top = objectShape(body, lookup);
  if (!top) return out;
  for (const envelope of ERROR_ENVELOPES) {
    let holder = top;
    if (envelope) {
      const field = top.fields.find((candidate) => candidate.wire === envelope);
      const inner = field ? objectShape(field.type, lookup) : undefined;
      if (!inner) continue;
      holder = inner;
    }
    const prefix = envelope ? [envelope] : [];
    const find = (keys: readonly string[]): Field | undefined => {
      for (const key of keys) {
        const field = holder.fields.find((candidate) => candidate.wire === key);
        if (field && isStringish(field.type, lookup)) return field;
      }
      return undefined;
    };
    const fieldFact = (field: Field): Fact<ValuePath> => ({
      value: [...prefix, field.wire],
      source: "inferred",
      confidence: "medium",
      pointer: field.pointer,
      why: `error body field ${[...prefix, field.wire].join(".")}`,
    });
    const code = find(CODE_KEYS);
    const message = find(MESSAGE_KEYS);
    const param = find(PARAM_KEYS);
    if (!out.code && code) out.code = fieldFact(code);
    if (!out.message && message) out.message = fieldFact(message);
    if (!out.param && param) out.param = fieldFact(param);
  }
  return out;
}
