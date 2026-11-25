/**
 * The example call of one operation as language-neutral data (design-pr6 4.7),
 * from the model's ExampleValues. Each pack renders it in its own syntax
 * (LanguagePack.example); the docs code reaches it through a call-site edit.
 * Pure.
 */
import type { OperationContract } from "../client/model.js";
import type { JsonValue } from "../source/json.js";
import type { OperationKey } from "../match/key.js";

export interface ExampleCall {
  readonly key: OperationKey;
  /** Path argument values, in URL order. */
  readonly path: readonly (string | number | boolean)[];
  /** Keyed by WireField id; query, header and cookie fields that have an example value. */
  readonly params: Readonly<Record<string, JsonValue>>;
  readonly body?: JsonValue;
  readonly response?: JsonValue;
}

export function exampleCall(contract: OperationContract): ExampleCall {
  const examples = contract.examples;
  const path: (string | number | boolean)[] = [];
  const params: Record<string, JsonValue> = {};
  for (const field of contract.fields) {
    if (field.in === "path") {
      const value = examples.path[field.wire];
      if (value !== undefined) path.push(value);
      continue;
    }
    if (field.in === "query" && examples.query[field.wire] !== undefined) params[field.id] = examples.query[field.wire]!;
    else if (field.in === "header" && examples.headers[field.wire] !== undefined) params[field.id] = examples.headers[field.wire]!;
  }
  return {
    key: contract.key,
    path,
    params,
    ...(examples.body !== undefined ? { body: examples.body } : {}),
    ...(examples.response !== undefined ? { response: examples.response } : {}),
  };
}
