import { redactString } from "../redact.js";
import type { FetchResult, PolicyFetch } from "../runtime/net.js";

/**
 * A small GitHub REST client. New callers send through the runtime's policy fetch (runtime.http), with a
 * credential name from the runtime's store and a timeout on every request; `fetch` stays for the callers
 * that have not moved yet (sync, until stage T1).
 *
 * Three rules hold everywhere in src/github:
 *
 * 1. Writes are off unless the caller built the client with write: true. A
 *    write on a dry-run client never reaches the network. It is recorded in
 *    `planned` so the caller can print what would have been sent.
 * 2. Only GET is retried. A POST that timed out may have landed, and a blind
 *    retry is how a bot opens two pull requests. Every write in this folder is
 *    preceded by a read that finds the existing object, so a rerun converges.
 * 3. The token is sent in one header and appears nowhere else. Every error
 *    message and log line passes through redaction with the token as an
 *    extra secret, including text echoed back by the server.
 */

export const DEFAULT_API_URL = "https://api.github.com";
/** Pinned so a new default version on GitHub's side cannot change response shapes under us. */
export const DEFAULT_API_VERSION = "2022-11-28";

export type WriteMethod = "POST" | "PATCH" | "PUT" | "DELETE";

export interface PlannedWrite {
  method: WriteMethod;
  path: string;
  /** One line a human can read in a plan: "create comment on acme/api#12". */
  summary: string;
  body?: unknown;
}

/** Default per request: a GitHub API that accepts the connection and never answers ends the run, not the job. */
export const GITHUB_TIMEOUT_MS = 20_000;

export interface GitHubClientOptions {
  token?: string;
  /**
   * The runtime's policy fetch. When set, every request goes through it: `credential` names the token in the
   * runtime's credential store (the value never passes through this class), writes are allowed to the API host
   * only, and each request ends after `timeoutMs`.
   */
  http?: PolicyFetch;
  credential?: string;
  /** Per request, redirects included. Default GITHUB_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Extra redaction for messages, such as the credential store's (runtime.creds.redact). */
  redact?: (text: string) => string;
  apiUrl?: string;
  apiVersion?: string;
  /** False is dry run: no write request is sent. */
  write: boolean;
  fetch?: typeof fetch;
  /** Receives one redacted line per request. Off by default. */
  log?: (line: string) => void;
  /** Sleep between GET retries. Tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = "GitHubApiError";
  }
}

/** A write was asked of a dry-run client and the caller needed its result. */
export class DryRunWrite extends Error {
  constructor(readonly planned: PlannedWrite) {
    super(`dry run: ${planned.summary} was not sent`);
    this.name = "DryRunWrite";
  }
}

export interface Page<T> {
  items: T[];
  /** True when the page cap was reached and GitHub still had more rows. */
  truncated: boolean;
}

type Query = Record<string, string | number | boolean | undefined>;

function queryString(query?: Query): string {
  if (!query) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

function hasNextLink(header: string | null): boolean {
  return !!header && /<[^>]+>;\s*rel="next"/.test(header);
}

/**
 * Who a token writes as. A user token (a personal access token) can name
 * itself through GET /user. An installation token (a GitHub App, or the
 * Actions GITHUB_TOKEN) cannot: GET /user is not open to it, and what it
 * writes is authored by a Bot account.
 */
export type TokenIdentity =
  | { kind: "user"; login: string }
  | { kind: "app" }
  /** No token: nothing was read. */
  | { kind: "unknown" };

export class GitHubClient {
  readonly write: boolean;
  readonly planned: PlannedWrite[] = [];
  /** Count of requests that reached the network, by method. */
  readonly sent: Record<string, number> = {};
  private readonly token?: string;
  private readonly http?: PolicyFetch;
  private readonly credential?: string;
  private readonly timeoutMs: number;
  private readonly redact?: (text: string) => string;
  private readonly apiUrl: string;
  private readonly apiVersion: string;
  private readonly fetchImpl: typeof fetch;
  private readonly log?: (line: string) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private identityLookup?: Promise<TokenIdentity>;

  constructor(options: GitHubClientOptions) {
    this.write = options.write;
    this.token = options.token?.trim() || undefined;
    if (options.http) this.http = options.http;
    if (options.credential) this.credential = options.credential;
    this.timeoutMs = options.timeoutMs ?? GITHUB_TIMEOUT_MS;
    if (options.redact) this.redact = options.redact;
    this.apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
    this.apiVersion = options.apiVersion ?? DEFAULT_API_VERSION;
    this.fetchImpl = options.fetch ?? fetch;
    this.log = options.log;
    this.sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  /** Reads need a token: without one the plan is built offline and says so. */
  get canRead(): boolean {
    return this.token !== undefined || (this.http !== undefined && this.credential !== undefined);
  }

  /** Who this token writes as. Read once per client. */
  identity(): Promise<TokenIdentity> {
    this.identityLookup ??= (async (): Promise<TokenIdentity> => {
      if (!this.canRead) return { kind: "unknown" };
      try {
        const user = await this.get<{ login?: unknown }>("/user");
        return typeof user.login === "string" && user.login ? { kind: "user", login: user.login } : { kind: "app" };
      } catch (error) {
        // An installation token is refused here. A rate limit is not an answer about identity.
        if (error instanceof GitHubApiError && (error.status === 403 || error.status === 404) && !/rate limit exceeded|exceeded a secondary rate limit/i.test(error.message)) return { kind: "app" };
        throw error;
      }
    })();
    return this.identityLookup;
  }

  /** Remove the token from any text before it leaves this class. */
  scrub(text: string): string {
    const own = redactString(text, this.token ? [this.token] : []);
    return this.redact ? this.redact(own) : own;
  }

  private headers(hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      "x-github-api-version": this.apiVersion,
      "user-agent": "lockstep-github",
    };
    // Through the policy fetch the token is the store's credential, added by the fetch for the API origin only.
    if (this.token && !this.http) headers.authorization = `Bearer ${this.token}`;
    if (hasBody) headers["content-type"] = "application/json";
    return headers;
  }

  /** One request through the runtime's policy fetch, answered as a Response so the rest of the class reads one shape. */
  private async viaPolicy(http: PolicyFetch, method: string, url: string, body: unknown): Promise<Response> {
    const host = new URL(this.apiUrl).hostname;
    const result: FetchResult = await http(url, {
      method,
      headers: this.headers(body !== undefined),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(this.credential && this.canRead ? { credential: this.credential } : {}),
      policy: { mode: "read-write", writeHosts: [host], allowHosts: [host], redirects: "same-origin", timeoutMs: this.timeoutMs, maxBodyBytes: 32 * 1024 * 1024 },
    });
    const empty = result.status === 204 || result.status === 205 || result.status === 304;
    return new Response(empty ? null : Buffer.from(result.body), { status: result.status, headers: result.headers });
  }

  private async send(method: string, path: string, body?: unknown): Promise<Response> {
    const url = `${this.apiUrl}${path}`;
    this.sent[method] = (this.sent[method] ?? 0) + 1;
    let response: Response;
    try {
      response = this.http
        ? await this.viaPolicy(this.http, method, url, body)
        : await this.fetchImpl(url, {
          method,
          headers: this.headers(body !== undefined),
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.log?.(this.scrub(`${method} ${path} -> network error`));
      throw new GitHubApiError(0, method, path, this.scrub(`${method} ${path} failed before a response: ${reason}`));
    }
    this.log?.(this.scrub(`${method} ${path} -> ${response.status}`));
    return response;
  }

  private async fail(method: string, path: string, response: Response): Promise<never> {
    let detail = "";
    try {
      const text = await response.text();
      try {
        const parsed = JSON.parse(text) as { message?: unknown; errors?: unknown };
        detail = typeof parsed.message === "string" ? parsed.message : "";
        if (Array.isArray(parsed.errors) && parsed.errors.length) {
          const first = parsed.errors[0] as { message?: unknown; code?: unknown } | string;
          const extra = typeof first === "string" ? first : typeof first?.message === "string" ? first.message : typeof first?.code === "string" ? first.code : "";
          if (extra) detail = detail ? `${detail}: ${extra}` : extra;
        }
      } catch {
        detail = text.slice(0, 200);
      }
    } catch {
      detail = "";
    }
    const hint = response.status === 401
      ? " The token was rejected."
      : response.status === 403
        ? " The token lacks a permission this call needs, or a rate limit was hit. See docs/github.md."
        : response.status === 404
          ? " The repository or object does not exist, or the token cannot see it."
          : "";
    throw new GitHubApiError(
      response.status,
      method,
      path,
      this.scrub(`${method} ${path} answered ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}.${hint}`),
    );
  }

  private retryDelay(response: Response, attempt: number): number | undefined {
    const retryAfter = Number(response.headers.get("retry-after"));
    if (response.status === 429 || (response.status === 403 && (retryAfter > 0 || response.headers.get("x-ratelimit-remaining") === "0"))) {
      // A long wait is the caller's decision, not ours. Give up and say why.
      if (retryAfter > 30) return undefined;
      return Math.max(1, retryAfter || 2 ** attempt) * 1000;
    }
    if (response.status >= 500) return 2 ** attempt * 500;
    return undefined;
  }

  private async getResponse(path: string): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.send("GET", path);
      if (response.ok || response.status === 404) return response;
      const delay = attempt < 2 ? this.retryDelay(response, attempt) : undefined;
      if (delay === undefined) return response;
      await this.sleep(delay);
    }
  }

  async get<T>(path: string, query?: Query): Promise<T> {
    const full = `${path}${queryString(query)}`;
    const response = await this.getResponse(full);
    if (!response.ok) await this.fail("GET", full, response);
    return (await response.json()) as T;
  }

  /** GET that answers undefined on 404. Every other failure still throws. */
  async find<T>(path: string, query?: Query): Promise<T | undefined> {
    const full = `${path}${queryString(query)}`;
    const response = await this.getResponse(full);
    if (response.status === 404) return undefined;
    if (!response.ok) await this.fail("GET", full, response);
    return (await response.json()) as T;
  }

  /** Walk a list endpoint. `truncated` is true when maxPages cut the walk short. */
  async list<T>(path: string, query: Query = {}, maxPages = 10): Promise<Page<T>> {
    const items: T[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const full = `${path}${queryString({ ...query, per_page: 100, page })}`;
      const response = await this.getResponse(full);
      if (!response.ok) await this.fail("GET", full, response);
      const rows = (await response.json()) as T[];
      items.push(...rows);
      if (!hasNextLink(response.headers.get("link"))) return { items, truncated: false };
    }
    return { items, truncated: true };
  }

  /**
   * Send a write, or record it when this client is a dry run. The dry-run
   * answer is undefined: a caller that needs the created object to continue
   * must stop there and report the plan.
   */
  async mutate<T>(method: WriteMethod, path: string, body: unknown, summary: string): Promise<T | undefined> {
    const planned: PlannedWrite = { method, path, summary, ...(body === undefined ? {} : { body }) };
    this.planned.push(planned);
    if (!this.write) return undefined;
    if (!this.canRead) {
      throw new GitHubApiError(0, method, path, `${summary} needs a token. Set GITHUB_TOKEN or LOCKSTEP_GITHUB_TOKEN.`);
    }
    const response = await this.send(method, path, body);
    if (!response.ok) await this.fail(method, path, response);
    if (response.status === 204) return undefined;
    return (await response.json()) as T;
  }

  /** Like mutate, for a step whose result the next step needs. Throws DryRunWrite on a dry run. */
  async mutateNeeded<T>(method: WriteMethod, path: string, body: unknown, summary: string): Promise<T> {
    const result = await this.mutate<T>(method, path, body, summary);
    if (result === undefined) {
      const planned = this.planned[this.planned.length - 1];
      if (!this.write && planned) throw new DryRunWrite(planned);
      throw new GitHubApiError(0, method, path, `${summary} returned no body`);
    }
    return result;
  }
}

export interface RepoRef {
  owner: string;
  repo: string;
}

const REPO_PART = /^[A-Za-z0-9_.-]+$/;

/** Parse "owner/name". Anything else is refused so a typo cannot become a URL path. */
export function parseRepo(value: string): RepoRef {
  const [owner, repo, ...rest] = value.trim().split("/");
  if (!owner || !repo || rest.length || !REPO_PART.test(owner) || !REPO_PART.test(repo)) {
    throw new Error(`"${value}" is not a repository. Write it as owner/name.`);
  }
  return { owner, repo };
}

export function repoPath(repo: RepoRef): string {
  return `/repos/${repo.owner}/${repo.repo}`;
}

export function repoName(repo: RepoRef): string {
  return `${repo.owner}/${repo.repo}`;
}
