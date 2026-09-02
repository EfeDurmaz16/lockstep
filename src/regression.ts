import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { builtinModules } from "node:module";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import ts from "typescript";
import type { AuditConfig, AuditResult } from "./audit.js";
import { packageRoot } from "./project.js";
import { DEFAULT_PYTHON_FLOOR, isolatedPythonEnv, spawnSyncPython } from "./python-floor.js";
import { parseScenarioDoc, type ClientTarget, type ScenarioRun } from "./scenario.js";

export interface RegressionFileAttribution {
  path: string;
  bytes: number;
  sha256: string;
}

export interface RegressionTreeAttribution {
  path: string;
  files: number;
  sha256: string;
  format: "path-nul-bytes-nul-content-nul";
}

export interface RegressionPythonRuntimeAttribution {
  version: string;
  dependencies: Record<string, string>;
}

export interface RegressionClientAttribution {
  id: string;
  label: string;
  language: "ts" | "py";
  package?: string;
  version?: string;
  className: string;
  callStyle?: "lockstep" | "kwargs";
  pythonRuntime?: string;
  adapter: RegressionFileAttribution;
  provenance:
    | {
        ecosystem: "local";
        artifact: RegressionTreeAttribution;
        runtime?: RegressionPythonRuntimeAttribution;
      }
    | {
        ecosystem: "npm";
        lockfile: RegressionFileAttribution;
        artifact: RegressionTreeAttribution;
        metadata: RegressionFileAttribution;
        integrity: string;
      }
    | {
        ecosystem: "pypi";
        lockfile: RegressionFileAttribution;
        artifact: RegressionTreeAttribution;
        metadata: RegressionFileAttribution;
        integrity: string;
        runtime: RegressionPythonRuntimeAttribution;
      };
}

export interface RegressionCandidate {
  id: string;
  status: "proposed";
  assertion: "matches-live-http";
  clientId: string;
  scenarioId: string;
  stepId: string;
  scenario: string;
  step: string;
  operationId: string;
  sourceFindingIds: string[];
  evidence: RegressionFileAttribution;
}

export interface RegressionCandidatesArtifact {
  schemaVersion: 1;
  status: "proposed";
  assertion: "matches-live-http";
  harness: {
    package: "lockstep";
    version: string;
    packageManifest: RegressionFileAttribution;
    runtimeTree: RegressionTreeAttribution;
    runtime: {
      node: string;
      platform: string;
      arch: string;
      python?: { version: string };
    };
    dependencies: Array<{
      name: string;
      version: string;
      packageManifest: RegressionFileAttribution;
      tree: RegressionTreeAttribution;
    }>;
  };
  config: RegressionFileAttribution;
  spec: RegressionFileAttribution;
  scenarios: RegressionFileAttribution[];
  clients: RegressionClientAttribution[];
  cases: RegressionCandidate[];
}

export type RegressionInputSnapshot = Omit<RegressionCandidatesArtifact, "schemaVersion" | "status" | "assertion" | "cases">;

export interface RegressionCandidatesBlocked {
  schemaVersion: 1;
  status: "blocked";
  assertion: "matches-live-http";
  reason: string;
  cases: [];
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function comparePath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function portablePath(root: string, path: string): string {
  const rel = relative(realpathSync(root), realpathSync(path));
  if (!rel) return basename(path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new Error(`regression provenance path escapes the customer repository: ${basename(path)}`);
  }
  return rel.split(sep).join("/");
}

function attributeFile(path: string, root: string): RegressionFileAttribution {
  const resolved = resolve(path);
  if (!existsSync(resolved)) throw new Error(`regression provenance file not found: ${basename(resolved)}`);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`regression provenance needs a real file: ${portablePath(root, resolved)}`);
  }
  const bytes = readFileSync(resolved);
  return {
    path: portablePath(root, resolved),
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
  };
}

function scenarioFiles(path: string): string[] {
  const resolved = resolve(path);
  if (!existsSync(resolved)) throw new Error(`regression scenarios not found: ${basename(resolved)}`);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink()) throw new Error("regression scenarios must not be a symlink");
  if (stat.isFile()) return [resolved];
  if (!stat.isDirectory()) throw new Error("regression scenarios must be a file or directory");
  return readdirSync(resolved)
    .filter((name) => /\.(?:json|ya?ml)$/.test(name))
    .sort()
    .map((name) => join(resolved, name));
}

function repositoryRoot(configPath: string): string {
  let dir = dirname(resolve(configPath));
  while (true) {
    if (existsSync(join(dir, ".git"))) return realpathSync(dir);
    const parent = dirname(dir);
    if (parent === dir) return realpathSync(dirname(resolve(configPath)));
    dir = parent;
  }
}

function treeFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error(`harness runtime tree contains a symlink: ${name}`);
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) out.push(path);
    }
  };
  visit(root);
  return out;
}

function attributeTree(path: string, root: string): RegressionTreeAttribution {
  const portableRoot = portablePath(root, path);
  const files = treeFiles(path);
  const hash = createHash("sha256");
  for (const file of files) {
    const bytes = readFileSync(file);
    hash.update(portablePath(path, file));
    hash.update("\u0000");
    hash.update(String(bytes.byteLength));
    hash.update("\u0000");
    hash.update(bytes);
    hash.update("\u0000");
  }
  return {
    path: portableRoot,
    files: files.length,
    sha256: hash.digest("hex"),
    format: "path-nul-bytes-nul-content-nul",
  };
}

function dependencyAttribution(name: string): RegressionCandidatesArtifact["harness"]["dependencies"][number] {
  const require = createRequire(import.meta.url);
  const packagePath = require.resolve(`${name}/package.json`);
  const root = dirname(packagePath);
  const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as { name?: unknown; version?: unknown };
  if (pkg.name !== name || typeof pkg.version !== "string" || !pkg.version) {
    throw new Error(`cannot attribute runtime dependency ${name}`);
  }
  return {
    name,
    version: pkg.version,
    packageManifest: attributeFile(packagePath, root),
    tree: attributeTree(root, root),
  };
}

function normalizePythonPackageName(name: string): string {
  return name.trim().toLowerCase().replace(/[._-]+/g, "-");
}

function pythonRuntimeAttribution(artifact: string, pythonVersion: string): RegressionPythonRuntimeAttribution {
  const exactArtifact = realpathSync(artifact);
  const script = [
    "import importlib.metadata, json, platform, sys",
    "root = sys.argv[1]",
    "dependencies = {}",
    "for dist in importlib.metadata.distributions(path=[root]):",
    "    name = dist.metadata.get('Name')",
    "    if not name or name in dependencies:",
    "        raise SystemExit('invalid or duplicate distribution metadata')",
    "    dependencies[name] = dist.version",
    "print(json.dumps({'version': platform.python_version(), 'dependencies': dependencies}))",
  ].join("\n");
  const probe = spawnSyncPython(["-c", script, exactArtifact], {
    encoding: "utf8",
    floor: pythonVersion,
    withRuntimeDependencies: false,
    env: isolatedPythonEnv({ pythonPath: exactArtifact }),
  });
  if (probe.status !== 0 || typeof probe.stdout !== "string") {
    throw new Error("cannot attribute the exact isolated Python runtime used by the published client");
  }
  const parsed = JSON.parse(probe.stdout.trim()) as { version?: unknown; dependencies?: unknown };
  if (typeof parsed.version !== "string" || !parsed.dependencies || typeof parsed.dependencies !== "object") {
    throw new Error("cannot parse the Python runtime attribution");
  }
  const dependencies: Record<string, string> = {};
  for (const [rawName, version] of Object.entries(parsed.dependencies)) {
    if (typeof version !== "string" || !version) throw new Error("cannot parse the Python dependency attribution");
    const name = normalizePythonPackageName(rawName);
    if (!name || dependencies[name] !== undefined) throw new Error("cannot parse duplicate Python dependency attribution");
    dependencies[name] = version;
  }
  return {
    version: parsed.version,
    dependencies: Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
  };
}

function requirePythonRuntime(
  runtime: RegressionPythonRuntimeAttribution | undefined,
  clientId: string,
): RegressionPythonRuntimeAttribution {
  if (!runtime) throw new Error(`published client ${clientId} pypi provenance requires Python execution`);
  return runtime;
}

function harnessAttribution(
  config: AuditConfig,
  pythonRuntimes: RegressionPythonRuntimeAttribution[],
): RegressionCandidatesArtifact["harness"] {
  const root = packageRoot();
  const packagePath = join(root, "package.json");
  const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as { name?: unknown; version?: unknown };
  if (pkg.name !== "lockstep" || typeof pkg.version !== "string" || !pkg.version) {
    throw new Error("cannot attribute the installed Lockstep harness");
  }

  const current = fileURLToPath(import.meta.url);
  const extension = extname(current);
  if (extension !== ".ts" && extension !== ".js") throw new Error("cannot identify the Lockstep runtime tree");
  const runtimeRoot = dirname(current);
  const runtime: RegressionCandidatesArtifact["harness"]["runtime"] = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  };
  const needsPython = (config.clients ?? []).some((client) => client.kind === "published" && client.language === "py");
  const pythonVersions = new Set(
    (config.clients ?? [])
      .filter((client) => client.kind === "published" && client.language === "py")
      .map((client) => client.pythonRuntime ?? DEFAULT_PYTHON_FLOOR),
  );
  if (pythonVersions.size > 1) throw new Error("regression provenance requires one Python runtime across published clients");
  const executedPythonVersions = new Set(pythonRuntimes.map((item) => item.version));
  if (needsPython && executedPythonVersions.size !== 1) {
    throw new Error("regression provenance could not identify one exact executed Python runtime");
  }
  if (needsPython) runtime.python = { version: [...executedPythonVersions][0] ?? "" };
  const ci = config.regressionCi;
  if (!ci) throw new Error("regression provenance needs explicit regressionCi inputs");
  if (ci.nodeVersion !== process.versions.node) {
    throw new Error(`regressionCi Node ${ci.nodeVersion} does not match executed Node ${process.versions.node}`);
  }
  if (needsPython && ci.pythonVersion !== runtime.python?.version) {
    throw new Error(`regressionCi Python ${ci.pythonVersion ?? "missing"} does not match executed Python ${runtime.python?.version ?? "unknown"}`);
  }
  return {
    package: "lockstep",
    version: pkg.version,
    packageManifest: attributeFile(packagePath, root),
    runtimeTree: attributeTree(runtimeRoot, root),
    runtime,
    dependencies: [dependencyAttribution("typescript"), dependencyAttribution("yaml")]
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  };
}

export function regressionTracePath(run: ScenarioRun): string {
  const identity = run.scenarioId ?? run.scenario;
  const slug = identity.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scenario";
  return `traces/${slug}-${sha256(identity).slice(0, 8)}.json`;
}

export function regressionTracePaths(runs: ScenarioRun[]): string[] {
  const seen = new Map<string, number>();
  return runs.map((run) => {
    const base = regressionTracePath(run);
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return occurrence === 1 ? base : base.replace(/\.json$/, `-${occurrence}.json`);
  });
}

function traceAttribution(run: ScenarioRun, path: string): RegressionFileAttribution {
  const text = `${JSON.stringify(run, null, 2)}\n`;
  return {
    path,
    bytes: Buffer.byteLength(text),
    sha256: sha256(text),
  };
}

function publishedClientForFinding(config: AuditConfig, finding: AuditResult["findings"][number]): ClientTarget | undefined {
  return (config.clients ?? []).find(
    (client) => client.kind === "published" && client.id === finding.clientId,
  );
}

function candidateKey(clientId: string, scenarioId: string, stepId: string, operationId: string): string {
  return [clientId, scenarioId, stepId, operationId].join("\u0000");
}

function stableCandidateId(key: string): string {
  return `SDKHTTP-${sha256(key).slice(0, 12).toUpperCase()}`;
}

function lockfileIntegrity(client: ClientTarget, lockfile: RegressionFileAttribution, root: string): string | undefined {
  if (!client.package || !client.version) return undefined;
  const path = join(root, lockfile.path);
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".json")) {
    const parsed = JSON.parse(text) as {
      packages?: Record<string, { version?: unknown; integrity?: unknown }>;
      dependencies?: Record<string, { version?: unknown; integrity?: unknown }>;
    };
    const entry = parsed.packages?.[`node_modules/${client.package}`] ?? parsed.dependencies?.[client.package];
    return entry?.version === client.version && typeof entry.integrity === "string" ? entry.integrity : undefined;
  }
  if (basename(path) === "pnpm-lock.yaml" || basename(path) === "pnpm-lock.yml") {
    const parsed = parseYaml(text) as { packages?: Record<string, { resolution?: { integrity?: unknown } }> };
    for (const [rawKey, entry] of Object.entries(parsed.packages ?? {})) {
      const key = rawKey.replace(/^\//, "");
      if ((key === `${client.package}@${client.version}` || key.startsWith(`${client.package}@${client.version}(`))
        && typeof entry.resolution?.integrity === "string") {
        return entry.resolution.integrity;
      }
    }
    return undefined;
  }
  throw new Error(`published client ${client.id} uses an unsupported exact lockfile format`);
}

interface LockedPythonRequirement {
  version: string;
  hashes: Set<string>;
}

function hashedPythonRequirements(lockfile: RegressionFileAttribution, root: string): Map<string, LockedPythonRequirement> {
  const path = join(root, lockfile.path);
  const requirements = new Map<string, LockedPythonRequirement>();
  const logicalLines: string[] = [];
  let pending = "";
  for (const sourceLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = sourceLine.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const continued = line.endsWith("\\");
    const fragment = continued ? line.slice(0, -1).trim() : line;
    pending = `${pending}${pending && fragment ? " " : ""}${fragment}`;
    if (!continued) {
      logicalLines.push(pending);
      pending = "";
    }
  }
  if (pending) throw new Error("published Python lockfile has a dangling continuation");
  for (const line of logicalLines) {
    const [pin, ...options] = line.split(/\s+/);
    const requirement = /^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;\\]+)$/.exec(pin ?? "");
    if (requirement) {
      const name = normalizePythonPackageName(requirement[1] ?? "");
      if (!name || requirements.has(name)) {
        throw new Error("published Python lockfile contains a duplicate or invalid package name");
      }
      const hashes = new Set<string>();
      for (const option of options) {
        const hash = /^--hash=sha256:([a-f0-9]{64})$/i.exec(option);
        if (!hash) throw new Error("published Python lockfile must contain only exact versions with sha256 hashes");
        hashes.add((hash[1] ?? "").toLowerCase());
      }
      requirements.set(name, { version: requirement[2] ?? "", hashes });
      continue;
    }
    throw new Error("published Python lockfile must contain only exact versions with sha256 hashes");
  }
  if (!requirements.size || [...requirements.values()].some((item) => !item.version || !item.hashes.size)) {
    throw new Error("published Python lockfile must hash every exact dependency");
  }
  return requirements;
}

function validateLockedPythonEnvironment(
  client: ClientTarget,
  lockfile: RegressionFileAttribution,
  root: string,
  runtime: RegressionPythonRuntimeAttribution,
  declaredIntegrity: string,
): void {
  const requirements = hashedPythonRequirements(lockfile, root);
  const locked = Object.fromEntries(
    [...requirements.entries()]
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([name, item]) => [name, item.version]),
  );
  if (JSON.stringify(locked) !== JSON.stringify(runtime.dependencies)) {
    throw new Error(`published client ${client.id} lockfile does not exactly bind the executed Python dependency environment`);
  }
  const packageName = normalizePythonPackageName(client.package ?? "");
  const packageEntry = requirements.get(packageName);
  const integrity = /^sha256[:=-]([a-f0-9]{64})$/i.exec(declaredIntegrity)?.[1]?.toLowerCase();
  if (!packageEntry || packageEntry.version !== client.version || !integrity || !packageEntry.hashes.has(integrity)) {
    throw new Error(`published client ${client.id} lockfile does not bind its package, version, and integrity in one entry`);
  }
}

function validateLockedProvenance(
  client: ClientTarget,
  lockfile: RegressionFileAttribution,
  root: string,
  pythonRuntime?: RegressionPythonRuntimeAttribution,
): void {
  if (!client.package) throw new Error(`published client ${client.id} needs a package name for locked provenance`);
  if (client.provenance?.ecosystem === "local") {
    throw new Error(`published client ${client.id} cannot combine a package name with local provenance`);
  }
  const integrity = client.provenance?.integrity;
  if (typeof integrity !== "string" || !/^(?:sha256[:=-][a-f0-9]{64}|sha512-[A-Za-z0-9+/=]{16,})$/i.test(integrity)) {
    throw new Error(`published client ${client.id} needs a verifiable package integrity`);
  }
  if (client.provenance?.ecosystem === "pypi") {
    if (!pythonRuntime) throw new Error(`published client ${client.id} Python runtime could not be attributed`);
    validateLockedPythonEnvironment(client, lockfile, root, pythonRuntime, integrity);
    return;
  }
  if (lockfileIntegrity(client, lockfile, root) !== integrity) {
    throw new Error(`published client ${client.id} lockfile does not bind its package, version, and integrity in one entry`);
  }
}

function validatePackageMetadata(client: ClientTarget, metadata: RegressionFileAttribution, root: string): void {
  if (!client.package || !client.version || client.provenance?.ecosystem === "local") return;
  const text = readFileSync(join(root, metadata.path), "utf8");
  if (client.provenance?.ecosystem === "npm") {
    const pkg = JSON.parse(text) as { name?: unknown; version?: unknown };
    if (pkg.name !== client.package || pkg.version !== client.version) {
      throw new Error(`published client ${client.id} package metadata does not match package and version`);
    }
    return;
  }
  const name = /^Name:\s*(.+)$/im.exec(text)?.[1]?.trim();
  const version = /^Version:\s*(.+)$/im.exec(text)?.[1]?.trim();
  if (normalizePythonPackageName(name ?? "") !== normalizePythonPackageName(client.package) || version !== client.version) {
    throw new Error(`published client ${client.id} package metadata does not match package and version`);
  }
}

function isOutside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
}

function validateLocalJavaScriptGraph(client: ClientTarget, artifact: string): void {
  const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
  const loadingBuiltins = new Set([
    "child_process",
    "module",
    "vm",
    "worker_threads",
    "node:child_process",
    "node:module",
    "node:vm",
    "node:worker_threads",
  ]);
  const visited = new Set<string>();

  const resolveLocal = (importer: string, specifier: string): string => {
    const unresolved = resolve(dirname(importer), specifier);
    if (isOutside(artifact, unresolved)) {
      throw new Error(`local client ${client.id} imports code outside its explicit artifact root`);
    }
    const candidates = [unresolved];
    if (!extname(unresolved)) {
      for (const extension of [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json"]) {
        candidates.push(`${unresolved}${extension}`);
      }
      for (const extension of [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json"]) {
        candidates.push(join(unresolved, `index${extension}`));
      }
    }
    const target = candidates.find((candidate) => existsSync(candidate) && lstatSync(candidate).isFile());
    if (!target) throw new Error(`local client ${client.id} imports a module that cannot be attributed inside its artifact`);
    const exact = realpathSync(target);
    if (isOutside(artifact, exact)) {
      throw new Error(`local client ${client.id} imports code outside its explicit artifact root`);
    }
    return exact;
  };

  const visitModule = (path: string): void => {
    const exact = realpathSync(path);
    if (visited.has(exact) || exact.endsWith(".json")) return;
    visited.add(exact);
    if (!/\.(?:ts|js|mts|mjs|cts|cjs)$/.test(exact)) {
      throw new Error(`local client ${client.id} imports an unsupported executable module`);
    }
    const source = readFileSync(exact, "utf8");
    const file = ts.createSourceFile(exact, source, ts.ScriptTarget.Latest, true);
    const validateSpecifier = (specifier: string): void => {
      if (!specifier.startsWith(".")) {
        if (!builtins.has(specifier)) {
          throw new Error(`local client ${client.id} imports external module ${specifier}; use locked package provenance`);
        }
        if (loadingBuiltins.has(specifier)) {
          throw new Error(`local client ${client.id} imports a runtime code-loading module outside exact provenance`);
        }
        return;
      }
      visitModule(resolveLocal(exact, specifier));
    };
    const visit = (node: ts.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        if (!ts.isStringLiteral(node.moduleSpecifier)) {
          throw new Error(`local client ${client.id} uses a dynamic module import outside exact provenance`);
        }
        validateSpecifier(node.moduleSpecifier.text);
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        const expression = node.moduleReference.expression;
        if (!expression || !ts.isStringLiteral(expression)) {
          throw new Error(`local client ${client.id} uses a dynamic module import outside exact provenance`);
        }
        validateSpecifier(expression.text);
      } else if (ts.isCallExpression(node)) {
        const directImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const directRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
        if (directImport || directRequire) {
          const arg = node.arguments[0];
          if (!arg || !ts.isStringLiteral(arg)) {
            throw new Error(`local client ${client.id} uses a dynamic module import outside exact provenance`);
          }
          validateSpecifier(arg.text);
        } else if ((ts.isIdentifier(node.expression) && ["eval", "Function", "createRequire"].includes(node.expression.text))
          || (ts.isPropertyAccessExpression(node.expression)
            && (["compileFunction", "createRequire", "dlopen", "getBuiltinModule", "runInContext", "runInNewContext", "runInThisContext"].includes(node.expression.name.text)
              || (node.expression.name.text === "resolve"
                && ts.isIdentifier(node.expression.expression)
                && node.expression.expression.text === "require")))) {
          throw new Error(`local client ${client.id} uses runtime code loading outside exact provenance`);
        }
      } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Function") {
        throw new Error(`local client ${client.id} uses runtime code loading outside exact provenance`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  };

  visitModule(client.path);
}

function validateLocalPythonTree(client: ClientTarget, artifact: string): void {
  const files = treeFiles(artifact).filter((path) => path.endsWith(".py"));
  const localModules = new Set(
    files.flatMap((path) => {
      const rel = relative(artifact, path).split(sep);
      const first = rel[0];
      if (!first) return [];
      return [first.endsWith(".py") ? first.slice(0, -3) : first];
    }),
  );
  const modules = new Set<string>();
  const dangerousModules = new Set(["ctypes", "importlib", "multiprocessing", "runpy", "subprocess"]);
  for (const path of files) {
    const source = readFileSync(path, "utf8");
    if (/\b(?:sys\.path|spec_from_file_location|import_module|__import__|exec\s*\(|eval\s*\(|compile\s*\()/m.test(source)) {
      throw new Error(`local client ${client.id} uses dynamic Python loading outside exact provenance`);
    }
    if (/^\s*from\s+\.\./m.test(source)) {
      throw new Error(`local client ${client.id} imports Python code outside its explicit artifact root`);
    }
    for (const match of source.matchAll(/^\s*(?:import|from)\s+([A-Za-z_][A-Za-z0-9_.]*)/gm)) {
      const name = match[1]?.split(".")[0];
      if (!name || name === "__future__" || localModules.has(name)) continue;
      if (dangerousModules.has(name)) {
        throw new Error(`local client ${client.id} imports a runtime code-loading Python module outside exact provenance`);
      }
      modules.add(name);
    }
  }
  if (!modules.size) return;
  const names = JSON.stringify([...modules].sort());
  const script = [
    "import importlib.util, json, os, sys, sysconfig",
    "sys.path.insert(0, sys.argv[1])",
    `names = ${names}`,
    "stdlib = os.path.realpath(sysconfig.get_paths()['stdlib'])",
    "purelib = os.path.realpath(sysconfig.get_paths()['purelib'])",
    "def is_stdlib(name):",
    "    spec = importlib.util.find_spec(name)",
    "    if spec is None or spec.origin in ('built-in', 'frozen'): return spec is not None",
    "    origin = os.path.realpath(spec.origin or '')",
    "    return os.path.commonpath([stdlib, origin]) == stdlib and os.path.commonpath([purelib, origin]) != purelib",
    "print(json.dumps([name for name in names if not is_stdlib(name)]))",
  ].join("\n");
  const probe = spawnSyncPython(["-c", script, artifact], {
    encoding: "utf8",
    floor: client.pythonRuntime,
    withRuntimeDependencies: false,
    env: isolatedPythonEnv({ pythonPath: artifact }),
  });
  if (probe.status !== 0 || typeof probe.stdout !== "string") {
    throw new Error(`local client ${client.id} Python imports cannot be attributed`);
  }
  const external = JSON.parse(probe.stdout.trim()) as unknown;
  if (!Array.isArray(external) || external.some((name) => typeof name !== "string")) {
    throw new Error(`local client ${client.id} Python import attribution is invalid`);
  }
  if (external.length) {
    throw new Error(`local client ${client.id} imports external Python modules; use locked package provenance`);
  }
}

function validateLocalAdapterImports(client: ClientTarget): void {
  if (client.provenance?.ecosystem !== "local") return;
  const artifact = realpathSync(client.provenance.artifact);
  if (/\.(?:ts|js|mts|mjs|cts|cjs)$/.test(client.path)) {
    validateLocalJavaScriptGraph(client, artifact);
  } else if (client.path.endsWith(".py")) {
    validateLocalPythonTree(client, artifact);
  } else {
    throw new Error(`local client ${client.id} uses an unsupported adapter language`);
  }
}

function validatePublishedPythonAdapter(client: ClientTarget): void {
  if (client.language !== "py" || client.provenance?.ecosystem !== "pypi") return;
  const source = readFileSync(client.path, "utf8");
  if (/\b(?:sys\.path|spec_from_file_location|import_module|__import__|exec\s*\(|eval\s*\(|compile\s*\()/m.test(source)) {
    throw new Error(`published client ${client.id} adapter uses dynamic Python loading outside exact provenance`);
  }
  if (/^\s*from\s+\./m.test(source)) {
    throw new Error(`published client ${client.id} adapter imports sibling Python code outside its attributed environment`);
  }
  for (const match of source.matchAll(/^\s*(?:import|from)\s+([A-Za-z_][A-Za-z0-9_.]*)/gm)) {
    const name = match[1]?.split(".")[0];
    if (name && ["ctypes", "importlib", "multiprocessing", "runpy", "subprocess"].includes(name)) {
      throw new Error(`published client ${client.id} adapter imports a runtime code-loading Python module outside exact provenance`);
    }
  }
}

function validateScenarioSources(paths: string[], root: string): void {
  const scenarioIds = new Set<string>();
  for (const path of paths) {
    const doc = parseScenarioDoc(readFileSync(path, "utf8"));
    if (doc.token) throw new Error(`regression provenance refuses inline scenario tokens: ${portablePath(root, path)}`);
    for (const scenario of doc.scenarios) {
      if (!scenario.id) throw new Error(`regression scenario needs a stable id: ${scenario.name}`);
      if (scenarioIds.has(scenario.id)) throw new Error(`duplicate regression scenario id: ${scenario.id}`);
      scenarioIds.add(scenario.id);
      const stepIds = new Set<string>();
      for (const step of scenario.steps) {
        if (!step.id) throw new Error(`regression step needs a stable id in scenario ${scenario.id}`);
        if (stepIds.has(step.id)) throw new Error(`duplicate regression step id ${step.id} in scenario ${scenario.id}`);
        stepIds.add(step.id);
      }
    }
  }
}

export function captureRegressionInputs(config: AuditConfig): RegressionInputSnapshot {
  if (!config.sourcePath) throw new Error("live published-client regression provenance needs a loaded config source path");
  if (!config.scenarios) throw new Error("live published-client regression provenance needs scenario sources");
  if (config.tokenInline) throw new Error("regression provenance refuses an inline audit token; use tokenEnv");
  for (const name of Object.keys(config.headers ?? {})) {
    if (/auth|authorization|cookie|credential|api[-_]?key|token|secret|password/i.test(name)) {
      throw new Error(`regression provenance refuses credential header ${name}; use an environment-backed token`);
    }
  }

  const publishedIds = new Set<string>();
  for (const client of (config.clients ?? []).filter((item) => item.kind === "published")) {
    if (publishedIds.has(client.id)) throw new Error(`duplicate published client id: ${client.id}`);
    publishedIds.add(client.id);
  }

  const configRoot = repositoryRoot(config.sourcePath);
  const clientById = new Map<string, RegressionClientAttribution>();
  const pythonRuntimes: RegressionPythonRuntimeAttribution[] = [];
  for (const client of (config.clients ?? []).filter((item) => item.kind === "published")) {
    if (!client.version || /^(?:latest|next)$|[~^*<>]/i.test(client.version)) {
      throw new Error(`published client ${client.id} needs an exact version for regression provenance`);
    }
    if (!client.provenance) throw new Error(`published client ${client.id} needs explicit regression provenance`);
    if (!(["local", "npm", "pypi"] as const).includes(client.provenance.ecosystem)) {
      throw new Error(`published client ${client.id} has an unsupported provenance ecosystem`);
    }
    if (client.provenance.ecosystem === "local" && client.package) {
      throw new Error(`published client ${client.id} cannot combine a package name with local provenance`);
    }
    if (client.provenance.ecosystem === "pypi") {
      const artifact = realpathSync(client.provenance.artifact);
      const metadata = realpathSync(client.provenance.metadata);
      if (isOutside(artifact, metadata)) {
        throw new Error(`published client ${client.id} package metadata is outside its attributed Python environment`);
      }
      validatePublishedPythonAdapter(client);
    }
    const pythonRuntime = client.language === "py" && (client.provenance.ecosystem === "local" || client.provenance.ecosystem === "pypi")
      ? pythonRuntimeAttribution(client.provenance.artifact, client.pythonRuntime ?? DEFAULT_PYTHON_FLOOR)
      : undefined;
    if (pythonRuntime) pythonRuntimes.push(pythonRuntime);
    const provenance: RegressionClientAttribution["provenance"] = client.provenance.ecosystem === "local"
      ? {
          ecosystem: "local",
          artifact: attributeTree(client.provenance.artifact, configRoot),
          ...(pythonRuntime ? { runtime: pythonRuntime } : {}),
        }
      : client.provenance.ecosystem === "pypi"
        ? {
            ecosystem: "pypi",
            lockfile: attributeFile(client.provenance.lockfile, configRoot),
            artifact: attributeTree(client.provenance.artifact, configRoot),
            metadata: attributeFile(client.provenance.metadata, configRoot),
            integrity: client.provenance.integrity,
            runtime: requirePythonRuntime(pythonRuntime, client.id),
          }
        : {
            ecosystem: "npm",
            lockfile: attributeFile(client.provenance.lockfile, configRoot),
            artifact: attributeTree(client.provenance.artifact, configRoot),
            metadata: attributeFile(client.provenance.metadata, configRoot),
            integrity: client.provenance.integrity,
          };
    if (provenance.ecosystem !== "local") {
      validateLockedProvenance(client, provenance.lockfile, configRoot, pythonRuntime);
      validatePackageMetadata(client, provenance.metadata, configRoot);
    } else {
      const adapter = realpathSync(client.path);
      const artifact = realpathSync(client.provenance.artifact);
      const rel = relative(artifact, adapter);
      if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
        throw new Error(`published client ${client.id} adapter is outside its explicit local artifact root`);
      }
      validateLocalAdapterImports(client);
    }
    clientById.set(client.id, {
      id: client.id,
      label: client.label,
      language: client.language,
      package: client.package,
      version: client.version,
      className: client.className,
      callStyle: client.callStyle,
      pythonRuntime: client.pythonRuntime,
      adapter: attributeFile(client.path, configRoot),
      provenance,
    });
  }

  const clients = [...clientById.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const sourceScenarios = scenarioFiles(config.scenarios);
  validateScenarioSources(sourceScenarios, configRoot);
  const scenarioAttribution = sourceScenarios
    .map((path) => attributeFile(path, configRoot))
    .sort(comparePath);
  if (!scenarioAttribution.length) throw new Error("regression provenance needs at least one scenario file");
  return {
    harness: harnessAttribution(config, pythonRuntimes),
    config: attributeFile(config.sourcePath, configRoot),
    spec: attributeFile(config.spec, configRoot),
    scenarios: scenarioAttribution,
    clients,
  };
}

export function createRegressionCandidates(
  result: AuditResult,
  config: AuditConfig,
  before: RegressionInputSnapshot,
): RegressionCandidatesArtifact | undefined {
  if (result.mode !== "live") return undefined;
  const publishedFindings = result.findings
    .map((finding) => ({ finding, client: publishedClientForFinding(config, finding) }))
    .filter((item): item is { finding: AuditResult["findings"][number]; client: ClientTarget } =>
      item.finding.class === "client" && item.client !== undefined,
    );
  if (!publishedFindings.length) return undefined;
  const after = captureRegressionInputs(config);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error("regression inputs changed during the audit; refusing stale provenance");
  }
  const clientIds = new Set(publishedFindings.map(({ client }) => client.id));
  const tracePaths = regressionTracePaths(result.runs);
  const cases = new Map<string, RegressionCandidate>();
  for (const { finding, client } of publishedFindings) {
    if (!finding.scenarioId || !finding.stepId || !finding.scenario || !finding.operationId || !finding.clientId) {
      throw new Error(`finding ${finding.id} lacks stable client, scenario, step, or operation attribution`);
    }
    const runIndex = result.runs.findIndex((item) => item.scenarioId === finding.scenarioId);
    const run = result.runs[runIndex];
    const tracePath = tracePaths[runIndex];
    if (!run || !tracePath) throw new Error(`finding ${finding.id} references a missing scenario run`);
    const http = run.report.observations.find((item) =>
      item.surface === "http" && item.stepId === finding.stepId && item.operationId === finding.operationId,
    );
    const observed = run.report.observations.find((item) =>
      item.clientId === client.id && item.stepId === finding.stepId && item.operationId === finding.operationId,
    );
    if (!http?.request || !http.response || !observed?.wire?.length) {
      throw new Error(`finding ${finding.id} lacks HTTP response or published-client wire evidence`);
    }
    const key = candidateKey(client.id, finding.scenarioId, finding.stepId, finding.operationId);
    const existing = cases.get(key);
    if (existing) {
      existing.sourceFindingIds.push(finding.id);
      existing.sourceFindingIds.sort();
      continue;
    }
    cases.set(key, {
      id: stableCandidateId(key),
      status: "proposed",
      assertion: "matches-live-http",
      clientId: client.id,
      scenarioId: finding.scenarioId,
      stepId: finding.stepId,
      scenario: finding.scenario,
      step: finding.step,
      operationId: finding.operationId,
      sourceFindingIds: [finding.id],
      evidence: traceAttribution(run, tracePath),
    });
  }

  const sortedCases = [...cases.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (new Set(sortedCases.map((item) => item.id)).size !== sortedCases.length) {
    throw new Error("regression candidate id collision");
  }
  const unsupportedClient = before.clients.find(
    (client) => clientIds.has(client.id) && (client.provenance.ecosystem === "local" || client.provenance.ecosystem === "npm"),
  );
  if (unsupportedClient) {
    throw new Error(
      `published client ${unsupportedClient.id} ${unsupportedClient.provenance.ecosystem} provenance needs isolated runtime module attribution before candidate promotion`,
    );
  }
  return {
    schemaVersion: 1,
    status: "proposed",
    assertion: "matches-live-http",
    harness: before.harness,
    config: before.config,
    spec: before.spec,
    scenarios: before.scenarios,
    clients: before.clients.filter((client) => clientIds.has(client.id)),
    cases: sortedCases,
  };
}

function workflowPath(root: string, path: string): string {
  const target = existsSync(path) ? realpathSync(path) : resolve(path);
  const rel = relative(root, target).split(sep).join("/");
  if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error(`regressionCi path escapes the customer repository: ${basename(path)}`);
  }
  if (!/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(rel)) {
    throw new Error(`regressionCi path must be a plain repository path: ${basename(path)}`);
  }
  return rel;
}

function configHint(sourcePath?: string): string {
  if (!sourcePath) return "lockstep.yaml";
  return portablePath(repositoryRoot(sourcePath), sourcePath);
}

export function renderAuditRegressionCiBlocked(reason?: string): string {
  const message = reason
    ? `Regression CI is not configured for a live rerun: ${reason}`
    : "Configure regressionCi install, audit command, runtimes, base URL secret, and token secret before enabling this workflow.";
  return [
    "name: lockstep published SDK regression",
    "on:",
    "  workflow_dispatch:",
    "jobs:",
    "  configuration-required:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: |",
    `          echo ${JSON.stringify(message.replace(/[\r\n]+/g, " "))} >&2`,
    "          exit 1",
    "",
  ].join("\n");
}

export function renderAuditRegressionCi(config: AuditConfig): string {
  const tokenEnv = config.tokenEnv ?? "LOCKSTEP_TOKEN";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenEnv)) {
    throw new Error("audit tokenEnv must be a shell-safe environment variable name");
  }
  const ci = config.regressionCi;
  if (!ci) return renderAuditRegressionCiBlocked();
  const envName = (value: string, field: string): string => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error(`regressionCi ${field} must be an environment variable name`);
    return value;
  };
  const secretName = (value: string, field: string): string => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error(`regressionCi ${field} must be a GitHub secret name`);
    return value;
  };
  for (const [field, value] of [
    ["installCommand", ci.installCommand],
    ["buildCommand", ci.buildCommand],
    ["auditCommand", ci.auditCommand],
  ] as const) {
    if (value === undefined && field === "buildCommand") continue;
    if (value === undefined) throw new Error(`regressionCi ${field} is required`);
    if (!value.trim() || /[\r\n]/.test(value)) {
      throw new Error(`regressionCi ${field} must be one explicit shell line`);
    }
  }
  if (!/^(?:npm ci|pnpm install --frozen-lockfile|yarn install --immutable)$/.test(ci.installCommand)) {
    throw new Error("regressionCi installCommand must perform a supported frozen install");
  }
  const packageManager = ci.installCommand.split(" ")[0] ?? "npm";
  if (ci.buildCommand && !/^(?:npm run build|pnpm build|yarn build|bun run build)$/.test(ci.buildCommand)) {
    throw new Error("regressionCi buildCommand must use a supported local build script");
  }
  if (!/^(?:pnpm lockstep|\.\/node_modules\/\.bin\/lockstep)$/.test(ci.auditCommand)) {
    throw new Error("regressionCi auditCommand must invoke Lockstep locally without package download");
  }
  if (!/^\d+\.\d+\.\d+$/.test(ci.nodeVersion)) throw new Error("regressionCi nodeVersion must be exact");
  const pythonClients = (config.clients ?? []).filter((client) => client.kind === "published" && client.language === "py");
  if (pythonClients.length && (!ci.pythonVersion || !/^\d+\.\d+\.\d+$/.test(ci.pythonVersion))) {
    throw new Error("regressionCi pythonVersion is required for a published Python client");
  }
  const pythonMinor = (ci.pythonVersion ?? "").split(".").slice(0, 2).join(".");
  const pythonInstalls: Array<{ id: string; artifact: string; lockfile: string }> = [];
  for (const client of pythonClients) {
    // An omitted pythonRuntime still executes on the floor, so compare the effective minor.
    // Otherwise the workflow installs wheels for one interpreter and the audit runs them on another.
    const runtime = client.pythonRuntime ?? DEFAULT_PYTHON_FLOOR;
    if (runtime !== pythonMinor) {
      throw new Error(
        `regressionCi pythonVersion must be a patch of published client ${client.id} pythonRuntime ${runtime}`,
      );
    }
    if (client.provenance?.ecosystem !== "pypi") continue;
    if (!config.sourcePath) {
      throw new Error("regressionCi needs the audit config source path to install a published Python environment");
    }
    const root = repositoryRoot(config.sourcePath);
    pythonInstalls.push({
      id: client.id,
      artifact: workflowPath(root, client.provenance.artifact),
      lockfile: workflowPath(root, client.provenance.lockfile),
    });
  }
  const baseUrlEnv = envName(ci.baseUrlEnv, "baseUrlEnv");
  const baseUrlSecret = secretName(ci.baseUrlSecret, "baseUrlSecret");
  const tokenSecret = secretName(ci.tokenSecret, "tokenSecret");
  if (baseUrlEnv === tokenEnv) {
    throw new Error("regressionCi baseUrlEnv must differ from the audit tokenEnv");
  }
  if (baseUrlEnv === "LOCKSTEP_CONFIG" || tokenEnv === "LOCKSTEP_CONFIG") {
    throw new Error("regressionCi secret environment names must not shadow LOCKSTEP_CONFIG");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(ci.environment)) {
    throw new Error("regressionCi environment must be an explicit safe GitHub environment name");
  }
  const lines = [
    "name: lockstep published SDK regression",
    "on:",
    "  workflow_dispatch:",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  live-http:",
    "    runs-on: ubuntu-latest",
    `    environment: ${JSON.stringify(ci.environment)}`,
    "    env:",
    `      LOCKSTEP_CONFIG: ${JSON.stringify(configHint(config.sourcePath))}`,
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-node@v4",
    "        with:",
    `          node-version: ${JSON.stringify(ci.nodeVersion)}`,
  ];
  if (ci.pythonVersion) {
    // The harness runs published Python through uv, so the runner needs uv and the exact interpreter.
    lines.push(
      "      - uses: astral-sh/setup-uv@v6",
      "        with:",
      `          python-version: ${JSON.stringify(ci.pythonVersion)}`,
    );
  }
  lines.push(
    ...(packageManager === "npm" ? [] : ["      - run: corepack enable"]),
    "      - run: |",
    `          ${ci.installCommand}`,
    ...(ci.buildCommand ? ["      - run: |", `          ${ci.buildCommand}`] : []),
    ...pythonInstalls.flatMap((install) => [
      `      - name: ${JSON.stringify(`Install the locked Python environment for ${install.id}`)}`,
      "        run: |",
      `          rm -rf ${JSON.stringify(install.artifact)}`,
      `          uv pip install --python ${JSON.stringify(ci.pythonVersion)} --target ${JSON.stringify(install.artifact)} --require-hashes -r ${JSON.stringify(install.lockfile)}`,
    ]),
    "      - name: Require independent sandbox secrets",
    "        env:",
    `          ${baseUrlEnv}: \${{ secrets.${baseUrlSecret} }}`,
    `          ${tokenEnv}: \${{ secrets.${tokenSecret} }}`,
    "        run: |",
    `          : "\${${baseUrlEnv}:?set GitHub secret ${baseUrlSecret}}"`,
    `          : "\${${tokenEnv}:?set GitHub secret ${tokenSecret}}"`,
    "      - name: Compare published SDK with independent live HTTP",
    "        env:",
    `          ${baseUrlEnv}: \${{ secrets.${baseUrlSecret} }}`,
    `          ${tokenEnv}: \${{ secrets.${tokenSecret} }}`,
    `        run: ${ci.auditCommand} audit --config "$LOCKSTEP_CONFIG" --base-url "$${baseUrlEnv}" --out "$RUNNER_TEMP/lockstep-audit"`,
    "      - name: Prepare metadata-only failure evidence",
    "        if: failure()",
    "        run: |",
    "          mkdir -p \"$RUNNER_TEMP/lockstep-audit-metadata\"",
    "          if [ -f \"$RUNNER_TEMP/lockstep-audit/regression-candidates.json\" ]; then",
    "            cp \"$RUNNER_TEMP/lockstep-audit/regression-candidates.json\" \"$RUNNER_TEMP/lockstep-audit-metadata/regression-candidates.json\"",
    "          else",
    "            echo \"Audit failed before a metadata candidate artifact was written.\" > \"$RUNNER_TEMP/lockstep-audit-metadata/status.txt\"",
    "          fi",
    "      - name: Upload metadata-only failure evidence",
    "        if: failure()",
    "        uses: actions/upload-artifact@v4",
    "        with:",
    "          name: lockstep-audit",
    "          path: ${{ runner.temp }}/lockstep-audit-metadata",
    "          if-no-files-found: error",
    "",
  );
  return lines.join("\n");
}
