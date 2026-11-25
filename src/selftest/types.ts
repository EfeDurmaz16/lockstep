/**
 * The self-test: lies planted at three points of a run, and how many of them a green run would
 * have missed. Types only.
 */
import type { ContractOperation } from "../contract/types.js";
import type { SubjectCall, SubjectId } from "../subjects/types.js";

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

export interface Lie {
  id: string;
  class: LieClass;
  point: InjectionPoint;
  describe: string;
  /** Operations this lie can be planted on (a body lie needs a body). */
  applies(operation: ContractOperation, call: SubjectCall): boolean;
}

export interface SelfTestReport {
  planted: number;
  killed: number;
  bySubject: Record<SubjectId, { planted: number; killed: number; missed: string[] }>;
  byClass: Record<LieClass, { planted: number; killed: number }>;
}
