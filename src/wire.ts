import { createHash, createHmac } from "node:crypto";

export interface WireTrace {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: unknown;
  status?: number;
  responseHeaders: Record<string, string>;
  responseBody?: unknown;
  ms: number;
  error?: string;
}

export interface FetchTraceResult<T> {
  value: T;
  traces: WireTrace[];
}

export interface FetchTraceOptions {
  secrets?: string[];
  comparisonKey?: string;
  pathTemplate?: string;
}

type FetchInput = string | URL | Request;
type HeaderInit = Headers | Record<string, string> | Array<[string, string]>;

function headerRecord(headers: HeaderInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[String(key).toLowerCase()] = String(value);
    return out;
  }
  for (const [key, value] of Object.entries(headers)) out[key.toLowerCase()] = String(value);
  return out;
}

function parseBody(raw: unknown): unknown {
  if (raw == null) return undefined;
  if (typeof raw === "string") {
    if (raw === "") return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (raw instanceof URLSearchParams) return Object.fromEntries(raw.entries());
  if (typeof raw === "object") return raw;
  return String(raw);
}

function redactPublicValue(value: unknown, secrets: readonly string[], key?: string): unknown {
  if (key && bodyCredentialLike(key)) return "[REDACTED]";
  if (typeof value === "string") return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactPublicValue(item, secrets));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, redactPublicValue(item, secrets, childKey)]));
  }
  return value;
}

function redactText(value: string, secrets: readonly string[]): string {
  return secrets
    .filter((secret) => secret.length > 0)
    .reduce((safe, secret) => safe.split(secret).join("<credential>"), value);
}

function credentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return compact === "password" || compact === "privatekey" || compact.endsWith("secret") || compact.endsWith("key") || compact.includes("token") || compact.includes("credential") || compact.endsWith("signature");
}

function bodyCredentialLike(name: string): boolean {
  const compact = name.toLowerCase().replace(/[-_]/g, "");
  return credentialLike(name) || compact === "password" || compact.endsWith("secret") || compact === "privatekey";
}

function credentialTag(value: string, comparisonKey?: string, knownSafe?: string): string {
  return comparisonKey
    ? `<credential:${createHmac("sha256", comparisonKey).update(value).digest("hex")}>`
    : knownSafe !== undefined && knownSafe !== value ? knownSafe : "<credential:mismatch>";
}

function canonicalCredential(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "bigint") return `bigint:${value.toString()}`;
  if (Array.isArray(value)) return `[${value.map(canonicalCredential).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${canonicalCredential(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function redactValue(value: unknown, secrets: readonly string[], comparisonKey?: string, key?: string): unknown {
  if (key && bodyCredentialLike(key)) {
    return credentialTag(canonicalCredential(value), comparisonKey, typeof value === "string" ? redactText(value, secrets) : undefined);
  }
  if (typeof value === "string") return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets, comparisonKey));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, redactValue(item, secrets, comparisonKey, childKey)]));
  }
  return value;
}

function redactHeaders(headers: Record<string, string>, secrets: readonly string[], comparisonKey?: string): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => {
    const safe = redactText(value, secrets);
    const sensitive = /^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(key) || credentialLike(key);
    if (!sensitive) return [key, safe];
    return [key, credentialTag(value, comparisonKey, safe)];
  }));
}

function redactUrl(raw: string, secrets: readonly string[], comparisonKey?: string, pathTemplate?: string): string {
  try {
    const url = new URL(raw);
    if (pathTemplate) {
      const actual = url.pathname.split("/");
      const template = pathTemplate.split("/");
      const start = actual.length - template.length;
      for (let index = 0; index < template.length; index += 1) {
        const match = /^\{([^}]+)\}$/.exec(template[index] ?? "");
        const actualIndex = start + index;
        if (!match || actualIndex < 0 || !credentialLike(match[1]!)) continue;
        const segment = actual[actualIndex] ?? "";
        let decoded = segment;
        try {
          decoded = decodeURIComponent(segment);
        } catch {
          // Keep redacting the secret path slot even when the wire URL contains a
          // malformed percent escape. Falling back to the raw URL leaks the slot.
        }
        actual[actualIndex] = credentialTag(decoded, comparisonKey, redactText(decoded, secrets));
      }
      url.pathname = actual.join("/");
    }
    for (const key of [...url.searchParams.keys()]) {
      const values = url.searchParams.getAll(key);
      url.searchParams.delete(key);
      for (const value of values) {
        url.searchParams.append(key, credentialLike(key)
          ? credentialTag(value, comparisonKey, redactText(value, secrets))
          : redactText(value, secrets));
      }
    }
    return redactText(url.toString(), secrets);
  } catch {
    return redactText(raw, secrets);
  }
}

function addCanonical(out: Record<string, unknown>, key: string, value: unknown): void {
  if (!Object.hasOwn(out, key)) {
    out[key] = value;
    return;
  }
  const current = out[key];
  out[key] = Array.isArray(current) ? [...current, value] : [current, value];
}

async function canonicalFormData(form: FormData): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") {
      addCanonical(out, key, value);
      continue;
    }
    const bytes = Buffer.from(await value.arrayBuffer());
    addCanonical(out, key, {
      filename: value.name,
      contentType: value.type || "application/octet-stream",
      bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return out;
}

function canonicalSearchParams(params: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of params.entries()) addCanonical(out, key, value);
  return out;
}

function omittedResponseBody(response: Response): Record<string, unknown> | undefined {
  const contentType = response.headers.get("content-type") ?? "";
  const rawLength = response.headers.get("content-length");
  const declaredLength = rawLength === null || rawLength === "" ? undefined : Number(rawLength);
  const streaming = contentType.toLowerCase().includes("text/event-stream");
  const tooLarge = declaredLength !== undefined && Number.isFinite(declaredLength) && declaredLength > 1_048_576;
  const unknownBinaryLength = !contentType.toLowerCase().includes("json") && declaredLength === undefined;
  if (streaming || tooLarge || unknownBinaryLength) {
    return {
      bytes: declaredLength !== undefined && Number.isFinite(declaredLength) ? declaredLength : undefined,
      contentType: contentType || "application/octet-stream",
      omitted: streaming ? "stream" : "unbuffered",
    };
  }
  return undefined;
}

async function parseResponse(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  const bytes = Buffer.from(await response.arrayBuffer());
  if (contentType.includes("json")) {
    try {
      return bytes.length ? JSON.parse(bytes.toString("utf8")) : undefined;
    } catch {
      // A malformed JSON response is still evidence, but its raw bytes do not belong in a trace.
    }
  }
  return {
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    contentType: contentType || "application/octet-stream",
  };
}

export async function canonicalRequestBody(request: Request): Promise<unknown> {
  const headers = headerRecord(request.headers);
  const type = headers["content-type"] ?? "";
  if (type.startsWith("multipart/form-data")) {
    return canonicalFormData(await request.formData());
  }
  const text = await request.text();
  return type.startsWith("application/x-www-form-urlencoded")
    ? canonicalSearchParams(new URLSearchParams(text))
    : parseBody(text);
}

export async function withFetchTrace<T>(run: () => Promise<T>, options: FetchTraceOptions = {}): Promise<FetchTraceResult<T>> {
  const traces: WireTrace[] = [];
  const secrets = options.secrets ?? [];
  const comparisonKey = options.comparisonKey;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: FetchInput, init?: RequestInit) => {
    const started = Date.now();
    const request = input instanceof Request ? input : new Request(input, init);
    const method = request.method.toUpperCase();
    const url = redactUrl(request.url, secrets, comparisonKey, options.pathTemplate);
    const rawRequestHeaders = headerRecord(request.headers);
    const requestHeaders = redactHeaders(rawRequestHeaders, secrets, comparisonKey);
    let requestBody: unknown;
    try {
      // The other surfaces record the body the caller passed, so a form or multipart
      // wire is decoded back to pairs here. Comparing an encoded string to an object
      // is a layer mismatch, not a client lie.
      requestBody = await canonicalRequestBody(request.clone());
      requestBody = redactValue(requestBody, secrets, comparisonKey);
    } catch {
      requestBody = undefined;
    }
    try {
      const response = await original(request);
      const omitted = omittedResponseBody(response);
      traces.push({
        method,
        url,
        requestHeaders,
        requestBody,
        status: response.status,
        responseHeaders: redactHeaders(headerRecord(response.headers), secrets),
        responseBody: redactPublicValue(omitted ?? await parseResponse(response.clone()), secrets),
        ms: Date.now() - started,
      });
      return response;
    } catch (error) {
      traces.push({
        method,
        url,
        requestHeaders,
        requestBody,
        responseHeaders: {},
        ms: Date.now() - started,
        error: redactText(error instanceof Error ? error.message : String(error), secrets),
      });
      throw error;
    }
  }) as typeof fetch;
  try {
    return { value: await run(), traces };
  } catch (error) {
    if (error && typeof error === "object") {
      Object.defineProperty(error, "traces", { value: traces, enumerable: false });
    }
    throw error;
  } finally {
    globalThis.fetch = original;
  }
}
