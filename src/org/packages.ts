/**
 * Which packages a repository publishes, read statically from its manifests, and which of them is the
 * repository's primary package: the published one whose registry entry points back at this repository.
 *
 * Nothing is built or run. A Gradle or .NET form whose coordinates are not literals in the file is
 * "unresolved", and an unresolved name is never reported as not published (regrade/fleet-report.md:
 * wrong package picks on 4 orgs, a false "not on maven" on Brevo).
 */
import type { RepoView } from "./repo-view.js";
import type { RegistryClient, RegistryFact } from "./registry.js";
import { githubRepoOf } from "./registry.js";
import { stopsTheRun } from "./stops.js";
import { parentDir, recordOf, stringOf, type PackageRef, type PackageSystem, type RepoRef, type TreeEntry } from "./types.js";

export interface ManifestHit {
  path: string;
  system: PackageSystem;
  name?: string;
  version?: string;
  /** The file the version was read from, when it is not `path` (a Gradle build reads it from gradle.properties). */
  versionFile?: string;
  private?: boolean;
  /**
   * A package.json with no entry point (main, module, exports, types, bin, files) and no runtime dependencies: a
   * manifest for dev tooling (ably-chat-swift-dev-tooling holds only prettier), not the package a repository ships.
   */
  tooling?: true;
  bin?: string[];
  /**
   * The package is a plugin that adds commands to a CLI: an oclif block that names commands (the Salesforce CLI's
   * plugin-api). The plugin ships no bin of its own; the CLI it plugs into runs it.
   */
  cliPlugin?: "oclif";
  dependencies: Array<{ system: PackageSystem; name: string; range: string }>;
  /** Why the name or the coordinates could not be read statically. A hit with this set is never "not published". */
  unresolved?: string;
}

export interface PackagePick {
  primary: Array<ManifestHit & { ref: PackageRef; backPointer: "match" | "other-repo" | "none" | "unknown" }>;
  others: PackageRef[];
  unresolved: ManifestHit[];
  /** Every registry answer used for the pick, in hit order. */
  facts: RegistryFact[];
  /** Fully read names that every registry source answered not-found for. */
  notFound: Array<ManifestHit & { ref: PackageRef }>;
}

const SKIP_DIRS = new Set(["examples", "example", "samples", "test", "tests", "fixtures", "e2e", "docs", "website", "node_modules", "vendor", "third_party"]);
const MAX_DEPTH = 4;
const MAX_MANIFESTS = 40;
const MANIFEST_BYTES = 1024 * 1024;

type ManifestFile = "package.json" | "pyproject.toml" | "setup.cfg" | "setup.py" | "go.mod" | "pom.xml" | "build.gradle" | "composer.json" | "gemspec" | "csproj";

function manifestFileKind(path: string): ManifestFile | undefined {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (base === "package.json" || base === "pyproject.toml" || base === "setup.cfg" || base === "setup.py" || base === "go.mod" || base === "pom.xml" || base === "composer.json") return base;
  if (base === "build.gradle" || base === "build.gradle.kts") return "build.gradle";
  if (base.endsWith(".gemspec")) return "gemspec";
  if (base.endsWith(".csproj")) return "csproj";
  return undefined;
}

/** A folder named as an example or a demo: "examples-composer", "ExampleApp", "sample_app", "demo". */
const EXAMPLE_DIR = /(^|[-_.])(examples?|samples?|demos?)([-_.]|$)|^(example|sample|demo)apps?$/i;

function manifestInScope(path: string): boolean {
  const dirs = path.split("/").slice(0, -1);
  return dirs.length <= MAX_DEPTH && !dirs.some((segment) => SKIP_DIRS.has(segment.toLowerCase()) || EXAMPLE_DIR.test(segment));
}

/** The name of a Python requirement: "httpx>=0.23,<1" -> "httpx". */
function requirementName(requirement: string): { name: string; range: string } | undefined {
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(.*)$/.exec(requirement);
  return match ? { name: match[1]!, range: match[3]!.split(";")[0]!.trim() } : undefined;
}

// --- TOML, just enough for pyproject.toml: tables, string and array values, inline tables kept as text.

interface TomlTable {
  [key: string]: string | string[] | undefined;
}

function tomlValue(raw: string): string | string[] | undefined {
  const text = raw.trim();
  const quoted = /^(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/.exec(text);
  if (quoted) return quoted[1] ?? quoted[2] ?? "";
  if (text.startsWith("[")) return [...text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((match) => match[1] ?? match[2] ?? "");
  return text || undefined;
}

/** Tables of a TOML file: "project" -> { name: "x", dependencies: [...] }. Multi-line arrays are joined first. */
export function readTomlTables(text: string): Map<string, TomlTable> {
  const tables = new Map<string, TomlTable>();
  let current: TomlTable = {};
  tables.set("", current);
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.replace(/^\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (header) {
      current = tables.get(header[1]!) ?? {};
      tables.set(header[1]!, current);
      continue;
    }
    const pair = /^("?[A-Za-z0-9_.-]+"?)\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    let value = pair[2]!;
    if (value.trim().startsWith("[")) {
      let depth = 0;
      const tallyBrackets = (part: string): void => {
        // Strings first, then a comment: a "]" in either does not close the array.
        for (const char of part.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "").replace(/#.*$/, "")) depth += char === "[" ? 1 : char === "]" ? -1 : 0;
      };
      tallyBrackets(value);
      while (depth > 0 && i + 1 < lines.length) {
        i += 1;
        value += `\n${lines[i]!}`;
        tallyBrackets(lines[i]!);
      }
    }
    current[pair[1]!.replace(/"/g, "")] = tomlValue(value);
  }
  return tables;
}

// --- per manifest kind

function fromPackageJson(path: string, text: string): ManifestHit | undefined {
  let body: Record<string, unknown>;
  try {
    body = recordOf(JSON.parse(text));
  } catch {
    return { path, system: "npm", dependencies: [], unresolved: "package.json is not valid JSON" };
  }
  const name = stringOf(body.name);
  const version = stringOf(body.version);
  const bin = typeof body.bin === "string" ? (name ? [name.replace(/^@[^/]+\//, "")] : []) : Object.keys(recordOf(body.bin));
  const dependencies: ManifestHit["dependencies"] = [];
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [dependency, range] of Object.entries(recordOf(body[field]))) if (typeof range === "string") dependencies.push({ system: "npm", name: dependency, range });
  }
  const entry = ["main", "module", "exports", "types", "typings", "bin", "files", "browser"].some((field) => body[field] !== undefined);
  const tooling = !entry && !dependencies.length;
  const oclif = recordOf(body.oclif);
  const cliPlugin = !bin.length && oclif.commands !== undefined;
  return { path, system: "npm", ...(name ? { name } : {}), ...(version ? { version } : {}), ...(body.private === true ? { private: true } : {}), ...(tooling ? { tooling: true as const } : {}), ...(bin.length ? { bin } : {}), ...(cliPlugin ? { cliPlugin: "oclif" as const } : {}), dependencies };
}

function fromPyproject(path: string, text: string): ManifestHit | undefined {
  const tables = readTomlTables(text);
  const project = tables.get("project");
  const poetry = tables.get("tool.poetry");
  if (!project && !poetry) return undefined;
  const name = stringOf(project?.name) ?? stringOf(poetry?.name);
  const version = stringOf(project?.version) ?? stringOf(poetry?.version);
  const scripts = Object.keys(tables.get("project.scripts") ?? tables.get("tool.poetry.scripts") ?? {});
  const dependencies: ManifestHit["dependencies"] = [];
  const listed = project?.dependencies;
  for (const requirement of Array.isArray(listed) ? listed : []) {
    const parsed = requirementName(requirement);
    if (parsed) dependencies.push({ system: "pypi", ...parsed });
  }
  for (const [dependency, range] of Object.entries(tables.get("tool.poetry.dependencies") ?? {})) {
    if (dependency.toLowerCase() !== "python") dependencies.push({ system: "pypi", name: dependency, range: typeof range === "string" ? range : "" });
  }
  return { path, system: "pypi", ...(name ? { name } : { unresolved: "pyproject.toml names no project" }), ...(version ? { version } : {}), ...(scripts.length ? { bin: scripts } : {}), dependencies };
}

function iniSections(text: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current = new Map<string, string>();
  let lastKey: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*[#;]/.test(raw) || !raw.trim()) continue;
    const header = /^\[([^\]]+)\]/.exec(raw);
    if (header) {
      current = sections.get(header[1]!.trim()) ?? new Map();
      sections.set(header[1]!.trim(), current);
      lastKey = undefined;
      continue;
    }
    if (/^\s/.test(raw) && lastKey) {
      current.set(lastKey, `${current.get(lastKey) ?? ""}\n${raw.trim()}`);
      continue;
    }
    const pair = /^([^=:]+?)\s*[=:]\s*(.*)$/.exec(raw);
    if (pair) {
      lastKey = pair[1]!.trim();
      current.set(lastKey, pair[2]!.trim());
    }
  }
  return sections;
}

function consoleScripts(block: string | undefined): string[] {
  return (block ?? "")
    .split(/\n|,/)
    .map((line) => /^\s*['"]?([A-Za-z0-9._-]+)\s*=/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
}

function fromSetupCfg(path: string, text: string): ManifestHit | undefined {
  const sections = iniSections(text);
  const metadata = sections.get("metadata");
  if (!metadata) return undefined;
  const name = metadata.get("name");
  const version = metadata.get("version");
  const scripts = consoleScripts(sections.get("options.entry_points")?.get("console_scripts"));
  const dependencies = (sections.get("options")?.get("install_requires") ?? "")
    .split("\n")
    .map((line) => requirementName(line))
    .filter((parsed): parsed is { name: string; range: string } => parsed !== undefined)
    .map((parsed) => ({ system: "pypi" as const, ...parsed }));
  const literalVersion = version && !version.startsWith("attr:") && !version.startsWith("file:") ? version : undefined;
  return { path, system: "pypi", ...(name ? { name } : { unresolved: "setup.cfg has no metadata name" }), ...(literalVersion ? { version: literalVersion } : {}), ...(scripts.length ? { bin: scripts } : {}), dependencies };
}

function fromSetupPy(path: string, text: string): ManifestHit | undefined {
  if (!/\bsetup\s*\(/.test(text)) return undefined;
  // name="ShopifyAPI", or name=NAME with a module-level NAME = "ShopifyAPI" (Shopify/shopify_python_api).
  const constant = (pattern: RegExp): string | undefined => {
    const identifier = pattern.exec(text)?.[1];
    return identifier ? new RegExp(`^${identifier}\\s*=\\s*['"]([^'"]+)['"]`, "m").exec(text)?.[1] : undefined;
  };
  const name = /\bname\s*=\s*['"]([^'"]+)['"]/.exec(text)?.[1] ?? constant(/\bname\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*[,)\n]/);
  const version = /\bversion\s*=\s*['"]([^'"]+)['"]/.exec(text)?.[1];
  const scripts = consoleScripts(/console_scripts['"]?\s*[:=]\s*\[([^\]]*)\]/.exec(text)?.[1]);
  const requires = /install_requires\s*=\s*\[([^\]]*)\]/.exec(text)?.[1] ?? "";
  const dependencies = [...requires.matchAll(/['"]([^'"]+)['"]/g)]
    .map((match) => requirementName(match[1]!))
    .filter((parsed): parsed is { name: string; range: string } => parsed !== undefined)
    .map((parsed) => ({ system: "pypi" as const, ...parsed }));
  return { path, system: "pypi", ...(name ? { name } : { unresolved: "setup.py does not name the package with a string literal" }), ...(version ? { version } : {}), ...(scripts.length ? { bin: scripts } : {}), dependencies };
}

function fromGoMod(path: string, text: string): ManifestHit | undefined {
  const module = /^\s*module\s+("?)([^\s"]+)\1/m.exec(text)?.[2];
  const dependencies: ManifestHit["dependencies"] = [];
  const block = /require\s*\(([\s\S]*?)\)/.exec(text)?.[1] ?? "";
  const lines = [...block.split("\n"), ...[...text.matchAll(/^\s*require\s+([^\s(]+\s+\S+)/gm)].map((match) => match[1]!)];
  for (const line of lines) {
    const match = /^\s*([^\s/]+\/[^\s]+)\s+(v[^\s]+)/.exec(line);
    if (match) dependencies.push({ system: "go", name: match[1]!, range: match[2]! });
  }
  return { path, system: "go", ...(module ? { name: module } : { unresolved: "go.mod has no module line" }), dependencies };
}

function xmlFirst(xml: string, tag: string): string | undefined {
  return new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(xml)?.[1];
}

function fromPom(path: string, text: string): ManifestHit | undefined {
  const parent = /<parent>([\s\S]*?)<\/parent>/.exec(text)?.[1] ?? "";
  const own = text.replace(/<parent>[\s\S]*?<\/parent>/, "").replace(/<(dependencies|dependencyManagement|build|profiles|reporting|pluginRepositories|repositories|distributionManagement)>[\s\S]*?<\/\1>/g, "");
  const group = xmlFirst(own, "groupId") ?? xmlFirst(parent, "groupId");
  const artifact = xmlFirst(own, "artifactId");
  const version = xmlFirst(own, "version") ?? xmlFirst(parent, "version");
  const dependencies: ManifestHit["dependencies"] = [];
  const dependencyBlock = /<dependencies>([\s\S]*?)<\/dependencies>/.exec(text.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, ""))?.[1] ?? "";
  for (const match of dependencyBlock.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const dependencyGroup = xmlFirst(match[1]!, "groupId");
    const dependencyArtifact = xmlFirst(match[1]!, "artifactId");
    if (dependencyGroup && dependencyArtifact) dependencies.push({ system: "maven", name: `${dependencyGroup}:${dependencyArtifact}`, range: xmlFirst(match[1]!, "version") ?? "" });
  }
  const unreadable = [group, artifact].some((part) => !part || part.includes("${"));
  const name = group && artifact ? `${group}:${artifact}` : undefined;
  return {
    path,
    system: "maven",
    ...(name ? { name } : {}),
    ...(version && !version.includes("${") ? { version } : {}),
    ...(/<packaging>\s*pom\s*<\/packaging>/.test(own) ? { private: true } : {}),
    dependencies,
    ...(unreadable ? { unresolved: "the Maven groupId or artifactId in pom.xml is not a literal" } : {}),
  };
}

function propertiesOf(text: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of (text ?? "").split(/\r?\n/)) {
    const pair = /^\s*([A-Za-z0-9_.-]+)\s*[=:]\s*(.*?)\s*$/.exec(line);
    if (pair && !line.trim().startsWith("#")) out.set(pair[1]!, pair[2]!);
  }
  return out;
}

/**
 * The lines of a Gradle build that set the project itself: the top level, and the first level of an `allprojects`
 * or `subprojects` block. A `group = "verification"` inside `tasks.register(...) { }` is a task's group, not the
 * Maven group (resend-java line 36), so lines inside any other block are left out. Strings and comments do not
 * count braces.
 */
export function gradleProjectLines(text: string): string {
  const kept: string[] = [];
  const stack: Array<string> = [];
  let inBlockComment = false;
  for (const line of text.split(/\r?\n/)) {
    const startDepth = stack.length;
    const enclosing = stack[stack.length - 1];
    if (startDepth === 0 || (startDepth === 1 && (enclosing === "allprojects" || enclosing === "subprojects"))) kept.push(line);
    let code = "";
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i]!;
      if (inBlockComment) {
        if (char === "*" && line[i + 1] === "/") {
          inBlockComment = false;
          i += 1;
        }
        continue;
      }
      if (char === "/" && line[i + 1] === "*") {
        inBlockComment = true;
        i += 1;
        continue;
      }
      if (char === "/" && line[i + 1] === "/") break;
      if (char === '"' || char === "'") {
        const end = line.indexOf(char, i + 1);
        code += " ";
        i = end < 0 ? line.length : end;
        continue;
      }
      if (char === "{") {
        const opener = /([A-Za-z_][A-Za-z0-9_.]*)\s*(?:\([^()]*\))?\s*$/.exec(code)?.[1] ?? "";
        stack.push(opener);
        code = "";
        continue;
      }
      if (char === "}") {
        stack.pop();
        code = "";
        continue;
      }
      code += char;
    }
  }
  return kept.join("\n");
}

function gradleLiteral(text: string, key: string): string | undefined {
  return new RegExp(`^\\s*(?:project\\.)?${key}\\s*(?:=\\s*)?['"]([^'"$]+)['"]\\s*$`, "m").exec(text)?.[1];
}

async function fromGradle(view: RepoView, path: string, text: string): Promise<ManifestHit> {
  const dir = parentDir(path);
  const local = propertiesOf(await view.read(dir ? `${dir}/gradle.properties` : "gradle.properties"));
  const rootProps = dir ? propertiesOf(await view.read("gradle.properties")) : local;
  const property = (name: string): string | undefined => local.get(name) ?? rootProps.get(name);
  // Group and version are read only where they set the project (gradleProjectLines); coordinates() stays a call
  // inside the mavenPublishing block, so it is read from the whole file.
  const project = gradleProjectLines(text);
  const coordinates = /coordinates\s*\(\s*['"]([^'"$]+)['"]\s*,\s*['"]([^'"$]+)['"]\s*(?:,\s*['"]([^'"$]+)['"])?/.exec(text);
  // A group the build file assigns from an expression is not read from gradle.properties instead: the build would win.
  const assignsGroup = /^\s*(?:project\.)?group\s*(?:=|\s['"])/m.test(project);
  let group = coordinates?.[1] ?? gradleLiteral(project, "group") ?? (assignsGroup && !/^\s*(?:project\.)?group\s*=\s*(GROUP|group)\s*$/m.test(project) ? undefined : property("GROUP") ?? property("group"));
  let artifact = coordinates?.[2] ?? gradleLiteral(text, "artifactId") ?? property("POM_ARTIFACT_ID");
  // The same for the version: `version = getVersionFromFile()` (auth0-java) wins over VERSION_NAME in gradle.properties.
  const assignsVersion = /^\s*(?:project\.)?version\s*=/m.test(project) && !/^\s*(?:project\.)?version\s*=\s*(VERSION_NAME|version)\s*$/m.test(project);
  const literal = coordinates?.[3] ?? gradleLiteral(project, "version");
  const propertyFile = (name: string): string | undefined => (local.has(name) ? (dir ? `${dir}/gradle.properties` : "gradle.properties") : rootProps.has(name) ? "gradle.properties" : undefined);
  const fromProperty = literal || assignsVersion ? undefined : property("VERSION_NAME") !== undefined ? "VERSION_NAME" : property("version") !== undefined ? "version" : undefined;
  const version = literal ?? (fromProperty ? property(fromProperty) : undefined);
  const versionFile = fromProperty ? propertyFile(fromProperty) : undefined;
  // The root of a multi-project build (settings include subprojects) is an aggregator: its own coordinates
  // (modern-treasury-java-root) are not what the build publishes, so the hit is never "not published".
  let aggregator: string | undefined;
  if (!dir) {
    const settings = (await view.read("settings.gradle.kts")) ?? (await view.read("settings.gradle")) ?? "";
    if (!artifact) artifact = /rootProject\.name\s*=\s*['"]([^'"$]+)['"]/.exec(settings)?.[1];
    // An aggregator configures subprojects and declares no dependencies of its own; a root that is a library with
    // a subproject (a dependencies block) is read as before.
    const includes = /\binclude\s*\(|^\s*include\s+['"]/m.test(settings);
    if (includes && /^\s*(subprojects|allprojects)\s*\{/m.test(text) && !/^\s*dependencies\s*\{/m.test(text)) aggregator = `${path} is the root of a multi-project Gradle build; its subprojects are what it publishes`;
  }
  if (group?.includes("${")) group = undefined;
  const dependencies: ManifestHit["dependencies"] = [];
  for (const match of text.matchAll(/\b(?:implementation|api|compile)\s*\(?\s*['"]([^:'"]+):([^:'"]+):([^'"]+)['"]/g)) dependencies.push({ system: "maven", name: `${match[1]}:${match[2]}`, range: match[3]! });
  const name = group && artifact ? `${group}:${artifact}` : undefined;
  return {
    path,
    system: "maven",
    ...(name ? { name } : {}),
    ...(version && !version.includes("$") ? { version, ...(versionFile ? { versionFile } : {}) } : {}),
    dependencies,
    ...(!name ? { unresolved: `the Maven ${group ? "artifactId" : "group"} of ${path} is not a literal in the build files` } : aggregator ? { unresolved: aggregator } : {}),
  };
}

function fromComposer(path: string, text: string): ManifestHit | undefined {
  let body: Record<string, unknown>;
  try {
    body = recordOf(JSON.parse(text));
  } catch {
    return { path, system: "packagist", dependencies: [], unresolved: "composer.json is not valid JSON" };
  }
  const name = stringOf(body.name);
  const version = stringOf(body.version);
  const bin = Array.isArray(body.bin) ? body.bin.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.slice(entry.lastIndexOf("/") + 1)) : [];
  const dependencies = Object.entries(recordOf(body.require))
    .filter(([dependency, range]) => dependency.includes("/") && typeof range === "string")
    .map(([dependency, range]) => ({ system: "packagist" as const, name: dependency, range: range as string }));
  return { path, system: "packagist", ...(name ? { name } : {}), ...(version ? { version } : {}), ...(body.type === "project" ? { private: true } : {}), ...(bin.length ? { bin } : {}), dependencies };
}

function fromGemspec(path: string, text: string): ManifestHit {
  const name = /\.name\s*=\s*['"]([^'"#{}]+)['"]/.exec(text)?.[1];
  const version = /\.version\s*=\s*['"]([^'"#{}]+)['"]/.exec(text)?.[1];
  const executables = /\.executables\s*=\s*(?:\[([^\]]*)\]|%w[[(]([^\])]*)[\])])/.exec(text);
  const bin = executables ? (executables[1] !== undefined ? [...executables[1].matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]!) : executables[2]!.split(/\s+/).filter(Boolean)) : [];
  const dependencies = [...text.matchAll(/add_(?:runtime_)?dependency\s*\(?\s*['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/g)].map((match) => ({ system: "rubygems" as const, name: match[1]!, range: match[2] ?? "" }));
  return { path, system: "rubygems", ...(name ? { name } : { unresolved: `${path} does not name the gem with a string literal` }), ...(version ? { version } : {}), ...(bin.length ? { bin } : {}), dependencies };
}

async function fromCsproj(view: RepoView, path: string, text: string): Promise<ManifestHit | undefined> {
  const base = path.slice(path.lastIndexOf("/") + 1, -".csproj".length);
  if (/Tests?$/.test(base) || /<IsTestProject>\s*true\s*</i.test(text) || /Include="Microsoft\.NET\.Test\.Sdk"/.test(text)) return undefined;
  const packable = !/<IsPackable>\s*false\s*</i.test(text);
  const props = (await view.read("Directory.Build.props")) ?? "";
  const packageId = xmlFirst(text, "PackageId");
  const assembly = xmlFirst(text, "AssemblyName");
  const version = xmlFirst(text, "Version") ?? xmlFirst(text, "VersionPrefix") ?? xmlFirst(props, "Version") ?? xmlFirst(props, "VersionPrefix");
  const dependencies = [...text.matchAll(/<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]*)")?/g)].map((match) => ({ system: "nuget" as const, name: match[1]!, range: match[2] ?? "" }));
  let name: string | undefined;
  let unresolved: string | undefined;
  if (packageId && !packageId.includes("$(")) name = packageId;
  else if (packageId) unresolved = `the PackageId in ${path} is an MSBuild expression`;
  else if (assembly && !assembly.includes("$(")) {
    name = assembly;
    unresolved = `${path} sets no PackageId; ${assembly} is the AssemblyName MSBuild would use`;
  } else {
    name = base;
    unresolved = `${path} sets no PackageId; ${base} is the file name MSBuild would use`;
  }
  return { path, system: "nuget", ...(name ? { name } : {}), ...(version && !version.includes("$(") ? { version } : {}), ...(packable ? {} : { private: true }), dependencies, ...(unresolved ? { unresolved } : {}) };
}

/** Reads every package manifest at depth 4 or less, outside example, test, docs and vendored folders. */
export async function manifestsIn(view: RepoView): Promise<ManifestHit[]> {
  const entries: TreeEntry[] = await view.list();
  const files = entries
    .filter((entry) => entry.type === "blob" && manifestFileKind(entry.path) !== undefined && manifestInScope(entry.path))
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1))
    .slice(0, MAX_MANIFESTS);
  const hits: ManifestHit[] = [];
  for (const entry of files) {
    let text: string | undefined;
    try {
      text = await view.read(entry.path, { maxBytes: MANIFEST_BYTES });
    } catch (error) {
      // One manifest that cannot be read is left out; a spent budget or a rate limit stops the run instead of
      // reading the repository with holes in it.
      if (stopsTheRun(error)) throw error;
      continue;
    }
    if (text === undefined) continue;
    let hit: ManifestHit | undefined;
    switch (manifestFileKind(entry.path)!) {
      case "package.json":
        hit = fromPackageJson(entry.path, text);
        break;
      case "pyproject.toml":
        hit = fromPyproject(entry.path, text);
        break;
      case "setup.cfg":
        hit = fromSetupCfg(entry.path, text);
        break;
      case "setup.py":
        hit = fromSetupPy(entry.path, text);
        break;
      case "go.mod":
        hit = fromGoMod(entry.path, text);
        break;
      case "pom.xml":
        hit = fromPom(entry.path, text);
        break;
      case "build.gradle":
        hit = await fromGradle(view, entry.path, text);
        break;
      case "composer.json":
        hit = fromComposer(entry.path, text);
        break;
      case "gemspec":
        hit = fromGemspec(entry.path, text);
        break;
      case "csproj":
        hit = await fromCsproj(view, entry.path, text);
        break;
    }
    if (hit) hits.push(hit);
  }
  // A Python package often has both pyproject.toml and setup.py; keep one hit per directory and system with a name.
  const seen = new Set<string>();
  return hits.filter((hit) => {
    if (hit.system !== "pypi") return true;
    const key = `${parentDir(hit.path)}\0${hit.name ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function manifestDepth(path: string): number {
  return path.split("/").length - 1;
}

/** The back pointer of a registry answer: does its source repository name this repository? */
export function backPointerOf(fact: RegistryFact, ref: PackageRef, repo: RepoRef): "match" | "other-repo" | "none" | "unknown" {
  if (fact.status === "unknown") return "unknown";
  const stated = githubRepoOf(fact.sourceRepo?.url) ?? (ref.system === "go" ? githubRepoOf(`https://${ref.name}`) : undefined);
  if (!stated) return fact.sourceRepo ? "other-repo" : "none";
  return stated.owner === repo.owner.toLowerCase() && stated.name === repo.name.toLowerCase() ? "match" : "other-repo";
}

/**
 * The repository's primary packages: published, and the registry points back at this repository. Ranked by
 * a name holding an org token, a shallower manifest, a newer default version; at most 5. With no back
 * pointer anywhere, exactly one published package at the repository root is taken as it is.
 */
export async function pickPrimaryPackages(hits: readonly ManifestHit[], repo: RepoRef, registry: RegistryClient, orgTokens: readonly string[]): Promise<PackagePick> {
  const unresolved: ManifestHit[] = hits.filter((hit) => !hit.name);
  const candidates = hits.filter((hit) => hit.name && !hit.private).slice(0, 16);
  const facts: RegistryFact[] = [];
  const published: Array<ManifestHit & { ref: PackageRef; backPointer: "match" | "other-repo" | "none" | "unknown"; fact: RegistryFact }> = [];
  const notFound: PackagePick["notFound"] = [];
  const seen = new Set<string>();
  for (const hit of candidates) {
    const ref: PackageRef = { system: hit.system, name: hit.name! };
    const id = `${ref.system}:${ref.name.toLowerCase()}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const fact = await registry.lookupPackage(ref);
    facts.push(fact);
    if (fact.status === "published") published.push({ ...hit, ref, backPointer: backPointerOf(fact, ref, repo), fact });
    else if (fact.status === "not-found" && !hit.unresolved) notFound.push({ ...hit, ref });
    else unresolved.push({ ...hit, unresolved: hit.unresolved ?? `the registry did not answer for ${ref.system}:${ref.name}: ${fact.detail ?? "unknown"}` });
  }
  const tokens = orgTokens.map((token) => token.toLowerCase()).filter(Boolean);
  const hasToken = (name: string): number => Number(tokens.some((token) => name.toLowerCase().includes(token)));
  const matches = published
    .filter((entry) => entry.backPointer === "match")
    .sort((a, b) => hasToken(b.ref.name) - hasToken(a.ref.name) || manifestDepth(a.path) - manifestDepth(b.path) || (b.fact.defaultPublishedAt ?? "").localeCompare(a.fact.defaultPublishedAt ?? ""))
    .slice(0, 5);
  let primary: PackagePick["primary"] = matches.map(({ fact: _fact, ...entry }) => entry);
  if (!primary.length) {
    const atRoot = published.filter((entry) => manifestDepth(entry.path) === 0);
    if (atRoot.length === 1) {
      const { fact: _fact, ...entry } = atRoot[0]!;
      primary = [entry];
    }
  }
  const chosen = new Set(primary.map((entry) => `${entry.ref.system}:${entry.ref.name}`));
  const others = published.map((entry) => entry.ref).filter((ref) => !chosen.has(`${ref.system}:${ref.name}`));
  return { primary, others, unresolved, facts, notFound };
}
