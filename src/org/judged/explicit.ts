// The fleet door (design PR 10 section 3.11): an OrgInventory with one family built from `label=source` arguments,
// so `lockstep fleet` and `lockstep org --depth judged` end in the same pipeline and the same report.
//
// Surface ids (settled in the t0 seam report): a source that names a repository (github:o/r[#sha], or a local folder
// that is a git checkout whose origin remote is a GitHub repository) takes "<owner>/<repo>" (plus "#<dir>" for a
// folder inside it), as in the org door; any other local folder is "local/<label>". The view prints
// "<kind>:<label>". Evidence files are paths relative to the source root.
import { realpathSync, statSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { detectGenerator, type GeneratorFingerprint } from "../../read/dialects/fingerprint.js";
import { readManifests } from "../../read/manifests/index.js";
import type { RuntimeContext } from "../../runtime/index.js";
import { generatorProvenance } from "../classify.js";
import { manifestsIn, type ManifestHit } from "../packages.js";
import { createRegistryClient, githubRepoOf, type RegistryClient } from "../registry.js";
import { cloneUrl, localRepoView } from "../repo-view.js";
import type { FactStore } from "../store.js";
import type { ApiFamily, OrgInventory, OrgSurface, PackageRef, PackageSystem, RepoRef, Skipped } from "../types.js";
import type { ExplicitSource } from "./labels.js";
import type { LocalSource } from "./run.js";

// The source arguments live in labels.ts, a module with no imports, so the fleet door can start reads before this one loads.
export { parseSources, splitLabel, type ExplicitSource } from "./labels.js";

export interface ExplicitOptions {
  title?: string;
  /** false with --no-registry: no package is looked up. */
  registry: boolean;
  store: FactStore;
  /** --docs as typed (a URL or a folder): recorded as the family's docs. */
  docs?: string;
}

/** The inventory and, for every surface, the folder it is read from (local, or the checkout made here). */
export interface ExplicitInventory {
  inventory: OrgInventory;
  sources: Map<string, LocalSource>;
}


/**
 * Labels made distinct: every label two sources share gets its languages, and when that still collides, its source.
 * The semantics of src/routes/command.ts distinctLabels.
 */
export function distinctLabels(rows: ReadonlyArray<{ label: string; languages: readonly string[]; source: string }>): string[] {
  const count = (labels: readonly string[], label: string): number => labels.filter((entry) => entry === label).length;
  const base = rows.map((row) => row.label);
  const withLanguage = rows.map((row, index) => (count(base, row.label) > 1 && row.languages.length ? `${row.label} (${row.languages.join(", ")})` : base[index]!));
  return rows.map((row, index) => (count(withLanguage, withLanguage[index]!) > 1 ? `${row.label} (${row.source})` : withLanguage[index]!));
}


const SYSTEM_LANGUAGE: Readonly<Record<PackageSystem, string>> = { npm: "javascript", pypi: "python", go: "go", maven: "java", rubygems: "ruby", nuget: "csharp", packagist: "php" };

interface Resolved {
  root: string;
  repo?: RepoRef;
  dir: string;
  defaultLabel: string;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The GitHub repository a local git checkout's origin names, its commit, and the folder's place in it. A folder with
 * changes git has not committed (modified, staged or untracked files under it) gets none: its evidence links would
 * name the commit, and the commit does not hold what was read. It stays a local surface.
 */
async function gitOrigin(root: string, runtime: RuntimeContext): Promise<{ repo: RepoRef; dir: string } | undefined> {
  const git = async (args: string[]): Promise<string | undefined> => {
    try {
      const result = await runtime.spawn.run("git", ["-C", root, ...args], { cwd: root, timeoutMs: 10_000 });
      return result.exit === 0 ? result.stdout.trim() : undefined;
    } catch {
      return undefined;
    }
  };
  // Three git calls at once: the origin; the top level, commit and branch in one rev-parse; the folder's own changes.
  const [origin, revParse, changes] = await Promise.all([
    git(["remote", "get-url", "origin"]),
    git(["rev-parse", "--show-toplevel", "HEAD", "--abbrev-ref", "HEAD"]),
    git(["status", "--porcelain", "--untracked-files=normal", "--", "."]),
  ]);
  const slug = origin ? githubRepoOf(origin) : undefined;
  if (!slug) return undefined;
  if (changes === undefined || changes !== "") return undefined;
  const [top, sha, branch] = (revParse ?? "").split(/\r?\n/);
  if (!top || !sha) return undefined;
  // git prints the top level with links resolved (/private/var on macOS); the folder is compared the same way.
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const dir = relative(real(top), real(root)).split(sep).join("/");
  if (dir.startsWith("..")) return undefined;
  return { repo: { host: "github.com", owner: slug.owner, name: slug.name, sha, defaultBranch: branch && branch !== "HEAD" ? branch : "" }, dir };
}

/** github:o/r[#sha[/dir]]: a checkout through the workspace, at the sha when one is given. */
async function fromGithub(spec: string, runtime: RuntimeContext): Promise<Resolved> {
  const match = /^github:([^/\s#]+)\/([^/\s#]+)(?:#([^/\s]+)(?:\/(.+))?)?$/.exec(spec);
  if (!match) throw new Error(`${spec} is not github:<owner>/<repo>[#<sha>[/<dir>]]`);
  const [, owner, rawName, ref, dir = ""] = match;
  const name = rawName!.replace(/\.git$/, "");
  const checkout = await runtime.workspace.clone(cloneUrl(runtime, { owner: owner!, name }), ref);
  return { root: dir ? resolve(checkout.dir, dir) : checkout.dir, repo: { host: "github.com", owner: owner!, name, sha: checkout.sha, defaultBranch: "" }, dir, defaultLabel: name };
}

/** npm:pkg or pypi:pkg: the repository the registry names for its default version, checked out at its default branch. */
async function fromRegistry(spec: string, runtime: RuntimeContext, registry: RegistryClient | undefined): Promise<Resolved> {
  const system = spec.startsWith("npm:") ? "npm" : "pypi";
  const name = spec.slice(spec.indexOf(":") + 1);
  if (!registry) throw new Error(`${spec} needs the registry to find its repository (--no-registry was given)`);
  const fact = await registry.lookupPackage({ system, name });
  const slug = githubRepoOf(fact.sourceRepo?.url);
  if (!slug) throw new Error(`${system} does not name a GitHub repository for ${name}`);
  const checkout = await runtime.workspace.clone(cloneUrl(runtime, slug));
  return { root: checkout.dir, repo: { host: "github.com", owner: slug.owner, name: slug.name, sha: checkout.sha, defaultBranch: "" }, dir: "", defaultLabel: name };
}

async function resolveSource(source: ExplicitSource, runtime: RuntimeContext, registry: RegistryClient | undefined): Promise<Resolved> {
  if (source.source.startsWith("github:")) return fromGithub(source.source, runtime);
  if (/^(npm|pypi):/.test(source.source)) return fromRegistry(source.source, runtime, registry);
  const root = resolve(runtime.cwd, source.source);
  if (!isDirectory(root)) throw new Error(`${source.source} is not a folder`);
  const origin = await gitOrigin(root, runtime);
  return { root, ...(origin ? { repo: origin.repo } : {}), dir: origin?.dir ?? "", defaultLabel: basename(root) };
}

/** The language of a folder: from its primary manifest, TypeScript when the npm package holds .ts sources. */
function languageOf(hit: ManifestHit | undefined, files: readonly string[]): string {
  if (!hit) {
    if (files.some((file) => file.endsWith(".py"))) return "python";
    if (files.some((file) => file.endsWith(".go"))) return "go";
    if (files.some((file) => /\.ts$/.test(file) && !file.endsWith(".d.ts"))) return "typescript";
    if (files.some((file) => /\.[cm]?js$/.test(file))) return "javascript";
    return "other";
  }
  if (hit.system === "npm") return files.some((file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts")) ? "typescript" : "javascript";
  if (hit.system === "maven" && files.some((file) => file.endsWith(".kt"))) return "kotlin";
  return SYSTEM_LANGUAGE[hit.system];
}

interface Built {
  source: ExplicitSource;
  resolved: Resolved;
  hit?: ManifestHit;
  language: string;
  generator: GeneratorFingerprint;
  manifests: OrgSurface["manifests"];
}

/**
 * The inventory of typed sources and the folder of each surface. A source that cannot be resolved (a folder that is
 * not there, a repository that cannot be cloned, a package with no repository) is listed in `skipped`, never thrown.
 */
export async function explicitInventory(sources: readonly ExplicitSource[], runtime: RuntimeContext, options: ExplicitOptions): Promise<ExplicitInventory> {
  const started = Date.now();
  const registry = options.registry ? createRegistryClient(runtime, options.store) : undefined;
  const skipped: Skipped[] = [];
  const built: Built[] = [];
  let clones = 0;
  // Every source at once (git calls, clones and file walks wait on I/O); the rows keep the order they were typed in.
  const settled = await Promise.all(
    sources.map(async (source): Promise<{ built: Built } | { skipped: Skipped }> => {
      let resolved: Resolved;
      try {
        resolved = await resolveSource(source, runtime, registry);
      } catch (error) {
        return { skipped: { repo: source.label ? `${source.label}=${source.source}` : source.source, reason: "unreadable", detail: error instanceof Error ? error.message : String(error) } };
      }
      const view = localRepoView(resolved.root, resolved.repo);
      const files = (await view.list()).filter((entry) => entry.type === "blob").map((entry) => entry.path);
      const hits = await manifestsIn(view);
      const hit = hits.find((row) => !row.private && !row.tooling && row.name) ?? hits[0];
      const generator = await detectGenerator(view);
      const { manifests } = await readManifests(view, generator);
      return { built: { source, resolved, ...(hit ? { hit } : {}), language: languageOf(hit, files), generator, manifests } };
    }),
  );
  for (const row of settled) {
    if ("skipped" in row) {
      skipped.push(row.skipped);
      continue;
    }
    if (/^(github|npm|pypi):/.test(row.built.source.source)) clones += 1;
    built.push(row.built);
  }
  const labels = distinctLabels(built.map((row) => ({ label: row.source.label ?? row.hit?.name ?? row.resolved.defaultLabel, languages: row.language === "other" ? [] : [row.language], source: row.source.source })));
  const surfaces: OrgSurface[] = [];
  const local = new Map<string, LocalSource>();
  const facts = await Promise.all(built.map((row) => (row.hit?.name && registry ? registry.lookupPackage({ system: row.hit.system, name: row.hit.name }) : Promise.resolve(undefined))));
  for (const [index, row] of built.entries()) {
    const label = labels[index]!;
    const repo = row.resolved.repo;
    let id = repo ? `${repo.owner}/${repo.name}${row.resolved.dir ? `#${row.resolved.dir}` : ""}` : `local/${label}`;
    if (local.has(id)) id = `local/${label}`;
    for (let suffix = 2; local.has(id); suffix += 1) id = `local/${label}-${suffix}`;
    const { provenance, because } = generatorProvenance(row.generator);
    const ref: PackageRef | undefined = row.hit?.name ? { system: row.hit.system, name: row.hit.name } : undefined;
    const fact = facts[index];
    surfaces.push({
      id,
      kind: row.source.kind ?? "sdk",
      language: row.language,
      repo: repo ?? { host: "github.com", owner: "", name: label, sha: "", defaultBranch: "" },
      dir: row.resolved.dir,
      ...(ref && row.hit ? { package: { ...ref, ...(row.hit.version ? { version: row.hit.version, declaredVersion: row.hit.version } : {}), manifest: row.hit.path } } : {}),
      otherPackages: [],
      generator: row.generator,
      provenance,
      because: [because, { rule: "typed-source", text: row.source.label ? `${row.source.label}=${row.source.source}` : row.source.source }],
      archived: false,
      pushedAt: "",
      description: "",
      manifests: row.manifests,
      ...(fact ? { registry: fact } : {}),
    });
    local.set(id, { root: row.resolved.root, label, shown: row.source.source });
  }
  const title = options.title ?? "fleet";
  // --docs is the family's docs, as PR 2's inventory records a docs URL it resolved: the docs check then applies.
  const family: ApiFamily = { id: "", name: title, specs: [], surfaces, ...(options.docs ? { docsUrl: options.docs } : {}) };
  const inventory: OrgInventory = {
    schema: "lockstep.inventory/v1",
    org: title,
    logins: [],
    // The fleet door has no org input of its own; the title stands in as the login it is shown under.
    input: { kind: "org", login: title },
    scannedAt: runtime.now().toISOString(),
    apis: [family],
    skipped,
    limits: { restCalls: 0, rawFetches: 0, registryCalls: 0, gitFetches: 0, clones, wallMs: Date.now() - started, offline: false, complete: skipped.length === 0 },
  };
  return { inventory, sources: local };
}

/** Builds an OrgInventory with one family from typed sources, with PR 2's classify and packages readers where a repository is
 *  known and plain defaults for a local folder. `registry: false` (--no-registry) leaves `registry` unset. */
export async function inventoryFromSources(sources: readonly ExplicitSource[], runtime: RuntimeContext, options: ExplicitOptions): Promise<OrgInventory> {
  return (await explicitInventory(sources, runtime, options)).inventory;
}
