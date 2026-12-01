/**
 * The self-test: lies planted at three points of a run, and how many of them a green run would
 * have missed. Types only.
 */
import type { WireCase } from "../cases/types.js";
import type { ContractOperation } from "../contract/types.js";
import type { SubjectCall, SubjectId } from "../subjects/types.js";
import type { WireRequest } from "../wirekit/exchange.js";
import type { Outcome } from "../wirekit/protocol.js";
import type { Respond } from "../wirekit/script.js";

export type InjectionPoint = "request" | "response" | "result";

export type LieClass =
  | "wrong-route"
  | "dropped-body-field"
  | "wrong-id"
  | "double-send"
  | "dropped-amount"
  | "wrong-encoding"
  | "missing-auth"
  | "keyless-retry"
  | "response-rename"
  | "response-type"
  | "response-null"
  | "removed-route"
  | "status-change"
  | "dropped-rows"
  | "empty-result";

/** What a transform is told about the call it plants on. */
export interface PlantContext {
  operation: ContractOperation;
  wireCase: WireCase;
}

/**
 * Added to DESIGN 3.9. One request as the target sees it after the lie. `answer` replaces the
 * answer of that attempt (a 503 before a retry); absent, the attempt keeps the answer it got.
 */
export interface SentRequest {
  request: WireRequest;
  answer?: Respond;
}

/**
 * Added to DESIGN 3.9. The transform of a lie, by the point it is planted at. A transform returns
 * undefined when the data of this subject holds nothing to plant on (a returned value with no id);
 * that pair is listed as skipped. A transform that returns its input unchanged is a no-op: an
 * error in the catalog, reported and never counted as planted.
 *
 *   request   the request is rewritten before it is recorded and answered. One request in, one or
 *             more out: two is the request sent twice.
 *   response  the answer is rewritten before the subject gets it.
 *   result    what the host returned is rewritten before the judge sees it.
 */
export type Plant =
  | { point: "request"; rewrite(sent: SentRequest, ctx: PlantContext): SentRequest[] | undefined }
  | { point: "response"; rewrite(respond: Respond, ctx: PlantContext): Respond | undefined }
  | { point: "result"; rewrite(outcome: Outcome, ctx: PlantContext): Outcome | undefined };

export interface Lie {
  id: string;
  class: LieClass;
  point: InjectionPoint;
  describe: string;
  /** Operations this lie can be planted on (a body lie needs a body). */
  applies(operation: ContractOperation, call: SubjectCall): boolean;
  /** Added to DESIGN 3.9: the transform. `plant.point` equals `point`. */
  plant: Plant;
}

export interface SelfTestTally {
  planted: number;
  killed: number;
}

export interface SelfTestReport {
  planted: number;
  killed: number;
  /** `missed` names every lie a green run would not have seen: "<lie id>@<operation key>". */
  bySubject: Record<SubjectId, SelfTestTally & { missed: string[] }>;
  byClass: Record<LieClass, SelfTestTally>;
  /**
   * Added to DESIGN 3.9 (the bench reads it). Lies whose transform returned its input unchanged:
   * "<lie id>@<operation key> (<subject>)". An error in the catalog. Never counted as planted.
   */
  noops: string[];
  /** Added to DESIGN 3.9. Per lie of the catalog: how often it was planted and killed, and the codes that killed it. */
  byLie: Record<string, SelfTestTally & { class: LieClass; point: InjectionPoint; codes: string[] }>;
  /** Added to DESIGN 3.9. The operations lies were planted on. */
  sample: string[];
  /** Added to DESIGN 3.9. Pairs nothing was planted on, and why, one line each. */
  skipped: string[];
  /**
   * Subjects that were not measured: no sampled call of theirs was proven with nothing planted
   * (a subject that sends no request, for one), so no lie was planted on them.
   */
  unproven: SubjectId[];
}
