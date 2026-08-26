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

async function parseResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function withFetchTrace<T>(run: () => Promise<T>): Promise<FetchTraceResult<T>> {
  const traces: WireTrace[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: FetchInput, init?: RequestInit) => {
    const started = Date.now();
    const request = input instanceof Request ? input : new Request(input, init);
    const method = request.method.toUpperCase();
    const url = request.url;
    const requestHeaders = headerRecord(request.headers);
    let requestBody: unknown;
    try {
      // The other surfaces record the body the caller passed, so a form or multipart
      // wire is decoded back to pairs here. Comparing an encoded string to an object
      // is a layer mismatch, not a client lie.
      const type = requestHeaders["content-type"] ?? "";
      if (type.startsWith("multipart/form-data")) {
        requestBody = Object.fromEntries(await request.clone().formData());
      } else {
        const text = await request.clone().text();
        requestBody = type.startsWith("application/x-www-form-urlencoded")
          ? Object.fromEntries(new URLSearchParams(text))
          : parseBody(text);
      }
    } catch {
      requestBody = undefined;
    }
    try {
      const response = await original(request);
      const captured = response.clone();
      traces.push({
        method,
        url,
        requestHeaders,
        requestBody,
        status: response.status,
        responseHeaders: headerRecord(response.headers),
        responseBody: await parseResponse(captured),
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
        error: error instanceof Error ? error.message : String(error),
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
