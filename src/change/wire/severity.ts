/**
 * The kernel severity of a wire row (design-pr8 3.4): error is high, warning is medium, info is info,
 * then the written deviations. A deviation is keyed by rule class (area, effect, direction, kind),
 * never by a label id, and carries its reason; the list grows only by class.
 */
import type { Severity } from "../../findings/types.js";
import type { Direction, WireEffect, WireLevel } from "../model.js";
import type { ModelRule } from "./model-table.js";

export interface SeverityDeviation {
  match: { rule?: string; family?: RegExp; area?: string; kind?: string; effect?: WireEffect; direction?: Direction; level?: WireLevel };
  to: Severity;
  /** Also true for (b): the row may never raise a package level by itself. Read by the decision stage. */
  apiAxisOnly?: boolean;
  reason: string;
}

const BASE: Readonly<Record<WireLevel, Severity>> = { error: "high", warning: "medium", info: "info" };

export const SEVERITY_DEVIATIONS: readonly SeverityDeviation[] = Object.freeze([
  {
    // (a) A response that may now carry a value the old contract excluded: an enum or union widened.
    match: { direction: "response", effect: "widens", kind: "values", level: "error" },
    to: "medium",
    reason:
      "a response enum or value set widened: an old client still parses every value it knew; only a closed client fails on the new value, which is a behavioral change the witness and the policy decide, not a wire break",
  },
  {
    match: { direction: "response", effect: "widens", kind: "structure", family: /-(?:one|any)-of-added$/, level: "error" },
    to: "medium",
    reason:
      "a response union widened (a oneOf or anyOf branch added): an old client still parses the branches it knew; only a closed client fails on the new branch, which is behavioral, not a wire break",
  },
  {
    // (b) A request constraint narrowed: a real API break for callers who send the now-refused value,
    // but no signature changes, so it stays high on the API axis and never raises a package level alone.
    match: { direction: "request", effect: "narrows", kind: "constraints", level: "error" },
    to: "high",
    apiAxisOnly: true,
    reason:
      "a request constraint narrowed (maxLength, maximum, pattern): callers who send a now-refused value fail at runtime, so it is high on the API axis; no generated signature changes, so it never raises a package level by itself",
  },
]);

function matches(deviation: SeverityDeviation, rule: ModelRule, level: WireLevel): boolean {
  const m = deviation.match;
  return (
    (m.rule === undefined || m.rule === rule.id) &&
    (m.family === undefined || m.family.test(rule.id)) &&
    (m.area === undefined || m.area === rule.area) &&
    (m.kind === undefined || m.kind === rule.kind) &&
    (m.effect === undefined || m.effect === rule.effect) &&
    (m.direction === undefined || m.direction === rule.direction) &&
    (m.level === undefined || m.level === level)
  );
}

/** The deviation that applies to a rule at a level, if any. */
export function deviationOf(rule: ModelRule | undefined, level: WireLevel): SeverityDeviation | undefined {
  if (!rule) return undefined;
  return SEVERITY_DEVIATIONS.find((deviation) => matches(deviation, rule, level));
}

export function severityOf(rule: ModelRule | undefined, level: WireLevel): Severity {
  return deviationOf(rule, level)?.to ?? BASE[level];
}
