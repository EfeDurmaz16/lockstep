/**
 * The four doors of `lockstep org`: an org name, a domain, a package, or a docs URL, each turned into the
 * GitHub logins the company publishes under, with how each login was found (the report header shows it).
 *
 * A name is taken as a login only when GitHub says it is an organization, or a personal account whose
 * profile links the name's own domain: "brevo", "fly" and "postmark" are personal accounts of other people.
 * Otherwise the domain door runs on <name>.com, then <name>.io: the site's links to github.com are counted,
 * and the top login must carry the domain in its profile or own a repository whose homepage is on it.
 * There is no hand-kept table of extra logins (design decision 9); --also adds one.
 */
import type { RuntimeContext } from "../runtime/index.js";
import { createGitHubReader, type GitHubReader } from "./github.js";
import { createRegistryClient, githubRepoOf, type RegistryClient } from "./registry.js";
import { repoCanonical } from "./repo-view.js";
import { memoryFactStore, type FactStore } from "./store.js";
import { PACKAGE_SYSTEMS, type OrgInput, type PackageSystem } from "./types.js";

export interface LoginResolution {
  logins: string[];
  via: Array<{ login: string; how: string; url?: string }>;
  docsUrl?: string;
}

export interface ResolveDeps {
  github?: GitHubReader;
  registry?: RegistryClient;
  store?: FactStore;
  /** Test seam: the origin a domain's pages are read from. Default https://<domain>. Never reachable from argv or env. */
  siteUrl?: (domain: string) => string;
}

/** An organization with this many public repositories or fewer holds almost nothing of the company's. */
const NEAR_EMPTY_REPOS = 2;
/** The registries whose package names are plain words, asked for a package named like a near-empty organization. */
const NAMESAKE_SYSTEMS: readonly PackageSystem[] = ["npm", "pypi", "rubygems", "nuget"];

const FORMS = "an org name (stripe), a domain (brevo.com), a package (npm:postmark, pypi:dwollav2, maven:com.brevo:brevo) or a docs URL (https://api.jotform.com/docs)";
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const SYSTEM_ALIASES: Record<string, PackageSystem> = { gem: "rubygems", composer: "packagist", golang: "go", pip: "pypi" };
/** First path segments of github.com that are not accounts. */
const NOT_A_LOGIN = new Set([
  "about", "apps", "blog", "collections", "contact", "customer-stories", "enterprise", "events", "explore", "features", "git-guides", "github", "issues", "join",
  "login", "logout", "marketplace", "new", "notifications", "orgs", "pricing", "pulls", "readme", "resources", "search", "security", "settings", "site", "solutions",
  "sponsors", "team", "topics", "trending", "users", "codespaces", "premium-support", "signup", "home", "dashboard", "assets", "images",
]);
const PAGE_BYTES = 2 * 1024 * 1024;
const DOCS_EXTRA_PAGES = 5;

/** "stripe" -> org; "brevo.com" -> domain; "npm:postmark", "maven:com.brevo:brevo" -> package; "https://..." -> docs. */
export function parseOrgInput(text: string): OrgInput {
  const value = text.trim();
  const github = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/?$/i.exec(value);
  if (github && LOGIN_RE.test(github[1]!)) return { kind: "org", login: github[1]! };
  if (/^https?:\/\//i.test(value)) {
    try {
      return { kind: "docs", url: new URL(value).href };
    } catch {
      throw new Error(`"${value}" is not a URL. Give ${FORMS}.`);
    }
  }
  const pkg = /^([a-z]+):(.+)$/i.exec(value);
  if (pkg) {
    const word = pkg[1]!.toLowerCase();
    const system = (PACKAGE_SYSTEMS as readonly string[]).includes(word) ? (word as PackageSystem) : SYSTEM_ALIASES[word];
    if (!system) throw new Error(`"${word}" is not a package registry Lockstep reads (${PACKAGE_SYSTEMS.join(", ")}). Give ${FORMS}.`);
    const name = pkg[2]!.trim();
    if (system === "maven" && !/^[^:\s]+:[^:\s]+$/.test(name)) throw new Error(`a Maven package is maven:<groupId>:<artifactId>, as in maven:com.brevo:brevo; "${value}" is not.`);
    if (!name || /\s/.test(name)) throw new Error(`"${value}" names no package. Give ${FORMS}.`);
    return { kind: "package", system, name };
  }
  if (DOMAIN_RE.test(value)) return { kind: "domain", domain: value.toLowerCase().replace(/^www\./, "") };
  if (LOGIN_RE.test(value)) return { kind: "org", login: value };
  throw new Error(`"${value}" is not one of the four inputs. Give ${FORMS}.`);
}

/** The host of a URL or bare host, lower-case, without "www.". */
function hostOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** True when `value` (a URL or host) is on `domain` or one of its subdomains. */
export function onDomain(value: string | undefined, domain: string): boolean {
  const host = hostOf(value);
  const target = domain.toLowerCase().replace(/^www\./, "");
  return host !== undefined && (host === target || host.endsWith(`.${target}`));
}

/** docs.jotform.com -> jotform.com. Two-letter second-level forms (example.co.uk) are kept whole. */
export function siteDomainOf(host: string): string {
  const labels = host.toLowerCase().replace(/^www\./, "").split(".");
  if (labels.length < 3) return labels.join(".");
  const rest = labels.slice(1);
  if (rest.length === 2 && rest[0]!.length <= 3 && rest[1]!.length === 2) return labels.join(".");
  return rest.join(".");
}

interface LinkCount {
  login: string;
  links: number;
  repos: Set<string>;
}

/**
 * github.com/<login>[/<repo>] links in a page, counted per login. The host must be github.com itself (or
 * www.github.com): docs.github.com/site-policy/... is a docs page, not the login site-policy.
 */
export function githubLinksIn(text: string): Map<string, LinkCount> {
  const counts = new Map<string, LinkCount>();
  for (const match of text.matchAll(/(?<![A-Za-z0-9.-])(?:www\.)?github\.com\/(?:orgs\/)?([A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38})(?:\/([A-Za-z0-9._-]+))?/gi)) {
    const login = match[1]!;
    const key = login.toLowerCase();
    if (NOT_A_LOGIN.has(key)) continue;
    const entry = counts.get(key) ?? { login, links: 0, repos: new Set<string>() };
    entry.links += 1;
    const repo = match[2]?.replace(/\.git$/i, "").toLowerCase();
    if (repo && !/^(issues|pulls|discussions|releases|wiki|blob|tree)$/.test(repo)) entry.repos.add(repo);
    counts.set(key, entry);
  }
  return counts;
}

function mergeLinkCounts(into: Map<string, LinkCount>, from: Map<string, LinkCount>): void {
  for (const [key, entry] of from) {
    const known = into.get(key);
    if (!known) into.set(key, { login: entry.login, links: entry.links, repos: new Set(entry.repos) });
    else {
      known.links += entry.links;
      for (const repo of entry.repos) known.repos.add(repo);
    }
  }
}

export async function resolveLogins(input: OrgInput, ctx: RuntimeContext, also: readonly string[] = [], deps: ResolveDeps = {}): Promise<LoginResolution> {
  const store = deps.store ?? memoryFactStore(() => ctx.now());
  const github = deps.github ?? createGitHubReader(ctx, store);
  const registry = deps.registry ?? createRegistryClient(ctx, store);
  const siteUrl = deps.siteUrl ?? ((domain: string) => `https://${domain}`);
  const githubWeb = ctx.endpoints.githubWeb.replace(/\/+$/, "");
  const pagesRead: string[] = [];

  /** One page, kept in the fact store for 24 hours. `url` is where redirects ended, for resolving relative links. */
  const readPage = async (url: string): Promise<{ text: string; url: string } | undefined> => {
    const key = { kind: "http" as const, url };
    const known = store.get<{ status: number; text: string; finalUrl?: string }>(key);
    if (known && (known.fresh || store.offline)) return known.value.status === 200 ? { text: known.value.text, url: known.value.finalUrl ?? url } : undefined;
    pagesRead.push(url);
    try {
      const result = await ctx.http(url, { headers: { accept: "text/html, text/plain;q=0.9, */*;q=0.5" }, policy: { maxBodyBytes: PAGE_BYTES, redirects: "public" } });
      const text = result.status === 200 ? result.text() : "";
      store.put(key, { status: result.status, text, finalUrl: result.url });
      return result.status === 200 ? { text, url: result.url } : undefined;
    } catch {
      // No answer: kept only for a replay, which then reads the same nothing.
      store.putFailure(key, { status: 0, text: "" });
      return undefined;
    }
  };

  /** A login belongs to the domain when its profile names the domain or one of its repositories' homepages is on it. */
  const owns = async (login: string, domain: string): Promise<string | undefined> => {
    const profile = await github.profile(login);
    if (!profile) return undefined;
    if (onDomain(profile.blog, domain)) return `its GitHub profile names ${profile.blog}`;
    const repos = await github.listRepos(login);
    const home = repos?.find((repo) => onDomain(repo.homepage, domain));
    return home ? `its repository ${home.owner}/${home.name} names ${home.homepage} as its homepage` : undefined;
  };

  /** Ranks github.com logins linked from pages and returns the top one the domain check accepts, plus siblings. */
  const fromPages = async (pages: ReadonlyArray<{ text: string; url: string }>, domain: string, where: string): Promise<LoginResolution["via"]> => {
    const counts = new Map<string, LinkCount>();
    for (const page of pages) mergeLinkCounts(counts, githubLinksIn(page.text));
    const ranked = [...counts.values()].sort((a, b) => b.links - a.links || b.repos.size - a.repos.size || a.login.localeCompare(b.login));
    for (const top of ranked.slice(0, 3)) {
      const why = await owns(top.login, domain);
      if (!why) continue;
      const via: LoginResolution["via"] = [{ login: top.login, how: `${where} links github.com/${top.login} ${top.links} time(s), and ${why}`, url: `${githubWeb}/${top.login}` }];
      for (const other of ranked) {
        if (other.login.toLowerCase() === top.login.toLowerCase() || other.repos.size < 2) continue;
        via.push({ login: other.login, how: `${where} links ${other.repos.size} repositories of github.com/${other.login}`, url: `${githubWeb}/${other.login}` });
      }
      return via;
    }
    return [];
  };

  /** A docs page plus up to 5 same-origin pages whose link text names an SDK, a library, a client or a tool. */
  const docsPages = async (start: string): Promise<Array<{ text: string; url: string }>> => {
    const first = await readPage(start);
    if (!first) return [];
    const pages = [first];
    const origin = new URL(first.url).origin;
    const queued = new Set([first.url, start]);
    for (const match of first.text.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      if (queued.size > DOCS_EXTRA_PAGES + 1) break;
      if (!/sdk|librar|client|tool/i.test(match[2]!.replace(/<[^>]+>/g, " "))) continue;
      let next: URL;
      try {
        next = new URL(match[1]!, first.url);
      } catch {
        continue;
      }
      if (next.origin !== origin || queued.has(next.href)) continue;
      queued.add(next.href);
      const page = await readPage(next.href);
      if (page) pages.push(page);
    }
    return pages;
  };

  /** The site's home page and llms.txt; then the docs door on developers.<domain> and docs.<domain>, which is where
   *  a company's SDK links usually are (brevo.com links no repository; developers.brevo.com does). */
  const domainDoor = async (domain: string): Promise<LoginResolution["via"]> => {
    const base = siteUrl(domain).replace(/\/+$/, "");
    const pages = (await Promise.all([readPage(`${base}/`), readPage(`${base}/llms.txt`)])).filter((page): page is { text: string; url: string } => page !== undefined);
    const via = await fromPages(pages, domain, domain);
    if (via.length) return via;
    for (const sub of [`developers.${domain}`, `docs.${domain}`]) {
      const found = await fromPages(await docsPages(`${siteUrl(sub).replace(/\/+$/, "")}/`), domain, `the docs at ${sub}`);
      if (found.length) return found;
    }
    return [];
  };

  /**
   * An organization with almost nothing in it (GitHub's "postmark" holds one repository) leaves the company's code under
   * another login. The packages named exactly like the organization on npm, PyPI, RubyGems and NuGet are asked for their
   * source repository; a login that two or more of them lead to (after GitHub's redirect of a moved repository) is
   * taken. One registry alone is not enough: a package name is free to take, and npm's "gitlab" is a community client.
   */
  const ownersOfNamesakePackages = async (name: string): Promise<LoginResolution["via"]> => {
    const owners = new Map<string, Array<{ system: PackageSystem; repo: string }>>();
    for (const system of NAMESAKE_SYSTEMS) {
      const ref = { system, name };
      const fact = await registry.lookupPackage(ref);
      if (fact.status !== "published") continue;
      let stated = githubRepoOf(fact.sourceRepo?.url);
      if (!stated && fact.defaultVersion) {
        const version = await registry.lookupVersion(ref, fact.defaultVersion);
        stated = githubRepoOf(version?.sourceRepo?.url);
      }
      if (!stated) continue;
      const repo = await repoCanonical(stated, ctx, store);
      if (!repo || repo.owner === name.toLowerCase()) continue;
      owners.set(repo.owner, [...(owners.get(repo.owner) ?? []), { system, repo: `${repo.owner}/${repo.name}` }]);
    }
    return [...owners.entries()]
      .filter(([, rows]) => rows.length >= 2)
      .map(([login, rows]) => ({ login, how: `github.com/${name} holds almost nothing, and the packages named ${name} on ${rows.map((row) => `${row.system} (${row.repo})`).join(" and ")} lead to github.com/${login}`, url: `${githubWeb}/${login}` }));
  };

  let via: LoginResolution["via"] = [];
  let docsUrl: string | undefined;
  let refused: string | undefined;
  switch (input.kind) {
    case "org": {
      const profile = await github.profile(input.login);
      const own = [`${input.login.toLowerCase()}.com`, `${input.login.toLowerCase()}.io`];
      if (profile && (profile.type === "Organization" || own.some((domain) => onDomain(profile.blog, domain)))) {
        via.push({ login: input.login, how: profile.type === "Organization" ? "the name is a GitHub organization" : `the name is a GitHub account whose profile names ${profile.blog}`, url: `${githubWeb}/${input.login}` });
        const blogHost = hostOf(profile.blog);
        if (blogHost) {
          // Other logins the company's own site links to, with at least 2 repositories each (octokit from github).
          const page = await readPage(`${siteUrl(blogHost).replace(/\/+$/, "")}/`);
          for (const other of page ? githubLinksIn(page.text).values() : []) {
            if (other.login.toLowerCase() === input.login.toLowerCase() || other.repos.size < 2) continue;
            via.push({ login: other.login, how: `${blogHost}, the site the profile names, links ${other.repos.size} repositories of github.com/${other.login}`, url: `${githubWeb}/${other.login}` });
          }
        }
        if (profile.type === "Organization" && profile.publicRepos !== undefined && profile.publicRepos <= NEAR_EMPTY_REPOS) {
          for (const found of await ownersOfNamesakePackages(input.login)) {
            if (!via.some((entry) => entry.login.toLowerCase() === found.login)) via.push(found);
          }
        }
        break;
      }
      if (profile) refused = `the GitHub account "${input.login}" is a personal account whose profile does not name ${own.join(" or ")}`;
      for (const domain of own) {
        via = await domainDoor(domain);
        if (via.length) {
          via[0] = { ...via[0]!, how: `${via[0]!.how}${refused ? ` (${refused})` : ` (the name "${input.login}" is not a GitHub login)`}` };
          break;
        }
      }
      break;
    }
    case "domain":
      via = await domainDoor(input.domain);
      break;
    case "package": {
      const fact = await registry.lookupPackage({ system: input.system, name: input.name });
      let repo = githubRepoOf(fact.sourceRepo?.url);
      if (!repo && fact.defaultVersion) {
        const version = await registry.lookupVersion({ system: input.system, name: input.name }, fact.defaultVersion);
        repo = githubRepoOf(version?.sourceRepo?.url) ?? version?.links.map((link) => githubRepoOf(link.url)).find(Boolean);
      }
      if (!repo && input.system === "go") repo = githubRepoOf(`https://${input.name}`);
      if (repo) via.push({ login: repo.owner, how: `the registry entry of ${input.system}:${input.name} names github.com/${repo.owner}/${repo.name}`, url: `${githubWeb}/${repo.owner}/${repo.name}` });
      else pagesRead.push(...fact.sources.map((source) => source.url));
      break;
    }
    case "docs": {
      docsUrl = input.url;
      const host = new URL(input.url).hostname;
      via = await fromPages(await docsPages(input.url), siteDomainOf(host), `the docs at ${host}`);
      break;
    }
  }

  for (const login of also) {
    if (!via.some((entry) => entry.login.toLowerCase() === login.toLowerCase())) via.push({ login, how: "given with --also", url: `${githubWeb}/${login}` });
  }
  if (!via.length) {
    const read = pagesRead.length ? ` Pages read: ${[...new Set(pagesRead)].join(", ")}.` : "";
    const name = input.kind === "org" ? input.login : input.kind === "domain" ? input.domain : input.kind === "package" ? `${input.system}:${input.name}` : input.url;
    const domainForm = input.kind === "org" ? ` or give the company's domain (${input.login.toLowerCase()}.com)` : " or give the company's domain (example.com)";
    throw new Error(`no GitHub login was found for ${name}${refused ? `: ${refused}` : ""}.${read} Name the login with --also <login>,${domainForm}.`);
  }
  return { logins: via.map((entry) => entry.login), via, ...(docsUrl ? { docsUrl } : {}) };
}
