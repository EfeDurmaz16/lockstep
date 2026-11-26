/**
 * The kit's identity (design-pr3 3.10 and 4.12): every brand string, decided
 * once from the spec title and the project's publish settings. Every surface
 * reads the one credential env name from here and no other.
 *
 * The rules below were decided in six places before the client model: the
 * product and env prefix of the kit docs, the package names, the client
 * classes and version of the legacy plan, the Go package and module. The env
 * prefix replaces the five per-surface prefixes (TypeScript, Python, Go, the
 * CLI and the docs) with one, and every surface reads the names from here.
 *
 * Pure: no file read, no environment read, no clock.
 */
import type { ApiGraph, SchemeId } from "../graph/types.js";
import type { PublishConfig } from "../project.js";
import { isPortablePackageVersion } from "../release-artifacts.js";
import type { KitIdentity } from "./model.js";
import { PROFILES, PY_HARD_KEYWORDS } from "./targets/registry.js";
import { screaming, words } from "./names/words.js";

export interface IdentityConfig {
  /** A product name that replaces the one read from the spec title. */
  name?: string;
  /** `api.tokenEnv`. A `LOCKSTEP_` name is the project default and counts as unset. */
  tokenEnv?: string;
  publish?: PublishConfig;
  /** A package version that outranks `publish.version`. */
  version?: string;
}

/** Words that name no product in a title: "Vercel API" is Vercel. */
const TITLE_NOISE = new Set(["api", "apis", "rest", "http", "documentation", "docs", "reference", "specification", "spec", "openapi", "platform", "service", "web", "the", "v1", "v2", "v3"]);
/** Trailing words productNameFor drops. */
const TRAILING_NOISE = new Set(["api", "apis", "rest", "http", "documentation", "docs", "reference", "specification", "spec", "openapi"]);
/** Trailing words the client class drops (src/legacy-emit/plan.ts apiNameParts). */
const CLASS_NOISE = new Set(["api", "apis", "rest", "http", "documentation", "docs", "reference", "specification", "spec", "openapi", "platform", "service", "web"]);
/** Words the Go package drops (src/go/names.ts goPackageName). */
const GO_PACKAGE_NOISE = new Set(["api", "rest", "openapi", "sdk", "service", "the"]);
/** Bare names Node resolves to a builtin before node_modules (src/package-artifacts.ts). Frozen: identity must not depend on the running Node. */
const NODE_BARE_BUILTINS = new Set([
  "assert", "buffer", "cluster", "console", "constants", "crypto", "dgram", "dns", "domain",
  "events", "fs", "http", "http2", "https", "inspector", "module", "net", "os", "path",
  "process", "punycode", "querystring", "readline", "repl", "stream", "sys", "timers", "tls",
  "tty", "url", "util", "v8", "vm", "wasi", "zlib",
]);
const PY_KEYWORDS_LOWER = new Set([...PY_HARD_KEYWORDS].map((word) => word.toLowerCase()));
/** Auth scheme kinds a generated client can send. */
const SENDABLE = new Set(["bearer", "basic", "apiKey", "inferredHeaderKey"]);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** "Vercel" for "Vercel API", "ElevenLabs" for "ElevenLabs API Documentation". */
function titleProduct(title: string): string {
  const parts = title.trim().split(/\s+/).filter(Boolean);
  while (parts.length > 1 && TRAILING_NOISE.has(parts.at(-1)!.toLowerCase())) parts.pop();
  return parts.join(" ") || "API";
}

/**
 * Upper snake case of up to three title words that are not noise. A word keeps its
 * inner capitals together (ELEVENLABS, OPENAI). A leading digit gets `API_`.
 */
function envPrefixOf(product: string): string {
  const parts = product.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").split(/[^A-Za-z0-9]+/).filter(Boolean);
  const kept = parts.filter((part) => !TITLE_NOISE.has(part.toLowerCase()));
  const chosen = (kept.length ? kept : parts).slice(0, 3).join("_").toUpperCase();
  if (!chosen) return "API";
  return /^[0-9]/.test(chosen) ? `API_${chosen}` : chosen;
}

/** Lower case, runs of anything else as one `-`. "Hetzner Cloud" is hetzner-cloud, "ElevenLabs" elevenlabs. */
function dashed(value: string, fallback: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || fallback;
}

/** The import name a distribution gets: lower case, `_` for separators, a leading `_` before a digit or a keyword. */
function pythonImportOf(distribution: string): string {
  let out = distribution.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "lockstep_client";
  if (/^[0-9]/.test(out) || PY_KEYWORDS_LOWER.has(out)) out = `_${out}`;
  return out;
}

/** The words of the title that name the API, for the client class: OpenAPI, version tokens and trailing noise dropped. */
function classWords(title: string): string[] {
  const ascii = title.replace(/\bOpen\s*API\b/gi, " ").normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, " ").trim();
  const parts = ascii.split(" ").filter(Boolean).filter((part) => !/^v?\d[\d.]*$/.test(part));
  while (parts.length > 1 && CLASS_NOISE.has(parts.at(-1)?.toLowerCase() ?? "")) parts.pop();
  return parts;
}

/**
 * The client bases the vendored runtimes declare: TypeScript's BaseClient (runtime/ts/src/client.ts) and Python's
 * SyncAPIClient and AsyncAPIClient (runtime/python/lockstep_runtime). The kit's client module imports its base and
 * declares the client class, so neither the class nor its Python async twin may be spelled like one.
 */
const RUNTIME_CLIENT_BASES: ReadonlySet<string> = new Set(["BaseClient", "SyncAPIClient", "AsyncAPIClient"]);

function clientClassOf(title: string): string {
  const pascal = classWords(title).map((part) => part[0]!.toUpperCase() + part.slice(1)).join("") || "Api";
  const withClient = pascal.endsWith("Client") ? pascal : `${pascal}Client`;
  const named = /^[A-Za-z_]/.test(withClient) ? withClient : `Api${withClient}`;
  if (!RUNTIME_CLIENT_BASES.has(named) && !RUNTIME_CLIENT_BASES.has(`Async${named}`)) return named;
  // "APIClient" and "SyncAPIClient" spell the acronym as a word ("ApiClient"); "BaseClient" says what it is ("BaseApiClient").
  const stem = named.slice(0, -"Client".length);
  return stem.endsWith("API") ? `${stem.slice(0, -3)}ApiClient` : `${stem}ApiClient`;
}

/** The Go package: one lower-case word from the client class's name, through the Go profile's package spelling. */
function goPackageOf(classBase: string): string {
  const all = words(classBase);
  const kept = all.filter((word) => !GO_PACKAGE_NOISE.has(word) && !/^v\d+$/.test(word));
  return PROFILES.go.spell(kept.length ? kept : all, "package");
}

/** `https://github.com/acme/harbor-sdk.git` is `github.com/acme/harbor-sdk/go`; else a placeholder. v2 and up carry `/vN`. */
function goModuleOf(pkg: string, repository: string | undefined, version: string): string {
  const major = Number(/^v?(\d+)\./.exec(version.trim())?.[1] ?? "0");
  const suffix = major >= 2 ? `/v${major}` : "";
  if (repository) {
    const cleaned = repository.trim().replace(/^git\+/, "").replace(/^[a-z]+:\/\//i, "").replace(/^git@([^:]+):/, "$1/").replace(/\.git$/, "").replace(/\/+$/, "");
    if (/^[a-z0-9.-]+\.[a-z]{2,}\/[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+$/.test(cleaned)) return `${cleaned.toLowerCase()}/go${suffix}`;
  }
  return `example.com/${pkg}${suffix}`;
}

/**
 * The published version: an override when it is portable across npm and Python (one that is not throws), else the
 * spec's own version when it is, else 0.1.0. The kit identity and src/kit/release.ts readRelease both use it.
 */
export function versionOf(specVersion: string, override: string | undefined): string {
  if (override) {
    if (!isPortablePackageVersion(override)) throw new Error(`publish version ${override} is not portable across npm and Python`);
    return override;
  }
  return isPortablePackageVersion(specVersion) ? specVersion : "0.1.0";
}

/** A `tokenEnv` the kit may read: an env name, and not Lockstep's own harness variable. */
function ownTokenEnv(tokenEnv: string | undefined): string | undefined {
  const value = tokenEnv?.trim();
  return value && ENV_NAME.test(value) && !value.startsWith("LOCKSTEP_") ? value : undefined;
}

/**
 * Env names for the schemes that must be sent beside the primary one. The
 * primary scheme is the first scheme of the first alternative a client can
 * send, the API default before any operation's own. Every other scheme of an
 * alternative that sends two or more gets `<PREFIX>_<SCHEME>`.
 */
function extraCredentialEnvs(graph: ApiGraph, envPrefix: string, taken: Set<string>): Record<SchemeId, string> {
  const sendable = (scheme: SchemeId): boolean => SENDABLE.has(graph.auth.schemes.get(scheme)?.kind ?? "");
  const alternatives = [graph.auth.default, ...[...graph.operations.values()].map((node) => node.auth.requirements)]
    .flat()
    .filter((alternative) => alternative.schemes.length > 0 && alternative.schemes.every((entry) => sendable(entry.scheme)));
  const primary = alternatives[0]?.schemes[0]?.scheme;
  const out: Record<SchemeId, string> = {};
  for (const alternative of alternatives) {
    if (alternative.schemes.length < 2) continue;
    for (const { scheme } of alternative.schemes) {
      if (scheme === primary || out[scheme] !== undefined) continue;
      const base = `${envPrefix}_${screaming(words(scheme)) || "CREDENTIAL"}`;
      let name = base;
      for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
      taken.add(name);
      out[scheme] = name;
    }
  }
  return out;
}

/**
 * The env names a kit with this title reads: its prefix, its one credential name and its base URL name. Needs no
 * graph, so a command that only holds the title (the serve banner) prints the names the kit's surfaces read.
 */
export function kitEnvNames(title: string, config: IdentityConfig = {}): { product: string; envPrefix: string; credentialEnv: string; baseUrlEnv: string } {
  const product = config.name?.trim() || titleProduct(title);
  const envPrefix = config.publish?.envPrefix ?? envPrefixOf(product);
  return { product, envPrefix, credentialEnv: ownTokenEnv(config.tokenEnv) ?? `${envPrefix}_API_KEY`, baseUrlEnv: `${envPrefix}_BASE_URL` };
}

/** Every brand string of a kit: the product, the one env prefix and credential name, packages, bins, classes, version. */
export function kitIdentity(graph: ApiGraph, config: IdentityConfig = {}): KitIdentity {
  const title = graph.api.title;
  const publish = config.publish;
  const { product, envPrefix, credentialEnv, baseUrlEnv } = kitEnvNames(title, config);
  const slug = dashed(product, "api");
  const cliEnv = { profile: `${envPrefix}_PROFILE`, configDir: `${envPrefix}_CONFIG_DIR`, debug: `${envPrefix}_DEBUG` };
  const version = versionOf(graph.api.version, config.version ?? publish?.version);

  const derived = dashed(title, "lockstep-client");
  const npm = publish?.npm?.name ?? (NODE_BARE_BUILTINS.has(derived) ? `${derived}-client` : derived);
  const pypi = publish?.pypi?.distribution ?? derived;
  const pyImport = publish?.pypi?.import ?? pythonImportOf(pypi);
  const ts = clientClassOf(title);
  const goPackage = goPackageOf(ts.replace(/Client$/, "") || title);
  const cli = publish?.npm?.bin ?? npm.split("/").at(-1) ?? derived;

  const taken = new Set([credentialEnv, baseUrlEnv, cliEnv.profile, cliEnv.configDir, cliEnv.debug]);
  const userAgent = (target: string): string => `${slug}-${target}/${version}`;
  return Object.freeze({
    product,
    slug,
    envPrefix,
    credentialEnv,
    extraCredentialEnv: Object.freeze(extraCredentialEnvs(graph, envPrefix, taken)),
    baseUrlEnv,
    cliEnv: Object.freeze(cliEnv),
    packages: Object.freeze({ npm, pypi, pyImport, goModule: goModuleOf(goPackage, publish?.repository, version), goPackage }),
    bins: Object.freeze({ cli, mcp: `${cli}-mcp` }),
    clientClass: Object.freeze({ ts, python: ts, pythonAsync: `Async${ts}`, go: "Client" }),
    userAgent: Object.freeze({ ts: userAgent("ts"), python: userAgent("python"), go: userAgent("go"), cli: userAgent("cli"), mcp: userAgent("mcp") }),
    version,
  });
}
