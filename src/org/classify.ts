/**
 * What one repository is (sdk, cli, mcp, spec, docs or other), in which language, and who stands behind it
 * (first-party, vendor-generated, community, deprecated, archived), each with the files and lines that say
 * so. The rules are the labeling definitions of design-pr2.md 4.3 and 5.5, first match wins.
 */
import type { GeneratorFingerprint, GeneratorId } from "../read/dialects/fingerprint.js";
import { nameTokens, orgLanguageOf, scoreListing } from "./discover.js";
import { languageLibraryName, orgTokensOf } from "./family.js";
import { manifestsIn, type ManifestHit } from "./packages.js";
import type { RegistryFact } from "./registry.js";
import { FileTooLarge, readCapped, type RepoView } from "./repo-view.js";
import { githubPage, parentDir, type ClassEvidence, type PackageRef, type PackageSystem, type Provenance, type RepoKind, type RepoListing, type SurfaceKind, type TreeEntry } from "./types.js";

export interface Classification {
  kind: RepoKind;
  language: string;
  provenance: Provenance;
  because: ClassEvidence[];
  /** Sub-surfaces found inside one repo (a CLI shipped inside the Python SDK, packages of a monorepo). */
  parts: Array<{ kind: SurfaceKind; language: string; dir: string; because: ClassEvidence[] }>;
}

export interface ClassifyExtra {
  /** Manifests already read (manifestsIn); read here when absent. */
  hits?: readonly ManifestHit[];
  /** The listing score (scoreListing); computed here when absent. */
  score?: number;
  /** Registry answers for the repository's packages: a deprecated default version marks the repo deprecated. */
  registry?: readonly RegistryFact[];
  /** The primary package, when packages.ts picked one; its system names the language. */
  primary?: PackageRef;
  now?: Date;
}

const VENDOR_GENERATORS: ReadonlySet<GeneratorId> = new Set(["stainless", "fern", "speakeasy", "apimatic", "liblab", "sideko", "konfig"]);
const MCP_DEPENDENCIES: ReadonlySet<string> = new Set(["@modelcontextprotocol/sdk", "mcp", "fastmcp", "github.com/mark3labs/mcp-go", "github.com/modelcontextprotocol/go-sdk"]);
const SERVER_ENTRY = /(^|\/)(src\/)?(server|index|main|__main__|app|cli)\.(ts|mts|js|mjs|py|go)$|(^|\/)cmd\/[^/]+\/main\.go$/;
const SOURCE_EXT = /\.(ts|mts|js|mjs|cjs|py|go|java|kt|cs|php|rb|swift|rs|dart|scala|m|mm)$/;
const SDK_ROLE_TOKENS: ReadonlySet<string> = new Set(["sdk", "sdks", "client", "clients", "api", "apis", "openapi"]);
const SDK_DESCRIPTION = /\b(sdks?|client|library|wrapper|bindings|api)\b/i;
/**
 * A description that names the repository a client of an API: "Node.js client for Replicate", "JavaScript wrapper for
 * the PagerDuty API", "The Official Twilio SendGrid Golang API Library", "Java library provides convenient access to
 * TrueLayer APIs", "Android Developer kit for GetResponse API v3".
 */
const SDK_CLIENT_DESCRIPTION = /\b(sdk|client|client library|wrapper|bindings|api library|developer kit)\b|\blibrar(y|ies)\b[^.]{0,80}\bapis?\b/i;
/** A homepage on a docs page of a libraries or SDKs section (segment.com/libraries/python, posthog.com/docs/libraries/ruby). */
const LIBRARY_HOMEPAGE = /^https?:\/\/[^/]+\/(?:[^?#]*\/)?(libraries|sdks?|client-libraries)(\/|$)/i;
/** The listing calls the repository a command-line program. */
const CLI_DESCRIPTION = /\b(cli|command[- ]line( interface| tool)?)\b/i;
/** Name words of a repository that shows how to use something, or documents it, rather than being it. */
/** Folder words of test code: a package under integration-test/ is a test of the SDK, not a part of it. */
const TEST_TOKENS: ReadonlySet<string> = new Set(["test", "tests", "testing", "integration", "e2e", "fixtures", "benchmarks"]);
const EXAMPLE_TOKENS: ReadonlySet<string> = new Set(["example", "examples", "sample", "samples", "demo", "demos", "starter", "template", "templates", "boilerplate", "tutorial", "tutorials", "workshop", "quickstart", "training", "docs", "cookbook", "cookbooks", "recipes", "playground", "course", "courses"]);
const MCP_CONFIG_FILES = /(^|\/)(\.mcp\.json|gemini-extension\.json|server\.json|mcp\.json|smithery\.yaml)$/;
const SPEC_EXT = /\.(ya?ml|json|graphql|gql)$/i;
const DOCS_ROOT_FILES = /^(docs\.json|mint\.json|docusaurus\.config\.(js|ts|mjs|cjs)|mkdocs\.ya?ml|fern\/docs\.yml)$/;
const README = /^readme(\.(md|markdown|rst|txt))?$/i;
export const DESCRIPTION_DEPRECATED = /\b(deprecated|no longer (actively )?(maintained|supported)|unmaintained|superseded by|end[- ]of[- ]life)\b/i;
/**
 * A README line that says the repository itself is deprecated. The subject must be the SDK, library or project
 * ("This SDK is deprecated", "The Asana Ruby SDK is no longer supported"), or the line is a deprecation heading. A
 * line about something else is not enough: "Python 3.10 ... no longer maintained upstream" (dropbox-sdk-python) is
 * about Python, and "The PageAction event type is deprecated" (video-core-js) is about one event type.
 */
const README_SUBJECT = String.raw`\b(this|the|our)\s+(?:[\w.@/+#-]+\s+){0,4}?(sdk|library|package|repository|repo|project|client|module|gem|cli|plugin|integration|wrapper|bindings)\b`;
const README_STATE = String.raw`\b(is|has been|was|are|have been)\s+(now\s+|officially\s+|being\s+)?(deprecated|archived|retired|unmaintained|superseded|sunset|discontinued|no longer (actively )?(maintained|supported|developed|updated))\b`;
const README_DEPRECATED: readonly RegExp[] = [
  /^[\s#>*_!:[\]-]*(⚠️\s*)?(deprecated|deprecation notice)\b/i,
  new RegExp(`${README_SUBJECT}.{0,60}?${README_STATE}`, "i"),
];

/**
 * The part of a deprecation line that says it, for a quote: the subject and its state ("The Asana Ruby SDK is no
 * longer supported"), or the heading word. undefined when the line is not a deprecation line.
 */
export function deprecationPhrase(line: string): string | undefined {
  for (const pattern of README_DEPRECATED) {
    const match = pattern.exec(line);
    if (match) return match[0].replace(/^[\s#>*_!:[\]-]+/, "").trim();
  }
  return undefined;
}
/** A GitHub login named as a community organization: supabase-community, community-acme. */
const COMMUNITY_LOGIN = /(^|[-_])community([-_]|$)/i;
const SYSTEM_LANGUAGE: Record<PackageSystem, string> = { npm: "javascript", pypi: "python", go: "go", maven: "java", rubygems: "ruby", nuget: "csharp", packagist: "php" };

function regexEscape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function readHead(view: RepoView, path: string, lines: number): Promise<string[]> {
  const text = await readCapped(view, path, 512 * 1024);
  return text === undefined ? [] : text.split(/\r?\n/).slice(0, lines);
}

function isMcpDependency(name: string): boolean {
  const lower = name.toLowerCase();
  return MCP_DEPENDENCIES.has(lower) || lower.startsWith("@modelcontextprotocol/") || lower.startsWith("modelcontextprotocol/") || lower.startsWith("github.com/modelcontextprotocol/");
}

function languageFor(system: PackageSystem | undefined, listing: RepoListing, entries: readonly TreeEntry[]): string {
  if (!system) return orgLanguageOf(listing.language);
  if (system === "npm") return listing.language === "TypeScript" || entries.some((entry) => entry.path === "tsconfig.json") ? "typescript" : "javascript";
  if (system === "maven") return listing.language === "Kotlin" ? "kotlin" : "java";
  return SYSTEM_LANGUAGE[system];
}

/** The README line that shows `name` run as a shell command: "$ name ...", "name --help", "npx name ...", or inline
 *  code with an argument, as in "`name app upload`". */
function commandLine(readme: readonly string[], name: string): { line: number; text: string } | undefined {
  const escaped = regexEscape(name);
  const pattern = new RegExp(`^(\\$\\s+|>\\s+)?(npx\\s+|pipx\\s+run\\s+|uvx\\s+|go\\s+run\\s+\\S*)?${escaped}(\\s|$)`);
  const inline = new RegExp(`\`(\\$\\s+)?(npx\\s+)?${escaped}\\s+[^\`\\s][^\`]*\``);
  for (let i = 0; i < readme.length; i += 1) {
    const line = readme[i]!.trim().replace(/^`+|`+$/g, "");
    if (pattern.test(line) || inline.test(readme[i]!)) return { line: i + 1, text: readme[i]!.trim().slice(0, 200) };
  }
  return undefined;
}

/** A file that declares MCP servers by address (.mcp.json, gemini-extension.json, server.json), at depth 2 or less. */
async function mcpConfigFile(view: RepoView, entries: readonly TreeEntry[]): Promise<{ file: string; line: number; text: string } | undefined> {
  const files = entries.filter((entry) => entry.type === "blob" && MCP_CONFIG_FILES.test(entry.path) && entry.path.split("/").length <= 2).slice(0, 4);
  for (const entry of files) {
    const lines = await readHead(view, entry.path, 200);
    const at = lines.findIndex((line) => /"mcpServers"|modelcontextprotocol|"(httpUrl|url)"\s*:\s*"https:\/\/[^"]*mcp/i.test(line));
    if (at >= 0) return { file: entry.path, line: at + 1, text: lines[at]!.trim().slice(0, 200) };
  }
  return undefined;
}

async function specFiles(view: RepoView, entries: readonly TreeEntry[], specRepo: boolean): Promise<ClassEvidence[]> {
  const candidates = entries
    .filter((entry) => entry.type === "blob" && SPEC_EXT.test(entry.path))
    // At the root only a file whose name says spec (openapi.yaml, swagger.json, api.yml, schema.graphql), unless the
    // repository's own name says it holds a spec (Xero-OpenAPI keeps xero_accounting.yaml): reading every codecov.yml
    // and docker-compose.yml of every candidate spent the raw-read budget on files that are never a spec.
    .filter((entry) => (!entry.path.includes("/") && (specRepo || /openapi|swagger|spec|api|schema|\.(graphql|gql)$/i.test(entry.path))) || /^(spec|specs|openapi|swagger|schema|api)\//i.test(entry.path))
    .filter((entry) => !/(^|\/)(package(-lock)?|tsconfig|composer|renovate|\.?eslintrc|\.prettierrc|lerna|nx|turbo|vercel|netlify|app)\.json$|(^|\/)\.[^/]*$/i.test(entry.path))
    .sort((a, b) => Number(/openapi|swagger|spec|api/i.test(b.path)) - Number(/openapi|swagger|spec|api/i.test(a.path)) || (a.path < b.path ? -1 : 1))
    .slice(0, 6);
  const found: ClassEvidence[] = [];
  for (const entry of candidates) {
    let text: string | undefined;
    try {
      text = await view.read(entry.path, { maxBytes: 4 * 1024 * 1024 });
    } catch (error) {
      if (!(error instanceof FileTooLarge)) throw error;
      if (/openapi|swagger/i.test(entry.path)) found.push({ rule: "kind:spec-file-name", file: entry.path, text: "too large to read; named as an OpenAPI or Swagger file" });
      continue;
    }
    if (text === undefined) continue;
    if (/\.(graphql|gql)$/i.test(entry.path)) {
      const at = text.split(/\r?\n/).findIndex((line) => /^\s*(type|schema|extend type)\s+(Query|Mutation)\b/.test(line));
      if (at >= 0) found.push({ rule: "kind:spec-graphql", file: entry.path, line: at + 1, text: text.split(/\r?\n/)[at]!.trim() });
      continue;
    }
    const lines = text.split(/\r?\n/);
    const head = /\.json$/i.test(entry.path) ? /"(openapi|swagger)"\s*:\s*"([^"]+)"/.exec(text) : null;
    const yamlAt = lines.findIndex((line) => /^["']?(openapi|swagger)["']?\s*:/.test(line));
    const hasPaths = /\.json$/i.test(entry.path) ? /"paths"\s*:/.test(text) : lines.some((line) => /^["']?paths["']?\s*:/.test(line));
    if (!hasPaths) continue;
    if (head) found.push({ rule: "kind:spec-openapi", file: entry.path, text: `${head[1]}: ${head[2]}` });
    else if (yamlAt >= 0) found.push({ rule: "kind:spec-openapi", file: entry.path, line: yamlAt + 1, text: lines[yamlAt]!.trim() });
  }
  return found;
}

/** Kind, language and provenance of one repository, with the evidence for each. */
export async function classifyRepo(listing: RepoListing, view: RepoView, generator: GeneratorFingerprint, logins: readonly string[], extra: ClassifyExtra = {}): Promise<Classification> {
  const entries = await view.list();
  const hits = extra.hits ?? (await manifestsIn(view));
  const score = extra.score ?? scoreListing(listing, extra.now ?? new Date()).score;
  const readmeEntry = entries.filter((entry) => entry.type === "blob" && !entry.path.includes("/") && README.test(entry.path)).sort((a, b) => (a.path < b.path ? -1 : 1))[0];
  const readme = readmeEntry ? await readHead(view, readmeEntry.path, 40) : [];
  const repoTokens = new Set(nameTokens(listing.name));
  const because: ClassEvidence[] = [];
  const parts: Classification["parts"] = [];
  const named = hits.filter((hit) => hit.name && !hit.private);
  const rootHits = named.filter((hit) => !hit.path.includes("/"));
  const primarySystem = extra.primary?.system ?? [...named].sort((a, b) => a.path.split("/").length - b.path.split("/").length)[0]?.system;
  const language = languageFor(primarySystem, listing, entries);

  // A repository whose name says it shows, teaches or documents something ("android_sdk_demo_apps", "groq-api-cookbook",
  // "mcp-course", "checkout-mobile-docs") gets no listing rule: it is not the SDK, CLI or MCP server. A generator marker
  // still makes a repository an SDK.
  const nameWords = nameTokens(listing.name);
  const showsHow = nameWords.some((token) => EXAMPLE_TOKENS.has(token)) || /getting[-_]?started/i.test(listing.name);

  // mcp
  let kind: RepoKind | undefined;
  const mcpHit = hits.find((hit) => hit.dependencies.some((dependency) => isMcpDependency(dependency.name)));
  if (!showsHow && mcpHit && (!mcpHit.path.includes("/") || repoTokens.has("mcp"))) {
    const dependency = mcpHit.dependencies.find((entry) => isMcpDependency(entry.name))!;
    kind = "mcp";
    because.push({ rule: "kind:mcp-dependency", file: mcpHit.path, text: `${dependency.name} ${dependency.range}`.trim() });
  } else if (!showsHow && repoTokens.has("mcp")) {
    const entry = entries.find((candidate) => candidate.type === "blob" && SERVER_ENTRY.test(candidate.path));
    const bin = hits.find((hit) => hit.bin?.length);
    const config = await mcpConfigFile(view, entries);
    const mention = readme.findIndex((line) => /\bmcp server\b|model context protocol|^#+\s.*\bMCP\b/i.test(line));
    if (entry || bin) {
      kind = "mcp";
      because.push({ rule: "kind:mcp-name-and-server-entry", file: entry?.path ?? bin!.path, text: entry ? "server entry" : `bin ${bin!.bin!.join(", ")}` });
    } else if (config) {
      // A hosted MCP server: the repository holds the connection settings, not the server code.
      kind = "mcp";
      because.push({ rule: "kind:mcp-name-and-server-config", ...config });
    } else if (mention >= 0 && readmeEntry) {
      kind = "mcp";
      because.push({ rule: "kind:mcp-name-and-readme", file: readmeEntry.path, line: mention + 1, text: readme[mention]!.trim().slice(0, 200) });
    }
  }

  // sdk evidence, used by the cli rule (a library that also ships a bin) and the sdk rule
  const sdkEvidence: ClassEvidence[] = [];
  // A role signal keeps a build tool or a UI kit with a package manifest (a "js" topic is enough for score 3) out of sdk:
  // a role word in the name or a topic, a description that names a library, a name that is the company's plus a
  // language ("cronofy-ruby"; a name of one language word, "go", when the package name holds the company's), or a
  // homepage in a libraries or SDKs section of a docs site.
  const orgTokens = orgTokensOf(logins);
  const nameKind = languageLibraryName(listing.name, orgTokens);
  const primaryName = (extra.primary?.name ?? named[0]?.name ?? "").toLowerCase();
  const libraryName = nameKind === "named" || (nameKind === "bare" && nameTokens(primaryName).some((token) => orgTokens.includes(token)));
  const libraryHomepage = LIBRARY_HOMEPAGE.test(listing.homepage ?? "");
  const roleWord = [...repoTokens].some((token) => SDK_ROLE_TOKENS.has(token)) || listing.topics.some((topic) => SDK_ROLE_TOKENS.has(topic.toLowerCase())) || SDK_DESCRIPTION.test(listing.description);
  const roleSignal = roleWord || libraryName || libraryHomepage;
  const clientDescription = SDK_CLIENT_DESCRIPTION.test(listing.description);
  const sources = entries.filter((entry) => entry.type === "blob" && SOURCE_EXT.test(entry.path)).length;
  const signal = (): string => (roleWord ? `listing score ${score}` : libraryName ? `listing score ${score}; the name is the company's and a language` : `listing score ${score}; homepage ${listing.homepage}`);
  if (generator.confidence === "certain") sdkEvidence.push({ rule: "kind:sdk-generator-marker", file: generator.markers[0]?.path ?? "", text: generator.generator });
  else if (!showsHow && named.length && score >= 3 && roleSignal) sdkEvidence.push({ rule: "kind:sdk-library-manifest", file: named[0]!.path, text: `${named[0]!.system}:${named[0]!.name}, ${signal()}` });
  else if (!showsHow && !named.length && score >= 3 && (clientDescription || libraryName) && sources >= 1) {
    // No package manifest (an SDK copied in by hand, or built by Gradle or Xcode): the listing calls it a client and it holds source code.
    sdkEvidence.push({ rule: "kind:sdk-listing-and-source", file: githubPage(listing.owner, listing.name), text: `${(listing.description || listing.name).slice(0, 120)}; ${sources} source files` });
  }

  // cli
  if (!kind) {
    let cli: ClassEvidence[] | undefined;
    for (const hit of hits.filter((candidate) => candidate.bin?.length && !candidate.path.includes("/"))) {
      for (const name of hit.bin!) {
        const shown = commandLine(readme, name);
        if (shown && readmeEntry) {
          cli = [
            { rule: "kind:cli-bin", file: hit.path, text: `bin ${name}` },
            { rule: "kind:cli-readme-command", file: readmeEntry.path, line: shown.line, text: shown.text },
          ];
          break;
        }
      }
      if (cli) break;
    }
    const goMod = hits.find((hit) => hit.system === "go" && hit.path === "go.mod");
    if (!cli && goMod) {
      const main = entries.find((entry) => entry.path === "main.go") ?? entries.find((entry) => /^cmd\/[^/]+\/main\.go$/.test(entry.path));
      const name = main?.path === "main.go" ? goMod.name?.split("/").pop() : main?.path.split("/")[1];
      const shown = name ? commandLine(readme, name) : undefined;
      if (main && name && shown && readmeEntry) {
        cli = [
          { rule: "kind:cli-go-main", file: main.path, text: name },
          { rule: "kind:cli-readme-command", file: readmeEntry.path, line: shown.line, text: shown.text },
        ];
      }
    }
    // The listing itself calls the repository the company's CLI ("cli" in the name or a topic, "Command Line Interface"
    // in the description, and the company's name in the repository name or the description, or a repository named only
    // "cli") and it builds a program: a bin at the root or a Go main. The README need not show the command. A name with
    // an example word ("cli-example") is not the CLI.
    const saysCli = repoTokens.has("cli") || listing.topics.some((topic) => topic.toLowerCase() === "cli") || CLI_DESCRIPTION.test(listing.description);
    const ownCli = nameWords.join("-") === "cli" || nameWords.some((token) => orgTokens.includes(token)) || nameTokens(listing.description).some((token) => orgTokens.includes(token));
    const listingCli = saysCli && ownCli && !showsHow;
    if (!cli && listingCli) {
      // In a monorepo the CLI's package sits in a folder: a published package anywhere whose bin is the company's name
      // (vercel's packages/cli ships the bin "vercel").
      const bin = hits.find((candidate) => candidate.bin?.length && !candidate.path.includes("/")) ?? hits.find((candidate) => candidate.name && !candidate.private && candidate.bin?.some((name) => orgTokens.includes(name.toLowerCase())));
      const main = goMod ? (entries.find((entry) => entry.path === "main.go") ?? entries.find((entry) => /^cmd\/[^/]+\/main\.go$/.test(entry.path))) : undefined;
      const evidence = bin ? { rule: "kind:cli-bin", file: bin.path, text: `bin ${bin.bin!.join(", ")}` } : main ? { rule: "kind:cli-go-main", file: main.path, text: main.path === "main.go" ? (goMod?.name?.split("/").pop() ?? "main.go") : main.path.split("/")[1]! } : undefined;
      if (evidence) cli = [evidence, { rule: "kind:cli-listing", file: githubPage(listing.owner, listing.name), text: (listing.description || listing.name).slice(0, 160) }];
    }
    // A published plugin of an oclif CLI (an oclif block that names commands) adds commands to that CLI: it is a CLI
    // surface even with no bin of its own.
    const plugin = hits.find((candidate) => candidate.cliPlugin && candidate.name && !candidate.private && !candidate.path.includes("/"));
    if (!cli && plugin && !showsHow) cli = [{ rule: "kind:cli-plugin", file: plugin.path, text: `${plugin.name}, an ${plugin.cliPlugin} plugin` }];
    if (cli) {
      if (!repoTokens.has("cli") && sdkEvidence.length) {
        kind = "sdk";
        because.push(...sdkEvidence);
        parts.push({ kind: "cli", language, dir: "", because: cli });
      } else {
        kind = "cli";
        because.push(...cli);
      }
    }
  }

  // spec
  if (!kind) {
    const specs = await specFiles(view, entries, /openapi|swagger|spec|schema|generator|codegen/i.test(listing.name));
    const sources = entries.filter((entry) => entry.type === "blob" && SOURCE_EXT.test(entry.path)).length;
    if (specs.length && sources < specs.length * 20) {
      kind = "spec";
      because.push(...specs, { rule: "kind:spec-few-source-files", text: `${sources} source files, ${specs.length} spec files` });
    }
  }

  // docs
  if (!kind) {
    const docs = entries.find((entry) => DOCS_ROOT_FILES.test(entry.path) || (entry.type === "tree" && entry.path === ".vitepress"));
    if (docs) {
      kind = "docs";
      because.push({ rule: "kind:docs-site-config", file: docs.path });
    }
  }

  // sdk
  if (!kind && sdkEvidence.length) {
    kind = "sdk";
    because.push(...sdkEvidence);
  }
  if (!kind) {
    kind = "other";
    because.push({ rule: "kind:other", text: named.length ? `listing score ${score} with a package manifest` : "no generator marker, no package manifest that names a package" });
  }

  // Packages of a monorepo below the root are parts of their own. In a monorepo (no published package at the root,
  // named ones in two or more folders) the primary package is a part too, in its own folder: the root is not it. A
  // root manifest the registries do not list is the workspace's (livekit/python-sdks), not a package.
  const rootPublished = rootHits.some((root) => !extra.registry || extra.registry.some((fact) => fact.status === "published" && fact.ref.system === root.system && fact.ref.name.toLowerCase() === root.name!.toLowerCase()));
  // A root Gradle or Maven build file that names no artifact (an aggregator: dropbox-sdk-java's build.gradle) makes the
  // repository one SDK built from modules, not a monorepo of packages. A package.json with no name is a workspace root.
  const rootAggregator = hits.some((hit) => !hit.path.includes("/") && hit.system === "maven" && (!hit.name || hit.unresolved !== undefined || hit.private === true));
  const monorepo = !rootPublished && !rootAggregator && new Set(named.filter((candidate) => candidate.path.includes("/")).map((candidate) => parentDir(candidate.path))).size >= 2;
  const partsOf = (only: "all" | "named-as-surface"): void => {
    for (const hit of named.filter((candidate) => candidate.path.includes("/"))) {
      const dir = parentDir(hit.path);
      if (parts.some((part) => part.dir === dir) || rootHits.some((root) => root.name === hit.name) || (!monorepo && hit.name === extra.primary?.name)) continue;
      // A Go module's major version folder (v2/go.mod) is the same SDK, not a part.
      if (hit.system === "go" && /^v\d+$/.test(dir)) continue;
      const words = new Set([...nameTokens(hit.name!), ...nameTokens(dir.split("/").pop() ?? "")]);
      const partKind: SurfaceKind = hit.dependencies.some((dependency) => isMcpDependency(dependency.name)) ? "mcp" : hit.bin?.length && words.has("cli") ? "cli" : "sdk";
      // A package under an example, tutorial or test folder shows or tests the surface; it is not a part of it.
      if (dir.split("/").some((segment) => nameTokens(segment).some((token) => EXAMPLE_TOKENS.has(token) || TEST_TOKENS.has(token)))) continue;
      if (only === "named-as-surface" && partKind === "sdk" && !["sdk", "sdks", "client", "clients"].some((word) => words.has(word))) continue;
      if (only === "named-as-surface" && partKind === "cli" && hit.private) continue;
      parts.push({ kind: partKind, language: languageFor(hit.system, listing, entries), dir, because: [{ rule: `part:${partKind}`, file: hit.path, text: `${hit.system}:${hit.name}` }] });
    }
  };
  if (kind === "sdk" || kind === "cli" || kind === "mcp") partsOf("all");
  // A monorepo whose listing names no surface (netlify/build, Shopify/shopify-app-js) may still hold the company's
  // SDK, CLI or MCP server in a folder: a package whose own name or folder says sdk or client, a bin whose package or
  // folder says cli, or an MCP dependency. Only those parts are surfaces; the root stays left out.
  else if (kind === "other" && monorepo && !showsHow) partsOf("named-as-surface");

  because.push({ rule: "language", ...(primarySystem ? { text: `${primarySystem} package` } : { text: `GitHub language ${listing.language ?? "none"}` }) });

  // provenance, first match wins
  let provenance: Provenance;
  const login = logins.map((entry) => entry.toLowerCase());
  const deprecatedLine = readme.findIndex((line) => README_DEPRECATED.some((pattern) => pattern.test(line)));
  const deprecatedPackage = (extra.registry ?? []).find((fact) => fact.status === "published" && fact.deprecated);
  if (listing.archived) {
    provenance = "archived";
    because.push({ rule: "provenance:archived", file: githubPage(listing.owner, listing.name), text: "GitHub marks the repository archived" });
  } else if (DESCRIPTION_DEPRECATED.test(listing.description)) {
    provenance = "deprecated";
    because.push({ rule: "provenance:deprecated-description", file: githubPage(listing.owner, listing.name), text: listing.description.slice(0, 200) });
  } else if (deprecatedLine >= 0 && readmeEntry) {
    provenance = "deprecated";
    because.push({ rule: "provenance:deprecated-readme", file: readmeEntry.path, line: deprecatedLine + 1, text: readme[deprecatedLine]!.trim().slice(0, 200) });
  } else if (deprecatedPackage) {
    provenance = "deprecated";
    because.push({ rule: "provenance:deprecated-registry", file: deprecatedPackage.sources[0]?.url ?? "", text: `${deprecatedPackage.ref.system}:${deprecatedPackage.ref.name} ${deprecatedPackage.defaultVersion ?? ""} is marked deprecated`.trim() });
  } else if (!login.includes(listing.owner.toLowerCase())) {
    provenance = "community";
    because.push({ rule: "provenance:community", text: `${listing.owner} is not one of ${logins.join(", ")}` });
  } else if (COMMUNITY_LOGIN.test(listing.owner)) {
    // A login the company's site links to may be its community organization (supabase-community): its repositories
    // are found, and they are community libraries, not the company's own.
    provenance = "community";
    because.push({ rule: "provenance:community", text: `${listing.owner} is named as a community organization` });
  } else {
    const built = generatorProvenance(generator);
    provenance = built.provenance;
    because.push(built.because);
  }
  return { kind, language, provenance, because, parts };
}

/**
 * The last two provenance rules, which depend only on the generator: a vendor generator's marker makes a surface
 * under the company's login vendor-generated, anything else first-party. A part of a monorepo with its own
 * generator takes this again for that generator (inventory.ts), when its repository came out of these two rules.
 */
export function generatorProvenance(generator: GeneratorFingerprint): { provenance: "vendor-generated" | "first-party"; because: ClassEvidence } {
  if (VENDOR_GENERATORS.has(generator.generator) && generator.confidence !== "none") {
    return { provenance: "vendor-generated", because: { rule: "provenance:vendor-generated", file: generator.markers[0]?.path ?? "", text: generator.generator } };
  }
  return { provenance: "first-party", because: { rule: "provenance:first-party", text: generator.generator === "none" ? "under the company's login, no vendor generator marker" : `under the company's login, built with ${generator.generator}` } };
}
