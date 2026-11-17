/**
 * Spec input from a path or an http(s) URL, the same way for every command.
 *
 * `run` used to be the only command that fetched a URL; `inspect URL` and
 * `generate URL` resolved the URL as a relative file path and failed with
 * "not found". The CLI now prefetches every URL argument that names a spec, before
 * dispatch, and the synchronous loaders read the fetched text from here. The source
 * name stays the URL, so reports and generated docs name what the user passed.
 */
import { existsSync, readFileSync, statSync } from "node:fs";

export interface FetchedSpec {
  /** The URL the user passed. */
  url: string;
  /** Where redirects ended. */
  finalUrl: string;
  status: number;
  contentType?: string;
  text: string;
}

export interface FetchSpecOptions {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

export function isSpecUrl(value: string | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value);
}

/** A URL safe to print: no userinfo, query values elided. Specs behind tokens leak in CI logs otherwise. */
export function displayUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, "...");
    return url.toString().replace(/%2E%2E%2E/g, "...");
  } catch {
    return value;
  }
}

function fetchCause(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code) return cause.code;
    if (cause?.message) return cause.message;
    return error.message;
  }
  return String(error);
}

/** GET a spec URL without credentials. Every failure says which URL and why. */
export async function fetchSpecText(url: string, options: FetchSpecOptions = {}): Promise<FetchedSpec> {
  if (!isSpecUrl(url)) throw new Error(`${url} is not an http(s) URL`);
  const shown = displayUrl(url);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, {
      headers: {
        accept: "application/vnd.oai.openapi+json, application/json, application/yaml, text/yaml, text/plain;q=0.9, */*;q=0.5",
        "user-agent": "lockstep",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error(`GET ${shown} timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    throw new Error(`could not fetch ${shown}: ${fetchCause(error)}. Check the URL and the network, or download the spec and pass the file.`);
  }
  if (!response.ok) {
    throw new Error(
      `GET ${shown} returned HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}. ` +
        "Lockstep fetches a spec URL without credentials; if it needs auth, download it and pass the file.",
    );
  }
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`GET ${shown} is ${declared} bytes, over the ${maxBytes} byte limit for a spec.`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new Error(`GET ${shown} is ${buffer.byteLength} bytes, over the ${maxBytes} byte limit for a spec.`);
  }
  return {
    url,
    finalUrl: response.url || url,
    status: response.status,
    contentType: response.headers.get("content-type") ?? undefined,
    text: buffer.toString("utf8"),
  };
}

/**
 * Which arguments name a spec, per command. Positional indexes count the command's
 * positionals; flags name a value flag. Commands not listed take no spec argument.
 */
const SPEC_POSITIONALS: Record<string, number[]> = {
  inspect: [0],
  analyze: [0],
  generate: [0],
  polish: [0],
  upgrade: [0],
  check: [0],
  propose: [0],
  serve: [0],
  trust: [0],
  diff: [0, 1],
  regenerate: [0, 1],
  ingest: [0],
  "compare-raw": [0],
};

const SPEC_FLAGS: Record<string, string[]> = {
  adapt: ["--spec"],
};

/** Commands that prefetch a spec URL argument. `run` fetches its own. */
export function specUrlCommands(): string[] {
  return [...Object.keys(SPEC_POSITIONALS), ...Object.keys(SPEC_FLAGS)];
}

/**
 * True when the command will read api.spec from lockstep.yaml because no spec was
 * passed. diff and regenerate fall back to evolve.before/after, which stay paths.
 */
export function usesProjectSpec(command: string, positionals: string[], flagValue: (name: string) => string | undefined): boolean {
  const flags = SPEC_FLAGS[command];
  if (flags) return flags.every((flag) => flagValue(flag) === undefined);
  if (command === "diff" || command === "regenerate") return false;
  const index = SPEC_POSITIONALS[command]?.[0];
  return index !== undefined && positionals[index] === undefined;
}

export function specUrlArgs(command: string, positionals: string[], flagValue: (name: string) => string | undefined): string[] {
  const out: string[] = [];
  for (const index of SPEC_POSITIONALS[command] ?? []) {
    const value = positionals[index];
    if (isSpecUrl(value) && !out.includes(value)) out.push(value);
  }
  for (const flag of SPEC_FLAGS[command] ?? []) {
    const value = flagValue(flag);
    if (isSpecUrl(value) && !out.includes(value)) out.push(value);
  }
  return out;
}

/** Spec text by path or prefetched URL. One instance per CLI run, owned by the caller. */
export class SpecSources {
  private readonly fetched = new Map<string, FetchedSpec>();

  constructor(private readonly options: FetchSpecOptions = {}) {}

  async prefetch(urls: string[]): Promise<void> {
    for (const url of urls) {
      if (!this.fetched.has(url)) this.fetched.set(url, await fetchSpecText(url, this.options));
    }
  }

  remote(ref: string): FetchedSpec | undefined {
    return this.fetched.get(ref);
  }

  has(ref: string): boolean {
    return isSpecUrl(ref) ? this.fetched.has(ref) : existsSync(ref);
  }

  /** Text of a spec reference. A missing file names the fix; an unfetched URL is a bug in the caller. */
  read(ref: string): string {
    if (isSpecUrl(ref)) {
      const hit = this.fetched.get(ref);
      if (!hit) throw new Error(`${displayUrl(ref)} was not fetched. This command does not take a spec URL here.`);
      return hit.text;
    }
    if (!existsSync(ref)) {
      throw new Error(`${ref} not found. Set api.spec in lockstep.yaml or pass the OpenAPI or GraphQL path or URL.`);
    }
    if (statSync(ref).isDirectory()) {
      throw new Error(`${ref} is a directory. Pass the OpenAPI or GraphQL file inside it.`);
    }
    return readFileSync(ref, "utf8");
  }

  /** Content type the server declared, for the format sniffer. */
  contentType(ref: string): string | undefined {
    return this.fetched.get(ref)?.contentType;
  }
}
