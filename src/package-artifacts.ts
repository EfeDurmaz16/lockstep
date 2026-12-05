import { createHash } from "node:crypto";
import type { ApiIR } from "./ir.js";
import type { PublishConfig } from "./project.js";
import type { KitIdentity } from "./client/model.js";
import { kitIdentity } from "./client/identity.js";
import { graphOfView } from "./graph/legacy.js";
import { compileTsSdkModules } from "./ts-sdk-modules.js";
import { startTranspiles, type TranspileJob } from "./ts-transpile.js";
import { typescriptVersion } from "./typescript-lazy.js";
import { bundleCli } from "./cli-kit/bundle.js";

export interface PackageNames {
  npm: string;
  npmBin: string;
  pythonDistribution: string;
  pythonImport: string;
  pythonPath: string;
}

export interface PackageArtifactSources {
  sdkTs: string;
  /**
   * The legacy CLI module. Absent when the kit's CLI comes from the contract renderer (src/surfaces/registry.ts):
   * then nothing compiles a CLI module here and the packages group writes no CLI launcher, which the CLI renderer
   * writes at src/surfaces/layout.ts's path.
   */
  cliTs?: string;
  /** The legacy code-mode MCP module. Absent when the MCP server comes from the contract renderer. */
  mcpTs?: string;
  /** The runnable MCP server. Optional so callers that package older kits still compile. */
  mcpServerTs?: string;
  sdkPy: string;
  /** The Python package, file paths relative to the package root. Without it the single file becomes `__init__.py`. */
  pyModules?: Record<string, string>;
  webhooksTs?: string;
  /** src/<package>/webhooks.py, which imports the package's types and vendored runtime. */
  webhooksPy?: string;
  /** The SDK module tree under `sdk/`. When present it is compiled per module so the package tree-shakes. */
  sdkModules?: Record<string, string>;
  /**
   * A language whose SDK comes from its native pack (src/emit): the pack's package files (emitPackage), kit paths
   * as written. For `ts` they replace package.json and the compiled SDK module tree; for `python` they replace
   * pyproject.toml and the Python package under src/. This file renders neither for that language.
   */
  native?: { readonly ts?: Readonly<Record<string, string>>; readonly python?: Readonly<Record<string, string>> };
}

export interface PackageArtifactOptions {
  publish?: PublishConfig;
  /** The kit identity's package names (packageNamesOf); read from `publish` and the title when absent. */
  names?: PackageNames;
  version: string;
  pythonRequires: string;
  description?: string;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "lockstep-client";
}

/** The package names of a kit, as its identity decides them (src/client/identity.ts). */
export function packageNamesOf(identity: KitIdentity): PackageNames {
  const { npm, pypi, pyImport } = identity.packages;
  return { npm, npmBin: identity.bins.cli, pythonDistribution: pypi, pythonImport: pyImport, pythonPath: pyImport.split(".").join("/") };
}

/** The package names of the kit a legacy view generates: a lookup in the identity planned from the view's graph. */
export function packageNames(api: ApiIR, publish?: PublishConfig): PackageNames {
  return packageNamesOf(kitIdentity(graphOfView(api), publish ? { publish } : {}));
}

/** The package roots and flat modules a pyproject.toml declares, as written
 *  (`src/<import>` for a generated kit). A wheel exposes exactly these. */
export function declaredPythonPackages(pyproject: string): { packages: string[]; modules: string[] } {
  const declared = (key: string) => {
    const raw = new RegExp(`^${key} = \\[([^\\]]*)\\]`, "m").exec(pyproject)?.[1] ?? "";
    return [...raw.matchAll(/"([^"]+)"/g)].map((row) => row[1] ?? "");
  };
  return { packages: declared("packages"), modules: declared("py-modules") };
}

function rewriteLocalTsImports(source: string): string {
  return source.replaceAll('"./sdk.ts"', '"./sdk.mjs"').replaceAll("'./sdk.ts'", "'./sdk.mjs'")
    .replaceAll('"./sdk/core/index.ts"', '"./sdk/core/index.mjs"');
}

const compiledCache = new Map<string, Readonly<Record<string, string>>>();

/**
 * Compile the sold TypeScript surfaces entirely in memory. The source files are
 * virtual and the compiler has no write path, clock, network, or model access.
 * Standard library types are deliberately not loaded for emit: generated code
 * is checked by the strict gate before packaging, while this pass only lowers
 * syntax and emits declarations.
 */
export function compileTypeScriptArtifacts(sources: Pick<PackageArtifactSources, "sdkTs" | "cliTs" | "mcpTs" | "mcpServerTs" | "webhooksTs">): Record<string, string> {
  return startTypeScriptArtifacts(sources)();
}

/**
 * compileTypeScriptArtifacts in two steps: the compiles start now (on generate's transpile workers,
 * src/ts-transpile.ts), and the returned function waits for them and returns a fresh copy of the files.
 */
export function startTypeScriptArtifacts(sources: Pick<PackageArtifactSources, "sdkTs" | "cliTs" | "mcpTs" | "mcpServerTs" | "webhooksTs">): () => Record<string, string> {
  // An absent module hashes apart from an empty one.
  const part = (text: string | undefined): string => (text === undefined ? "\u0001" : `=${text}`);
  const cacheKey = createHash("sha256")
    .update(sources.sdkTs).update("\0").update(part(sources.cliTs)).update("\0").update(part(sources.mcpTs)).update("\0")
    .update(sources.webhooksTs ?? "").update("\0").update(sources.mcpServerTs ?? "")
    .digest("hex");
  const cached = compiledCache.get(cacheKey);
  if (cached) return () => ({ ...cached });

  const virtual = new Map<string, string>([
    ["sdk", rewriteLocalTsImports(sources.sdkTs)],
    ...(sources.cliTs !== undefined ? [["cli", rewriteLocalTsImports(sources.cliTs)] as const] : []),
    ...(sources.mcpTs !== undefined ? [["mcp", rewriteLocalTsImports(sources.mcpTs)] as const] : []),
    ...(sources.mcpServerTs ? [["mcp-server", rewriteLocalTsImports(sources.mcpServerTs)] as const] : []),
    ...(sources.webhooksTs ? [["webhooks", rewriteLocalTsImports(sources.webhooksTs)] as const] : []),
  ]);
  const paths: string[] = [];
  const jobs: TranspileJob[] = [];
  for (const [name, source] of virtual) {
    const fileName = `${name}.mts`;
    paths.push(`dist/${name}.mjs`, `dist/${name}.d.mts`);
    jobs.push({ source, fileName, emit: "nodenext" }, { source, fileName, emit: "declaration" });
  }
  paths.push("dist/sdk.cjs");
  jobs.push({ source: sources.sdkTs, fileName: "sdk.cts", emit: "commonjs" });
  const started = startTranspiles(jobs);
  return () => {
    const done = compiledCache.get(cacheKey);
    if (done) return { ...done };
    const texts = started();
    const emitted: Record<string, string> = {};
    paths.forEach((path, index) => (emitted[path] = texts[index]!));
    const sdkDeclaration = emitted["dist/sdk.d.mts"];
    if (!sdkDeclaration) throw new Error("generated TypeScript declaration emit failed");
    emitted["dist/sdk.d.cts"] = sdkDeclaration;
    compiledCache.set(cacheKey, Object.freeze({ ...emitted }));
    return { ...emitted };
  };
}

function packageJson(api: ApiIR, names: PackageNames, options: PackageArtifactOptions, webhooks: boolean, modules = false, mcpServer = false, legacy: { cli: boolean; mcp: boolean } = { cli: true, mcp: true }): string {
  const publish = options.publish;
  const sourceKeyword = api.source.openapi === "graphql" ? "graphql" : "openapi";
  const keywords = [...new Set(slug(api.name).split("-").filter((part) => part && part !== "api")), "api", "sdk", sourceKeyword];
  // With the module tree, the ESM root is the tree's index, so the root and every
  // subpath share one copy of each class: an error thrown through a subpath resource is
  // instanceof the class imported from the package root. CJS keeps its own build.
  const esmRoot = modules
    ? { types: "./dist/sdk/index.d.mts", default: "./dist/sdk/index.mjs" }
    : { types: "./dist/sdk.d.mts", default: "./dist/sdk.mjs" };
  const exports: Record<string, unknown> = {
    ".": {
      import: esmRoot,
      require: { types: "./dist/sdk.d.cts", default: "./dist/sdk.cjs" },
    },
    // The compiled legacy modules; a contract renderer's kit has neither (its CLI and MCP server run the kit runtime).
    ...(legacy.cli ? { "./cli": { types: "./dist/cli.d.mts", import: "./dist/cli.mjs" } } : {}),
    ...(legacy.mcp ? { "./mcp": { types: "./dist/mcp.d.mts", import: "./dist/mcp.mjs" } } : {}),
  };
  if (mcpServer) exports["./mcp-server"] = { types: "./dist/mcp-server.d.mts", import: "./dist/mcp-server.mjs" };
  if (webhooks) exports["./webhooks"] = { types: "./dist/webhooks.d.mts", import: "./dist/webhooks.mjs" };
  if (modules) {
    // One file per module, so importing a single resource does not pull in the others.
    // The condition is "default", not "import": the tree is ESM only, and Node 22.12 (the
    // engines floor) loads it from require() too, so a CJS caller can take one resource.
    // Its types are .d.mts only: a CJS TypeScript caller needs module nodenext for them.
    exports["./modules"] = { types: "./dist/sdk/index.d.mts", default: "./dist/sdk/index.mjs" };
    exports["./core"] = { types: "./dist/sdk/core/index.d.mts", default: "./dist/sdk/core/index.mjs" };
    exports["./resources/*"] = { types: "./dist/sdk/resources/*.d.mts", default: "./dist/sdk/resources/*.mjs" };
  }
  return `${JSON.stringify({
    name: names.npm,
    version: options.version,
    ...(publish?.license ? { license: publish.license } : {}),
    ...(options.description ? { description: options.description } : {}),
    ...(publish?.repository ? { repository: { type: "git", url: publish.repository } } : {}),
    keywords,
    type: "module",
    exports,
    main: "./dist/sdk.cjs",
    module: esmRoot.default,
    types: esmRoot.types,
    bin: {
      [names.npmBin]: `./bin/${names.npmBin}.mjs`,
      ...(mcpServer ? { [`${names.npmBin}-mcp`]: `./bin/${names.npmBin}-mcp.mjs` } : {}),
    },
    files: [
      "dist",
      "bin",
      "tests/smoke.mjs",
      "README.md",
      "CLI.md",
      ...(mcpServer ? ["MCP.md"] : []),
      "CHANGELOG.md",
      "quickstart.mjs",
      "artifact-manifest.json",
      "release-manifest.json",
      "surface-manifest.v2.json",
    ],
    scripts: {
      "test:smoke": "node tests/smoke.mjs",
      "quickstart:check": "node quickstart.mjs --check",
      test: "npm run test:smoke && npm run quickstart:check",
    },
    devDependencies: {
      "@types/node": "24.13.3",
      pyright: "1.1.411",
      typescript: typescriptVersion(),
    },
    sideEffects: false,
    // The module-tree subpaths are ESM only. A CJS caller loads them through
    // require(esm), which Node turned on without a flag in 22.12.
    engines: { node: modules ? ">=22.12" : ">=22" },
    ...(publish?.npm?.access ? { publishConfig: { access: publish.npm.access } } : {}),
  }, null, 2)}\n`;
}

/** Trove classifiers for every CPython minor from the floor to the newest the kit is checked on. */
function pythonClassifiers(requires: string): string[] {
  const floor = Number(/>=3\.(\d+)/.exec(requires)?.[1] ?? "9");
  const minors = Array.from({ length: Math.max(0, 14 - floor + 1) }, (_, index) => floor + index);
  return [
    "Intended Audience :: Developers",
    "Operating System :: OS Independent",
    "Programming Language :: Python :: 3",
    ...minors.map((minor) => `Programming Language :: Python :: 3.${minor}`),
    "Topic :: Software Development :: Libraries :: Python Modules",
    "Typing :: Typed",
  ];
}

function pyproject(names: PackageNames, options: PackageArtifactOptions): string {
  const packageRoot = `src/${names.pythonPath.split("/")[0] ?? names.pythonPath}`;
  const keywords = [...new Set([...names.pythonDistribution.split(/[-_.]+/).filter((part) => part && part !== "api"), "api", "sdk", "client"])];
  const repository = options.publish?.repository?.replace(/^git\+/, "").replace(/\.git$/, "");
  return `[build-system]
requires = ["hatchling==1.27.0"]
build-backend = "hatchling.build"

[project]
name = ${JSON.stringify(names.pythonDistribution)}
version = ${JSON.stringify(options.version)}${options.publish?.license ? `\nlicense = ${JSON.stringify(options.publish.license)}` : ""}
${options.description ? `description = ${JSON.stringify(options.description)}\n` : ""}readme = "README.md"
requires-python = ${JSON.stringify(options.pythonRequires)}
keywords = [${keywords.map((keyword) => JSON.stringify(keyword)).join(", ")}]
classifiers = [
${pythonClassifiers(options.pythonRequires).map((line) => `  ${JSON.stringify(line)},`).join("\n")}
]
dependencies = [
  "httpx>=0.27.0",
  "pydantic>=2.11,<2.14",
  "typing-extensions>=4.10",
]

${repository && /^https:\/\//.test(repository) ? `[project.urls]
Repository = ${JSON.stringify(repository)}

` : ""}[dependency-groups]
dev = ["pyright==1.1.411", "mypy>=1.19"]

# The package passes pyright strict and mypy --strict. Package modules share
# underscore helpers, so private usage across them is not an error; these are
# the two relaxations hand-maintained Python SDKs also make.
[tool.pyright]
include = [${JSON.stringify(packageRoot)}]
typeCheckingMode = "strict"
pythonVersion = ${JSON.stringify(/>=\s*(3\.\d+)/.exec(options.pythonRequires)?.[1] ?? "3.9")}
reportPrivateUsage = false
reportImportCycles = false

[tool.mypy]
strict = true
files = [${JSON.stringify(packageRoot)}]

[tool.hatch.build]
reproducible = true

[tool.hatch.build.targets.wheel]
packages = [${JSON.stringify(packageRoot)}]

[tool.hatch.build.targets.sdist]
include = [
  ${JSON.stringify(`${packageRoot}/**`)},
  "README.md",
  "CHANGELOG.md",
  "pyproject.toml",
  "quickstart.py",
  "quickstart_async.py",
  "tests/smoke.py",
  "tests/typecheck.py",
  "artifact-manifest.json",
  "release-manifest.json",
  "surface-manifest.v2.json",
]
# go/ is the Go module; its README.md matches the unanchored include above.
exclude = ["/go"]
`;
}

/** The CLI bin of a kit whose TypeScript SDK is native: runs dist/cli.mjs, which imports the compiled SDK tree. */
const CLI_LAUNCHER = `#!/usr/bin/env node
import { main } from "../dist/cli.mjs";

void main().then((code) => {
  process.exitCode = code;
});
`;

/**
 * The package files. `parts.compiled: false` leaves out the compiled surfaces (compileTypeScriptArtifacts) where
 * nothing else needs them, so a caller can render them on their own.
 */
export function packageArtifactFiles(api: ApiIR, sources: PackageArtifactSources, options: PackageArtifactOptions, parts: { compiled?: boolean } = {}): Record<string, string> {
  const names = options.names ?? packageNames(api, options.publish);
  const packageDir = `src/${names.pythonPath}`;
  const nativeTs = sources.native?.ts;
  // A legacy single-file SDK bundles the compiled SDK and CLI into its bin.
  const compiled = parts.compiled === false && nativeTs ? {} : compileTypeScriptArtifacts(sources);
  const packageParents: Record<string, string> = {};
  const segments = names.pythonPath.split("/");
  for (let index = 1; index < segments.length; index += 1) {
    packageParents[`src/${segments.slice(0, index).join("/")}/__init__.py`] = "";
  }
  const nativePython = sources.native?.python;
  return {
    ...(parts.compiled === false ? {} : compiled),
    ...(nativeTs ? {} : sources.sdkModules ? compileTsSdkModules(sources.sdkModules) : {}),
    ...(nativeTs ? withWebhooksExport(nativeTs, Boolean(sources.webhooksTs)) : { "package.json": packageJson(api, names, options, Boolean(sources.webhooksTs), Boolean(sources.sdkModules), Boolean(sources.mcpServerTs), { cli: sources.cliTs !== undefined, mcp: sources.mcpTs !== undefined }) }),
    ...(nativePython ? {} : { "pyproject.toml": pyproject(names, options) }),
    // The bin is the single-file CLI: SDK and CLI in one module, runnable with plain `node`.
    // A native TypeScript SDK is a module tree under dist/sdk, so the bin starts the packaged CLI from dist, as the
    // MCP server's bin does; a legacy single-file SDK is bundled with the CLI.
    // Only for the legacy CLI: a contract CLI renderer writes its own launcher at the same path (src/surfaces/layout.ts).
    ...(sources.cliTs !== undefined
      ? { [`bin/${names.npmBin}.mjs`]: nativeTs ? CLI_LAUNCHER : bundleCli(compiled["dist/sdk.mjs"] ?? "", compiled["dist/cli.mjs"] ?? "") }
      : {}),
    ...(nativePython ? { ...nativePython, ...webhooksModule(sources, packageDir) } : pythonPackageFiles(sources, packageDir, packageParents)),
  };
}

/**
 * The native TypeScript package.json with `./webhooks` added when the kit has a webhooks module: the pack writes the
 * SDK's exports, and webhooks.ts is compiled beside it to dist/webhooks.mjs.
 */
function withWebhooksExport(files: Readonly<Record<string, string>>, webhooks: boolean): Readonly<Record<string, string>> {
  const text = files["package.json"];
  if (!webhooks || text === undefined) return files;
  const manifest = JSON.parse(text) as { exports?: Record<string, unknown> };
  manifest.exports = { ...manifest.exports, "./webhooks": { types: "./dist/webhooks.d.mts", import: "./dist/webhooks.mjs" } };
  return { ...files, "package.json": `${JSON.stringify(manifest, null, 2)}\n` };
}

/** src/<package>/webhooks.py: the webhook event types and the thin verifier over the package's vendored runtime. */
function webhooksModule(sources: PackageArtifactSources, packageDir: string): Record<string, string> {
  return sources.webhooksPy ? { [`${packageDir}/webhooks.py`]: sources.webhooksPy } : {};
}

/** The Python package under src/ when the legacy emitter wrote the SDK. */
function pythonPackageFiles(sources: PackageArtifactSources, packageDir: string, packageParents: Record<string, string>): Record<string, string> {
  return {
    ...packageParents,
    ...(sources.pyModules
      ? Object.fromEntries(Object.entries(sources.pyModules).map(([file, text]) => [`${packageDir}/${file}`, text]))
      : { [`${packageDir}/__init__.py`]: sources.sdkPy }),
    [`${packageDir}/py.typed`]: "",
    ...webhooksModule(sources, packageDir),
  };
}
