// What a source says about itself before any code is read: which generator wrote it, and the
// answer keys it ships (an embedded spec, an endpoint table, a method reference, a stats file).
// The one adapter over PR 2's src/read/dialects/fingerprint.ts and src/read/manifests/*: no other
// file in src/read imports those. Until the PR 2 seam lands (stage s2-dialects) both functions
// report nothing, so every source is read as hand-written and no answer key is used.
import type { HttpVerb } from "../match/route.js";
import type { AnswerKeyResult, SourceRef } from "./model.js";

export type GeneratorId =
  | "speakeasy"
  | "fern"
  | "stainless"
  | "castiron"
  | "openapi-generator"
  | "swagger-codegen"
  | "kiota"
  | "autorest"
  | "apimatic"
  | "go-swagger"
  | "oapi-codegen"
  | "ogen"
  | "hey-api"
  | "stone";

export interface GeneratorInfo {
  name: GeneratorId | "unknown";
  version?: string;
  evidence: SourceRef[];
}

export interface AnswerKey {
  kind: AnswerKeyResult["kind"];
  source: string;
  operations: Array<{ verb: HttpVerb; path: string; operationId?: string }>;
}

/**
 * The generator that wrote the source, from PR 2's detector. Async because PR 2's detectGenerator is.
 * Undefined until the seam lands, which reads every source as hand-written.
 */
export async function generatorOf(root: string): Promise<GeneratorInfo | undefined> {
  void root;
  return undefined;
}

/** The answer keys the source ships, from PR 2's manifest readers. Empty until the seam lands. */
export async function answerKeysOf(root: string, generator: GeneratorInfo | undefined): Promise<AnswerKey[]> {
  void root;
  void generator;
  return [];
}
