// How many omitted operations a run accepts (`--max-omitted`). Read by the temp kit (kit.ts), the
// plan (src/engine/plan.ts) and the check command, so the rule is written once.

/** `10%`, `0`, `3`: a share of declared operations, or an absolute count. */
export interface OmissionThreshold {
  kind: "percent" | "count";
  value: number;
  text: string;
}

export const DEFAULT_MAX_OMITTED = "10%";

export function parseOmissionThreshold(raw: string | undefined): OmissionThreshold {
  const text = (raw ?? DEFAULT_MAX_OMITTED).trim();
  const percent = /^(\d+(?:\.\d+)?)%$/.exec(text);
  if (percent) {
    const value = Number(percent[1]);
    if (value > 100) throw new Error(`--max-omitted ${text} is above 100%`);
    return { kind: "percent", value, text };
  }
  if (/^\d+$/.test(text)) return { kind: "count", value: Number(text), text };
  throw new Error(`--max-omitted takes a count (3) or a share of declared operations (10%), got ${JSON.stringify(text)}`);
}

export function withinOmissionThreshold(threshold: OmissionThreshold, omitted: number, declared: number): boolean {
  if (omitted === 0) return true;
  if (threshold.kind === "count") return omitted <= threshold.value;
  return declared > 0 && (omitted / declared) * 100 <= threshold.value;
}
