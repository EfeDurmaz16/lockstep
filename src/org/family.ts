/**
 * Which surfaces are siblings: SDKs, CLIs and MCP servers of the same API. The sibling fact rules compare
 * only inside one family, so two SDKs of different APIs of one company (DocuSign eSignature and Rooms) are
 * never compared with each other.
 *
 * The stem of a repository name is what is left after the company's own name, language words and role words
 * are taken out: "docusign-esign-python-client" is "esign", "jotform-api-nodejs" is "". Design-pr2.md 5.6.
 */
import { LANGUAGE_TOKENS, nameTokens } from "./discover.js";
import type { ApiFamily, OrgSurface, SpecRef } from "./types.js";

/** Role words that say what a repository is, not which API it is for. */
const ROLE_TOKENS: ReadonlySet<string> = new Set(["sdk", "sdks", "client", "clients", "api", "apis", "lib", "library", "libs", "bindings", "cli", "mcp", "server", "official", "legacy", "beta", "wrapper", "rest", "http", "openapi", "core", "v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"]);
/** Language and platform words beyond the listing tokens, as repository names spell them. */
const PLATFORM_TOKENS: ReadonlySet<string> = new Set(["nodejs", "javascript", "python3", "py3", "dotnetcore", "netcore", "ios", "android", "scala", "objc", "objectivec", "elixir", "dart", "flutter", "perl", "clojure", "haskell", "lua", "cpp", "c", "r", "deno", "bun", "cs"]);

/** "getbrevo" -> also "brevo"; "stripe-inc" -> also "stripe": the company name inside a login. */
const LOGIN_AFFIXES = /^(get|try|use|join|hq|the)(?=[a-z]{3,})|(?<=[a-z]{3,})(hq|inc|io|app|labs|dev|oss|team|official|api|sdk|sdks)$/;

/** Lower-case tokens that stand for the company itself: every login, its name tokens, and the login without its affix. */
export function orgTokensOf(logins: readonly string[], extra: readonly string[] = []): string[] {
  const out = new Set<string>();
  for (const value of [...logins, ...extra]) {
    const lower = value.toLowerCase();
    if (!lower) continue;
    out.add(lower);
    for (const token of nameTokens(value)) out.add(token);
    const bare = lower.replace(LOGIN_AFFIXES, "");
    if (bare && bare !== lower) out.add(bare);
  }
  return [...out].sort();
}

/**
 * The name's tokens, with a company token joined to a language word split in two: "datadogpy" reads "datadog" and "py".
 * Only a company token of four or more letters is split off, so a short login does not cut ordinary words.
 */
export function companyNameTokens(name: string, orgTokens: ReadonlySet<string>): string[] {
  return nameTokens(name).flatMap((token) => {
    if (orgTokens.has(token)) return [token];
    for (const company of orgTokens) {
      if (company.length >= 4 && token.startsWith(company) && LANGUAGE_TOKENS.has(token.slice(company.length))) return [company, token.slice(company.length)];
    }
    return [token];
  });
}

function stemOf(name: string, orgTokens: ReadonlySet<string>): string {
  const bare = name.replace(/^@[^/]+\//, "");
  const tokens = companyNameTokens(bare, orgTokens).filter((token) => !orgTokens.has(token) && !LANGUAGE_TOKENS.has(token) && !PLATFORM_TOKENS.has(token) && !ROLE_TOKENS.has(token) && !/^\d+$/.test(token));
  return tokens.join("-");
}

/**
 * A repository named for the company and a language and nothing else ("cronofy-ruby", "cloudinary_php", "posthog-js",
 * "node-sdks" of livekit): the usual name of a company's library for that language. Role words may stand next to them,
 * and an SDK word may stand in for the company's name ("server-sdk-kotlin", "api-client-go"). A name with any other word
 * is not one, and neither is a name of languages only ("go-lua") or of a language and a word like "core" ("core-go").
 * "bare" means the name is one language word and nothing else ("go", "javascript"): the caller must find the company
 * elsewhere, in the package name.
 */
export function languageLibraryName(repoName: string, orgTokens: readonly string[]): "named" | "bare" | undefined {
  const company = new Set(orgTokens.map((token) => token.toLowerCase()));
  const tokens = companyNameTokens(repoName, company);
  const language = (token: string): boolean => LANGUAGE_TOKENS.has(token) || PLATFORM_TOKENS.has(token);
  if (!tokens.some(language) || !tokens.every((token) => company.has(token) || language(token) || ROLE_TOKENS.has(token))) return undefined;
  if (tokens.some((token) => company.has(token) || SDK_WORDS.has(token))) return "named";
  return tokens.length === 1 ? "bare" : undefined;
}

/** Role words that name an SDK by themselves. */
const SDK_WORDS: ReadonlySet<string> = new Set(["sdk", "sdks", "client", "clients", "api", "apis"]);

/** The family stem of a repository (and, when the repository name says nothing, of its package). "" when nothing is left. */
export function familyStem(repoName: string, packageName: string | undefined, orgTokens: readonly string[]): string {
  const tokens = new Set(orgTokens.map((token) => token.toLowerCase()));
  const fromRepo = stemOf(repoName, tokens);
  if (fromRepo || !packageName) return fromRepo;
  return stemOf(packageName.split(/[/:]/).pop() ?? packageName, tokens);
}

function surfaceStem(surface: OrgSurface, orgTokens: readonly string[]): string {
  const name = surface.dir ? `${surface.repo.name}-${surface.dir.split("/").pop()}` : surface.repo.name;
  return familyStem(name, surface.package?.name, orgTokens);
}

function stemTokens(stem: string): string[] {
  return stem ? stem.split("-") : [];
}

/**
 * Surfaces grouped by stem; each spec joins the family whose stem matches its repository's (or the only family);
 * two families merge when a surface in each names the same spec hash or spec URL; a lone surface with a stem of its
 * own joins the "" family when that family has surfaces and no other family shares a word with it.
 */
export function groupFamilies(surfaces: readonly OrgSurface[], specs: readonly SpecRef[], orgTokens: readonly string[], options: { name?: string } = {}): ApiFamily[] {
  const byStem = new Map<string, OrgSurface[]>();
  for (const surface of surfaces) {
    const stem = surfaceStem(surface, orgTokens);
    byStem.set(stem, [...(byStem.get(stem) ?? []), surface]);
  }

  // Merge stems whose surfaces share a spec hash or a spec URL.
  const specKeys = (surface: OrgSurface): string[] => surface.manifests.flatMap((manifest) => [manifest.specHash ? `hash:${manifest.specHash}` : "", manifest.specUrl ? `url:${manifest.specUrl}` : ""]).filter(Boolean);
  const owner = new Map<string, string>();
  const parent = new Map<string, string>([...byStem.keys()].map((stem) => [stem, stem]));
  const find = (stem: string): string => {
    let at = stem;
    while (parent.get(at) !== at) at = parent.get(at)!;
    return at;
  };
  for (const [stem, members] of [...byStem.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (const key of members.flatMap(specKeys)) {
      const seen = owner.get(key);
      if (seen === undefined) owner.set(key, stem);
      else {
        const left = find(seen);
        const right = find(stem);
        if (left !== right) {
          // The shorter stem (often "") names the merged family.
          const [keep, drop] = left.length <= right.length ? [left, right] : [right, left];
          parent.set(drop, keep);
        }
      }
    }
  }
  const merged = new Map<string, OrgSurface[]>();
  for (const [stem, members] of byStem) {
    const root = find(stem);
    merged.set(root, [...(merged.get(root) ?? []), ...members]);
  }

  // A lone surface with a stem joins "" when "" has surfaces and no other family shares a word with it.
  if (merged.get("")?.length) {
    for (const [stem, members] of [...merged.entries()]) {
      if (stem === "" || members.length !== 1) continue;
      const words = stemTokens(stem);
      const shared = [...merged.keys()].some((other) => other !== stem && other !== "" && stemTokens(other).some((word) => words.includes(word)));
      if (shared) continue;
      merged.set("", [...merged.get("")!, ...members]);
      merged.delete(stem);
    }
  }

  const families: ApiFamily[] = [...merged.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([stem, members]) => ({
      id: stem,
      name: stem || options.name || "",
      specs: [],
      surfaces: [...members].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    }));
  if (!families.length && specs.length) families.push({ id: "", name: options.name ?? "", specs: [], surfaces: [] });
  for (const spec of specs) {
    const stem = spec.repo ? familyStem(spec.repo.name, undefined, orgTokens) : "";
    const target = families.length === 1 ? families[0]! : (families.find((family) => family.id === stem) ?? families.find((family) => family.id === ""));
    if (target) target.specs.push(spec);
    else families.push({ id: stem, name: stem || options.name || "", specs: [spec], surfaces: [] });
  }
  return families;
}
