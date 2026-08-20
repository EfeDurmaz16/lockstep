export interface NormalizeRule {
  id: string;
  applies: "json" | "header" | "status";
  action: string;
  fail_when: string;
}

export const NORMALIZE_RULES: NormalizeRule[] = [
  {
    id: "json.sort-keys",
    applies: "json",
    action: "Sort object keys recursively before compare.",
    fail_when: "A field value differs after sort.",
  },
  {
    id: "json.keep-null",
    applies: "json",
    action: "Keep null. Do not treat null as missing.",
    fail_when: "One side is null and the other is a value or absent.",
  },
  {
    id: "json.keep-extra-fields",
    applies: "json",
    action: "Keep extra fields. Do not drop unknown keys.",
    fail_when: "A key exists on only one side.",
  },
  {
    id: "json.number-equality",
    applies: "json",
    action: "Treat 1 and 1.0 as equal.",
    fail_when: "Numeric values differ.",
  },
  {
    id: "header.lowercase-names",
    applies: "header",
    action: "Lowercase header names.",
    fail_when: "A compared header value differs after lowercase.",
  },
  {
    id: "header.drop-noise",
    applies: "header",
    action: "Ignore date, server, etag, age, via, connection, keep-alive, transfer-encoding, content-length, x-request-id, x-correlation-id, cf-ray, vary.",
    fail_when: "Never. These are not client lies.",
  },
  {
    id: "header.accept-equivalent",
    applies: "header",
    action: "Treat Accept: */* and Accept: application/json as the same when both sides accept JSON.",
    fail_when: "Accept is a different media family (for example text/html vs application/json).",
  },
  {
    id: "header.compare-auth-content-type",
    applies: "header",
    action: "Compare authorization and content-type when both traces recorded them.",
    fail_when: "Authorization is missing on one side, or Content-Type changes request meaning.",
  },
  {
    id: "request.body",
    applies: "json",
    action: "Compare recorded request bodies when both traces have one. Ignore generated ids already listed on the scenario.",
    fail_when: "The client sent a different JSON body than HTTP.",
  },
  {
    id: "status.compare",
    applies: "status",
    action: "Compare HTTP status when both surfaces recorded one.",
    fail_when: "Statuses differ (200 vs 204 is a mismatch).",
  },
];

const NOISE_HEADERS = new Set([
  "date",
  "server",
  "etag",
  "age",
  "via",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "x-request-id",
  "x-correlation-id",
  "cf-ray",
  "vary",
]);

export function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJson);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = normalizeJson((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  if (typeof value === "number" && value === 0) return 0;
  return value;
}

export function stripKeys(value: unknown, keys: string[]): unknown {
  if (!keys.length) return value;
  if (Array.isArray(value)) return value.map((item) => stripKeys(item, keys));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (keys.includes(key)) continue;
      out[key] = stripKeys(item, keys);
    }
    return out;
  }
  return value;
}

export function jsonEqual(a: unknown, b: unknown, ignore: string[] = []): boolean {
  return stableString(normalizeJson(stripKeys(a, ignore))) === stableString(normalizeJson(stripKeys(b, ignore)));
}

function stableString(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return JSON.stringify(value);
}

export function normalizeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (NOISE_HEADERS.has(name)) continue;
    out[name] = name === "accept" ? normalizeAccept(value) : value;
  }
  return out;
}

function normalizeAccept(value: string): string {
  const parts = value.toLowerCase().split(",").map((part) => part.trim().split(";")[0] ?? "");
  if (parts.includes("application/json") || parts.includes("*/*") || parts.includes("application/*")) {
    return "json";
  }
  return parts.sort().join(",");
}

export function meaningfulHeaderDiff(
  expected: Record<string, string> | undefined,
  observed: Record<string, string> | undefined,
): string | undefined {
  if (!expected || !observed) return undefined;
  const left = normalizeHeaders(expected);
  const right = normalizeHeaders(observed);
  for (const name of ["authorization", "content-type"]) {
    if (left[name] !== right[name] && (left[name] || right[name])) {
      return `${name}: expected ${left[name] ?? "absent"}, observed ${right[name] ?? "absent"}`;
    }
  }
  return undefined;
}
