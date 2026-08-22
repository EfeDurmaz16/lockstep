import { COMPARE_OPPONENTS, type CompareFamily } from "./compare-spec.js";
import { K14_DROPS, K14_FROZEN, type K14Id } from "./kit-panel.js";

export const C6_PANEL_FAMILIES = [
  "free-generator",
  "commercial-generator",
  "handwritten-mature",
  "handwritten-small",
] as const;

export type C6PanelFamily = (typeof C6_PANEL_FAMILIES)[number];

/** First C1 id in family 1. Harbor is the spec the jar already emits. */
export const C6_FAMILY1_OPPONENT = "openapi-generator-ts";
export const C6_FAMILY1_SPEC = "harbor";
export const C6_FAMILY1_SPEC_PATH = "examples/harbor/openapi.yaml";

export type C6PairBucket = C6PanelFamily | "not-c1" | "dropped";

export function c6FamilyOf(id: string): C6PairBucket {
  if ((K14_DROPS as Record<string, string>)[id]) return "dropped";
  const family = COMPARE_OPPONENTS.find((row) => row.id === id)?.family;
  if (family && (C6_PANEL_FAMILIES as readonly string[]).includes(family)) return family as C6PanelFamily;
  if (family) return "not-c1";
  return "not-c1";
}

export function c6S7PairsByFamily(): Record<C6PairBucket, K14Id[]> {
  const out: Record<C6PairBucket, K14Id[]> = {
    "free-generator": [],
    "commercial-generator": [],
    "handwritten-mature": [],
    "handwritten-small": [],
    "not-c1": [],
    dropped: [],
  };
  for (const id of K14_FROZEN) {
    out[c6FamilyOf(id)].push(id);
  }
  return out;
}

export function firstOpponentInFamily(family: CompareFamily): string | undefined {
  return COMPARE_OPPONENTS.find((row) => row.family === family)?.id;
}
