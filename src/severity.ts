export type Severity = "critical" | "high" | "medium" | "low" | "informational";

export interface SeverityInput {
  httpOk: boolean;
  clientOk: boolean;
  cause: string;
  expected: unknown;
  observed: unknown;
}

export function classifySeverity(input: SeverityInput): Severity {
  if (input.httpOk && !input.clientOk) {
    if (/unauthor|401|forbidden|403/i.test(input.cause)) return "critical";
    if (/failed: 404|not found|wrong path|path: expected|path encoding/i.test(input.cause)) return "critical";
    return "high";
  }
  if (looksLikeNullCorruption(input.expected, input.observed) || /observed null/i.test(input.cause)) {
    return "critical";
  }
  if (looksLikeRename(input.expected, input.observed)) return "high";
  if (looksLikePageDrift(input.expected, input.observed)) return "high";
  if (/spec:.*extra field not in spec/.test(input.cause)) return "informational";
  if (/envelope unwrap/.test(input.cause)) return "informational";
  if (/path encoding|path: expected|query: missing|query: extra|query encoding|query |body encoding/.test(input.cause)) return "high";
  if (/content-type: expected|retry-after|rate-?limit|x-next-cursor|x-total|pagination:|sse:/.test(input.cause)) return "high";
  if (/status: expected/.test(input.cause)) return "medium";
  if (/extra field|missing field/i.test(input.cause)) return "high";
  if (input.httpOk !== input.clientOk) return "high";
  return "medium";
}

export function buyerImpact(severity: Severity): string {
  switch (severity) {
    case "critical":
      return "Can corrupt data or block a call that HTTP accepts.";
    case "high":
      return "Breaks integrations or creates support tickets.";
    case "medium":
      return "Confuses developers or wastes time matching fields.";
    case "low":
      return "Visible difference with limited runtime harm.";
    case "informational":
      return "Representation difference. Record it. Do not page anyone.";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function looksLikeNullCorruption(expected: unknown, observed: unknown): boolean {
  if (!isRecord(expected) || !isRecord(observed)) return typeof expected === "string" && observed === null;
  for (const key of Object.keys(expected)) {
    const exp = expected[key];
    const obs = observed[key];
    if (typeof exp === "string" && obs === null) return true;
    if (typeof exp === "number" && obs === null) return true;
  }
  return false;
}

function looksLikePageDrift(expected: unknown, observed: unknown): boolean {
  if (!isRecord(expected) || !isRecord(observed)) return false;
  return Array.isArray(expected.data) && Array.isArray(observed.data) && expected.data !== observed.data;
}

function looksLikeRename(expected: unknown, observed: unknown): boolean {
  if (!isRecord(expected) || !isRecord(observed)) return false;
  const missing = Object.keys(expected).filter((key) => !(key in observed));
  const extra = Object.keys(observed).filter((key) => !(key in expected));
  return missing.length === 1 && extra.length === 1;
}
