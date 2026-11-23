/**
 * Read-only GitHub REST over the runtime's PolicyFetch. Every call is a GET to endpoints.githubApi, with
 * the credential (when one is named) sent only there. Answers go into the fact store, and a listing page
 * is asked again with If-None-Match, so an unchanged page comes back as a 304.
 *
 * Budget: GitHub allows 60 unauthenticated calls an hour per address. This reader counts its own calls
 * against `maxCalls` and stops with BudgetSpent before that runs out; when GitHub itself says the limit
 * is spent (x-ratelimit-remaining 0, or a 403 or 429 with a rate-limit answer) it throws RateLimited with
 * the reset time, and does not send again until then. A 304 costs no budget when the request carried a
 * token. Without one GitHub counts the 304 against the limit (docs.github.com, "Best practices for using
 * the REST API"), so this reader counts it too.
 */
import { DEFAULT_ENDPOINTS, GITHUB_TOKEN_NAMES, type RuntimeContext } from "../runtime/index.js";
import type { FactStore } from "./store.js";
import { BudgetSpent, recordOf, type RepoListing, type TreeEntry } from "./types.js";

export type { RepoListing, TreeEntry } from "./types.js";

export class RateLimited extends Error {
  /** ISO time GitHub gave for the reset, when it gave one. */
  readonly resetAt?: string;
  readonly status: number;
  constructor(message: string, status: number, resetAt?: string) {
    super(message);
    this.name = "RateLimited";
    this.status = status;
    if (resetAt !== undefined) this.resetAt = resetAt;
  }
}

export interface GitHubProfile {
  blog?: string;
  name?: string;
  type: "Organization" | "User";
  /** public_repos of the account, when GitHub states it. */
  publicRepos?: number;
}

export interface CompareResult {
  commits: number;
  files: string[];
  truncated: boolean;
}

export interface GitHubReader {
  /** True when a credential is sent with REST calls. */
  readonly authenticated: boolean;
  /** Tries /orgs/<login>/repos, then /users/<login>/repos. Pages of 100. undefined when the login does not exist. */
  listRepos(login: string): Promise<RepoListing[] | undefined>;
  repo(owner: string, name: string): Promise<(RepoListing & { exists: true }) | { exists: false; status: number }>;
  tree(owner: string, name: string, sha: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  /** Files changed between a tag and a sha (first 300), and the commit count. undefined when GitHub has no such comparison. */
  compare(owner: string, name: string, base: string, head: string): Promise<CompareResult | undefined>;
  profile(login: string): Promise<GitHubProfile | undefined>;
  limits(): { calls: number; remaining?: number; resetAt?: string };
  /** REST calls this reader may still send under its own budget. */
  budgetLeft(): number;
}

interface RestAnswer {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

interface ListingPage {
  items: RepoListing[];
  next?: string;
}

const API_HEADERS = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
const SHA_RE = /^[0-9a-f]{40}$/;

function restText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** One repository as the REST listing and /repos/<o>/<r> state it. */
export function listingFromRest(raw: unknown): RepoListing | undefined {
  const record = recordOf(raw);
  const owner = restText(recordOf(record.owner).login);
  const name = restText(record.name);
  if (!owner || !name) return undefined;
  const license = restText(recordOf(record.license).spdx_id);
  return {
    owner,
    name,
    description: restText(record.description),
    language: typeof record.language === "string" ? record.language : null,
    topics: Array.isArray(record.topics) ? record.topics.filter((topic): topic is string => typeof topic === "string") : [],
    archived: record.archived === true,
    fork: record.fork === true,
    disabled: record.disabled === true,
    sizeKb: typeof record.size === "number" ? record.size : 0,
    pushedAt: restText(record.pushed_at),
    defaultBranch: restText(record.default_branch) || "main",
    homepage: restText(record.homepage),
    stars: typeof record.stargazers_count === "number" ? record.stargazers_count : 0,
    ...(license && license !== "NOASSERTION" ? { license } : {}),
  };
}

/** The rel="next" URL of a Link header. */
export function nextPageLink(link: string | undefined): string | undefined {
  if (!link) return undefined;
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (match) return match[1];
  }
  return undefined;
}

function resetFrom(headers: Record<string, string>, now: Date): string | undefined {
  const reset = Number(headers["x-ratelimit-reset"]);
  if (Number.isFinite(reset) && reset > 0) return new Date(reset * 1000).toISOString();
  const retry = Number(headers["retry-after"]);
  if (Number.isFinite(retry) && retry >= 0) return new Date(now.getTime() + retry * 1000).toISOString();
  return undefined;
}

/** The GitHub token bootstrap registered (the first of LOCKSTEP_GITHUB_TOKEN, GITHUB_TOKEN, GH_TOKEN), as the credential name for createGitHubReader. */
export function githubCredentialName(ctx: RuntimeContext): string | undefined {
  return GITHUB_TOKEN_NAMES.find((name) => ctx.creds.get(name) !== undefined);
}

export function createGitHubReader(ctx: RuntimeContext, store: FactStore, options: { credential?: string; maxCalls?: number } = {}): GitHubReader {
  const api = ctx.endpoints.githubApi.replace(/\/+$/, "");
  const apiOrigin = new URL(api).origin;
  const apiHost = new URL(api).host;
  const authenticated = options.credential !== undefined;
  const maxCalls = options.maxCalls ?? (authenticated ? 600 : 55);
  /** Store keys name the production API, so a snapshot replays under any endpoints. */
  const storeUrlOf = (url: string): string => (url.startsWith(api) ? `${DEFAULT_ENDPOINTS.githubApi}${url.slice(api.length)}` : url);
  let calls = 0;
  let remaining: number | undefined;
  let resetAt: string | undefined;

  const send = async (url: string, etag?: string): Promise<RestAnswer> => {
    if (remaining === 0 && resetAt && Date.parse(resetAt) > ctx.now().getTime()) {
      throw new RateLimited(`GitHub's REST limit is spent until ${resetAt}; ${url} was not sent`, 0, resetAt);
    }
    if (calls >= maxCalls) throw new BudgetSpent("rest", `this run's GitHub REST budget of ${maxCalls} calls is spent; ${url} was not sent`);
    const result = await ctx.http(url, {
      headers: API_HEADERS,
      ...(options.credential !== undefined ? { credential: options.credential } : {}),
      ...(etag !== undefined ? { etag } : {}),
      policy: { allowHosts: [apiHost], redirects: "same-origin" },
    });
    if (!(result.status === 304 && authenticated)) calls += 1;
    const left = Number(result.headers["x-ratelimit-remaining"]);
    if (result.headers["x-ratelimit-remaining"] !== undefined && Number.isFinite(left)) remaining = left;
    const reset = resetFrom(result.headers, ctx.now());
    if (result.headers["x-ratelimit-reset"] !== undefined && reset) resetAt = reset;
    let body: unknown;
    if (result.status !== 304 && result.body.byteLength) {
      try {
        body = result.json();
      } catch {
        body = undefined;
      }
    }
    if (result.status === 403 || result.status === 429) {
      const message = restText(recordOf(body).message);
      if (result.headers["x-ratelimit-remaining"] === "0" || result.headers["retry-after"] !== undefined || /rate limit/i.test(message)) {
        remaining = 0;
        const when = reset ?? resetAt;
        if (when) resetAt = when;
        throw new RateLimited(`GitHub answered ${result.status} to ${url}: ${message || "rate limit"}${when ? `; the limit resets at ${when}` : ""}`, result.status, when);
      }
    }
    if (result.status >= 500) throw new Error(`GitHub answered ${result.status} to ${url}`);
    return { status: result.status, headers: result.headers, body };
  };

  /** A GET whose answer is kept under an http key for 24 hours, reused while fresh and revalidated with its ETag after. */
  const cachedGet = async (url: string): Promise<{ status: number; body: unknown }> => {
    const key = { kind: "http" as const, url: storeUrlOf(url) };
    const known = store.get<{ status: number; body: unknown }>(key);
    if (known && (known.fresh || store.offline)) return known.value;
    const answer = await send(url, known?.etag);
    if (answer.status === 304 && known) {
      store.put(key, known.value, known.etag);
      return known.value;
    }
    const value = { status: answer.status, body: answer.status >= 200 && answer.status < 300 ? answer.body : null };
    store.put(key, value, answer.headers.etag);
    return value;
  };

  const listingPage = async (url: string): Promise<ListingPage | { status: number }> => {
    const key = { kind: "http" as const, url: storeUrlOf(url) };
    const known = store.get<ListingPage | { status: number }>(key);
    if (known && (known.fresh || store.offline)) return known.value;
    const answer = await send(url, known?.etag);
    if (answer.status === 304 && known) {
      store.put(key, known.value, known.etag);
      return known.value;
    }
    if (answer.status !== 200 || !Array.isArray(answer.body)) {
      const value = { status: answer.status };
      store.put(key, value);
      return value;
    }
    const items = answer.body.map(listingFromRest).filter((item): item is RepoListing => item !== undefined);
    const next = nextPageLink(answer.headers.link);
    const page: ListingPage = { items, ...(next && new URL(next).origin === apiOrigin ? { next } : {}) };
    store.put(key, page, answer.headers.etag);
    return page;
  };

  const listFrom = async (first: string): Promise<RepoListing[] | undefined> => {
    const repos: RepoListing[] = [];
    let url: string | undefined = first;
    const seen = new Set<string>();
    for (let pages = 0; url && pages < 50 && !seen.has(url); pages += 1) {
      seen.add(url);
      const page: ListingPage | { status: number } = await listingPage(url);
      if (!("items" in page)) {
        if (pages === 0 && page.status === 404) return undefined;
        throw new Error(`GitHub answered ${page.status} to ${url}`);
      }
      repos.push(...page.items);
      url = page.next;
    }
    return repos;
  };

  return {
    authenticated,
    async listRepos(login) {
      const key = { kind: "listing" as const, login: login.toLowerCase() };
      const known = store.get<{ repos: RepoListing[] } | { missing: true }>(key);
      if (known && (known.fresh || store.offline)) return "repos" in known.value ? known.value.repos : undefined;
      const encoded = encodeURIComponent(login);
      const repos = (await listFrom(`${api}/orgs/${encoded}/repos?per_page=100&type=public`)) ?? (await listFrom(`${api}/users/${encoded}/repos?per_page=100&type=owner`));
      store.put(key, repos ? { repos } : { missing: true });
      return repos;
    },
    async repo(owner, name) {
      const answer = await cachedGet(`${api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
      const listing = answer.status === 200 ? listingFromRest(answer.body) : undefined;
      return listing ? { ...listing, exists: true as const } : { exists: false as const, status: answer.status };
    },
    async tree(owner, name, sha) {
      const repo = `${owner}/${name}`;
      const immutable = SHA_RE.test(sha);
      if (immutable) {
        const known = store.get<{ entries: TreeEntry[]; truncated: boolean }>({ kind: "tree", repo, sha });
        if (known) return known.value;
      }
      const answer = await send(`${api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/trees/${encodeURIComponent(sha)}?recursive=1`);
      if (answer.status !== 200) throw new Error(`GitHub answered ${answer.status} to the tree of ${repo}@${sha}`);
      const body = recordOf(answer.body);
      const entries: TreeEntry[] = [];
      for (const raw of Array.isArray(body.tree) ? body.tree : []) {
        const entry = recordOf(raw);
        const type = entry.type;
        if (typeof entry.path !== "string" || (type !== "blob" && type !== "tree" && type !== "commit")) continue;
        entries.push({ path: entry.path, type, ...(typeof entry.size === "number" ? { size: entry.size } : {}) });
      }
      const value = { entries, truncated: body.truncated === true };
      if (immutable) store.put({ kind: "tree", repo, sha }, value);
      return value;
    },
    async compare(owner, name, base, head) {
      const answer = await cachedGet(`${api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=100`);
      if (answer.status !== 200) return undefined;
      const body = recordOf(answer.body);
      const files = (Array.isArray(body.files) ? body.files : []).map((file) => restText(recordOf(file).filename)).filter(Boolean);
      return { commits: typeof body.total_commits === "number" ? body.total_commits : 0, files, truncated: files.length >= 300 };
    },
    async profile(login) {
      const answer = await cachedGet(`${api}/users/${encodeURIComponent(login)}`);
      if (answer.status !== 200) return undefined;
      const body = recordOf(answer.body);
      const blog = restText(body.blog);
      const name = restText(body.name);
      const publicRepos = typeof body.public_repos === "number" ? body.public_repos : undefined;
      return { type: body.type === "Organization" ? "Organization" : "User", ...(blog ? { blog } : {}), ...(name ? { name } : {}), ...(publicRepos !== undefined ? { publicRepos } : {}) };
    },
    limits() {
      return { calls, ...(remaining !== undefined ? { remaining } : {}), ...(resetAt !== undefined ? { resetAt } : {}) };
    },
    budgetLeft() {
      return Math.max(0, maxCalls - calls);
    },
  };
}
