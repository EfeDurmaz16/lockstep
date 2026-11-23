/**
 * Discovery: list every repository of the company's GitHub logins, drop forks, and rank the rest from
 * the listing alone (name, topics, description, language, last push), so the budget is spent on the
 * repositories most likely to be an SDK, a CLI, an MCP server, a spec or docs. Everything left out is
 * returned with its reason; archived repositories are kept, because "archived and still installable" is
 * a fact.
 *
 * A rate limit or a spent budget while listing ends discovery early: what was listed is ranked, and the
 * run says it is not complete.
 */
import { RateLimited, type GitHubReader } from "./github.js";
import { OfflineMiss } from "./store.js";
import { BudgetSpent, ORG_LANGUAGES, type ClassEvidence, type RepoListing, type RunLimits, type RunMeter, type Skipped } from "./types.js";

export interface DiscoveryBudget {
  /** Default 55 without a token, 600 with one. */
  maxRestCalls: number;
  /** Repos listed per login; default 1000. */
  maxListed: number;
  /** Repos inspected (tree read); default 80. */
  maxCandidates: number;
  /** Default 600. */
  maxRawFetches: number;
  /** Default 120_000. */
  wallMs: number;
}

export const DEFAULT_DISCOVERY_BUDGET: DiscoveryBudget = { maxRestCalls: 55, maxListed: 1000, maxCandidates: 80, maxRawFetches: 600, wallMs: 120_000 };

/** The default budget for a run with or without a GitHub token. */
export function discoveryBudget(authenticated: boolean, overrides: Partial<DiscoveryBudget> = {}): DiscoveryBudget {
  return { ...DEFAULT_DISCOVERY_BUDGET, ...(authenticated ? { maxRestCalls: 600 } : {}), ...overrides };
}

export interface Candidate {
  listing: RepoListing;
  score: number;
  hints: ClassEvidence[];
}

export interface Discovery {
  candidates: Candidate[];
  skipped: Skipped[];
  /** Set when listing stopped early. */
  stoppedBy?: "rate-limit" | "budget" | "network";
  resetAt?: string;
  detail?: string;
}

const ROLE_TOKENS = new Set(["sdk", "sdks", "client", "clients", "api", "apis", "cli", "mcp", "openapi", "spec"]);
/** Language words of a repository name; "javascript", "nodejs", "android" and "ios" name a library's platform as often as "js". */
export const LANGUAGE_TOKENS: ReadonlySet<string> = new Set(["node", "nodejs", "js", "javascript", "ts", "typescript", "python", "py", "go", "golang", "java", "ruby", "rb", "php", "dotnet", "net", "csharp", "rust", "swift", "kotlin", "android", "ios"]);
/** A description that calls the repository a library for an API: "wrapper for the PagerDuty API", "Developer kit for GetResponse API v3". */
const DESCRIPTION_RE = /official|sdk|client library|api (client|wrapper|bindings|library)|(client|wrapper|library|bindings) for (the )?[\w.-]+ api\b|developer kit|command.line|model context protocol|openapi/i;
/**
 * Descriptions that count only when they also name the company: "The Datadog Python library", "An isomorphic
 * Javascript client for Supabase", "A CLI for managing Grafana". Without the company's name "A Python library for
 * parsing SSH certificates" is any library, and "ember-cli" is not a CLI.
 */
const COMPANY_DESCRIPTION_RE = /\b(python|ruby|go|golang|java|php|node(\.?js)?|javascript|typescript|\.net|c#|rust|swift|kotlin) (library|client|sdk|gem|package|module|wrapper|bindings)\b|(?<![\w-])cli(?![\w-])/i;
const NOT_A_SURFACE_RE = /example|sample|demo|tutorial|workshop|starter|template|boilerplate|plugin|wordpress|zapier|terraform-provider|action$|\.github|website|blog|homebrew/i;
/**
 * The words of NOT_A_SURFACE_RE that say what a description is about rather than what the repository is: a crawler
 * that converts "any website" (firecrawl-py) is not a website. In the name they still count.
 */
const NOT_A_SURFACE_DESCRIPTION_RE = /example|sample|demo|tutorial|workshop|starter|template|boilerplate|plugin|wordpress|zapier|terraform-provider|action$|\.github/i;
const MONTH = 30.44 * 24 * 3_600_000;

/** GitHub's language name as an ORG_LANGUAGES id, or "other". */
export function orgLanguageOf(githubLanguage: string | null | undefined): string {
  if (!githubLanguage) return "other";
  const lower = githubLanguage.toLowerCase();
  const mapped = lower === "c#" ? "csharp" : lower;
  return ORG_LANGUAGES.includes(mapped) ? mapped : "other";
}

/** Lower-case tokens of a repository or package name: split on - _ . / @ and camel case. */
export function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[-_.\s/@]+/)
    .map((token) => token.toLowerCase())
    .filter(Boolean);
}

export interface ScoreOptions {
  /** The company's name tokens (family.ts orgTokensOf), for COMPANY_DESCRIPTION_RE. */
  orgTokens?: readonly string[];
  /**
   * True for a name made of the company's name, language words and role words only ("sentry-cli", "api-client-go",
   * "supabase-js"; family.ts familyStem is ""): +2, so a budget is spent on the company's own surfaces first.
   */
  companyName?: (name: string) => boolean;
}

/** The listing-only score of design-pr2.md 5.5, with the reasons. */
export function scoreListing(listing: RepoListing, now: Date, options: ScoreOptions = {}): { score: number; hints: ClassEvidence[] } {
  const hints: ClassEvidence[] = [];
  let score = 0;
  // The name split on separators only, too: camel-case splitting reads "iOS-Developer-Kit" as "i", "os".
  const plain = listing.name.toLowerCase().split(/[-_.\s/@]+/).filter(Boolean);
  const tokens = new Set([...nameTokens(listing.name), ...plain, ...listing.topics.flatMap((topic) => [topic.toLowerCase(), ...nameTokens(topic)])]);
  const role = [...tokens].find((token) => ROLE_TOKENS.has(token) || LANGUAGE_TOKENS.has(token));
  if (role) {
    score += 3;
    hints.push({ rule: "listing:name-token", text: role });
  }
  const company = new Set((options.orgTokens ?? []).map((token) => token.toLowerCase()));
  const namesCompany = nameTokens(listing.description).some((token) => company.has(token));
  const describedAsSurface = DESCRIPTION_RE.test(listing.description) || (namesCompany && COMPANY_DESCRIPTION_RE.test(listing.description));
  if (describedAsSurface) {
    score += 2;
    hints.push({ rule: "listing:description", text: listing.description.slice(0, 160) });
  }
  if (options.companyName?.(listing.name)) {
    score += 2;
    hints.push({ rule: "listing:company-name", text: listing.name });
  }
  const language = orgLanguageOf(listing.language);
  if (language !== "other") {
    score += 1;
    hints.push({ rule: "listing:language", text: listing.language ?? "" });
  }
  const pushed = Date.parse(listing.pushedAt);
  if (Number.isFinite(pushed) && now.getTime() - pushed <= 24 * MONTH) {
    score += 1;
    hints.push({ rule: "listing:pushed-within-24-months", text: listing.pushedAt });
  }
  const negative = NOT_A_SURFACE_RE.exec(listing.name) ?? NOT_A_SURFACE_DESCRIPTION_RE.exec(listing.description);
  if (negative) {
    score -= 3;
    hints.push({ rule: "listing:not-a-surface-word", text: negative[0] });
  }
  return { score, hints };
}

function stopOf(error: unknown): { stoppedBy: "rate-limit" | "budget" | "network"; resetAt?: string; detail: string } {
  if (error instanceof RateLimited) return { stoppedBy: "rate-limit", ...(error.resetAt ? { resetAt: error.resetAt } : {}), detail: error.message };
  if (error instanceof BudgetSpent) return { stoppedBy: "budget", detail: error.message };
  return { stoppedBy: "network", detail: error instanceof Error ? error.message : String(error) };
}

/**
 * Lists every login, drops forks, ranks the rest and returns the top maxCandidates plus everything left out
 * with its reason. OfflineMiss is not caught: an offline run that lacks a listing is not a partial run.
 */
export async function discoverRepos(logins: readonly string[], github: GitHubReader, budget: DiscoveryBudget, options: { now?: Date } & ScoreOptions = {}): Promise<Discovery> {
  const now = options.now ?? new Date();
  const listed: RepoListing[] = [];
  const skipped: Skipped[] = [];
  let stop: ReturnType<typeof stopOf> | undefined;
  for (const login of logins) {
    try {
      const repos = await github.listRepos(login);
      if (!repos) {
        skipped.push({ repo: login, reason: "unreadable", detail: `GitHub has no login ${login}` });
        continue;
      }
      if (repos.length > budget.maxListed) {
        for (const repo of repos.slice(budget.maxListed)) skipped.push({ repo: `${repo.owner}/${repo.name}`, reason: "budget", detail: `past the ${budget.maxListed} repositories listed per login` });
      }
      listed.push(...repos.slice(0, budget.maxListed));
    } catch (error) {
      if (error instanceof OfflineMiss) throw error;
      stop = stopOf(error);
      break;
    }
  }
  const seen = new Set<string>();
  const ranked: Candidate[] = [];
  for (const listing of listed) {
    const id = `${listing.owner}/${listing.name}`;
    if (seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    if (listing.fork) {
      skipped.push({ repo: id, reason: "fork" });
      continue;
    }
    if (listing.disabled) {
      skipped.push({ repo: id, reason: "unreadable", detail: "GitHub marks the repository disabled" });
      continue;
    }
    if (listing.sizeKb === 0) {
      skipped.push({ repo: id, reason: "empty-repo" });
      continue;
    }
    const { score, hints } = scoreListing(listing, now, options);
    if (score < 2) {
      skipped.push({ repo: id, reason: "not-a-surface", detail: `listing score ${score}${hints.length ? ` (${hints.map((hint) => hint.rule.replace(/^listing:/, "")).join(", ")})` : ""}` });
      continue;
    }
    ranked.push({ listing, score, hints });
  }
  ranked.sort((a, b) => b.score - a.score || b.listing.pushedAt.localeCompare(a.listing.pushedAt) || b.listing.stars - a.listing.stars || `${a.listing.owner}/${a.listing.name}`.localeCompare(`${b.listing.owner}/${b.listing.name}`));
  const candidates = ranked.slice(0, budget.maxCandidates);
  for (const left of ranked.slice(budget.maxCandidates)) skipped.push({ repo: `${left.listing.owner}/${left.listing.name}`, reason: "budget", detail: `listing score ${left.score}; past the ${budget.maxCandidates} candidates this run inspects` });
  return { candidates, skipped, ...(stop ? { stoppedBy: stop.stoppedBy, detail: stop.detail, ...(stop.resetAt ? { resetAt: stop.resetAt } : {}) } : {}) };
}

/** RunLimits at the end of a run. `complete` is false whenever anything stopped the run early. */
export function runLimits(input: { github: GitHubReader; meter: RunMeter; offline: boolean; wallMs: number; stoppedBy?: RunLimits["stoppedBy"]; networkErrors?: number; restResetAt?: string }): RunLimits {
  const rest = { ...input.github.limits(), ...(input.restResetAt !== undefined ? { resetAt: input.restResetAt } : {}) };
  return {
    restCalls: rest.calls,
    ...(rest.remaining !== undefined ? { restRemaining: rest.remaining } : {}),
    ...(rest.resetAt !== undefined ? { restResetAt: rest.resetAt } : {}),
    rawFetches: input.meter.rawFetches,
    registryCalls: input.meter.registryCalls,
    gitFetches: input.meter.gitFetches,
    clones: input.meter.clones,
    wallMs: input.wallMs,
    offline: input.offline,
    complete: input.stoppedBy === undefined && !input.networkErrors,
    ...(input.stoppedBy ? { stoppedBy: input.stoppedBy } : {}),
    ...(input.networkErrors ? { networkErrors: input.networkErrors } : {}),
  };
}
