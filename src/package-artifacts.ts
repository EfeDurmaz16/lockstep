import { createHash } from "node:crypto";
import ts from "typescript";
import type { ApiIR } from "./ir.js";
import type { PublishConfig } from "./project.js";

export interface PackageNames {
  npm: string;
  npmBin: string;
  pythonDistribution: string;
  pythonImport: string;
  pythonPath: string;
}

export interface PackageArtifactSources {
  sdkTs: string;
  cliTs: string;
  mcpTs: string;
  sdkPy: string;
  /** The Python package, file paths relative to the package root. Without it the single file becomes `__init__.py`. */
  pyModules?: Record<string, string>;
  webhooksTs?: string;
  webhooksPy?: string;
}

export interface PackageArtifactOptions {
  publish?: PublishConfig;
  version: string;
  pythonRequires: string;
  description?: string;
}

/** Bare names that Node resolves to the runtime before consulting node_modules.
 * Keep this frozen instead of reading the executing Node's module list: generated
 * package identity must not change when Lockstep runs on another supported patch. */
const NODE_BARE_BUILTINS = new Set([
  "assert", "buffer", "cluster", "console", "constants", "crypto", "dgram", "dns", "domain",
  "events", "fs", "http", "http2", "https", "inspector", "module", "net", "os", "path",
  "process", "punycode", "querystring", "readline", "repl", "stream", "sys", "timers", "tls",
  "tty", "url", "util", "v8", "vm", "wasi", "zlib",
]);

const PYTHON_KEYWORDS = new Set([
  "false", "none", "true", "and", "as", "assert", "async", "await", "break", "class", "continue",
  "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in",
  "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
]);

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "lockstep-client";
}

function safePythonSegment(value: string): string {
  let out = value.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "lockstep_client";
  if (/^[0-9]/.test(out) || PYTHON_KEYWORDS.has(out)) out = `_${out}`;
  return out;
}

export function packageNames(api: ApiIR, publish?: PublishConfig): PackageNames {
  const derived = slug(api.name);
  const npm = publish?.npm?.name ?? (NODE_BARE_BUILTINS.has(derived) ? `${derived}-client` : derived);
  const pythonDistribution = publish?.pypi?.distribution ?? derived;
  const pythonImport = publish?.pypi?.import ?? safePythonSegment(pythonDistribution);
  const npmLeaf = npm.split("/").at(-1) ?? derived;
  return {
    npm,
    npmBin: publish?.npm?.bin ?? npmLeaf,
    pythonDistribution,
    pythonImport,
    pythonPath: pythonImport.split(".").join("/"),
  };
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
  return source.replaceAll('"./sdk.ts"', '"./sdk.mjs"').replaceAll("'./sdk.ts'", "'./sdk.mjs'");
}

const compiledCache = new Map<string, Readonly<Record<string, string>>>();

/**
 * Compile the sold TypeScript surfaces entirely in memory. The source files are
 * virtual and the compiler has no write path, clock, network, or model access.
 * Standard library types are deliberately not loaded for emit: generated code
 * is checked by the strict gate before packaging, while this pass only lowers
 * syntax and emits declarations.
 */
export function compileTypeScriptArtifacts(sources: Pick<PackageArtifactSources, "sdkTs" | "cliTs" | "mcpTs" | "webhooksTs">): Record<string, string> {
  const cacheKey = createHash("sha256")
    .update(sources.sdkTs).update("\0").update(sources.cliTs).update("\0").update(sources.mcpTs).update("\0")
    .update(sources.webhooksTs ?? "")
    .digest("hex");
  const cached = compiledCache.get(cacheKey);
  if (cached) return { ...cached };

  const virtual = new Map<string, string>([
    ["sdk", rewriteLocalTsImports(sources.sdkTs)],
    ["cli", rewriteLocalTsImports(sources.cliTs)],
    ["mcp", rewriteLocalTsImports(sources.mcpTs)],
    ...(sources.webhooksTs ? [["webhooks", rewriteLocalTsImports(sources.webhooksTs)] as const] : []),
  ]);
  const emitted: Record<string, string> = {};
  for (const [name, source] of virtual) {
    const fileName = `${name}.mts`;
    emitted[`dist/${name}.mjs`] = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022 },
      fileName,
      reportDiagnostics: false,
    }).outputText;
    emitted[`dist/${name}.d.mts`] = ts.transpileDeclaration(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
      fileName,
      reportDiagnostics: false,
    }).outputText;
  }

  emitted["dist/sdk.cjs"] = ts.transpileModule(sources.sdkTs, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.cts",
    reportDiagnostics: false,
  }).outputText;
  const sdkDeclaration = emitted["dist/sdk.d.mts"];
  if (!sdkDeclaration) throw new Error("generated TypeScript declaration emit failed");
  emitted["dist/sdk.d.cts"] = sdkDeclaration;
  compiledCache.set(cacheKey, Object.freeze({ ...emitted }));
  return { ...emitted };
}

function packageJson(api: ApiIR, names: PackageNames, options: PackageArtifactOptions, webhooks: boolean): string {
  const publish = options.publish;
  const sourceKeyword = api.source.openapi === "graphql" ? "graphql" : "openapi";
  const keywords = [...new Set(slug(api.name).split("-").filter((part) => part && part !== "api")), "api", "sdk", sourceKeyword];
  const exports: Record<string, unknown> = {
    ".": {
      import: { types: "./dist/sdk.d.mts", default: "./dist/sdk.mjs" },
      require: { types: "./dist/sdk.d.cts", default: "./dist/sdk.cjs" },
    },
    "./cli": { types: "./dist/cli.d.mts", import: "./dist/cli.mjs" },
    "./mcp": { types: "./dist/mcp.d.mts", import: "./dist/mcp.mjs" },
  };
  if (webhooks) exports["./webhooks"] = { types: "./dist/webhooks.d.mts", import: "./dist/webhooks.mjs" };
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
    module: "./dist/sdk.mjs",
    types: "./dist/sdk.d.mts",
    bin: { [names.npmBin]: `./bin/${names.npmBin}.mjs` },
    files: [
      "dist",
      "bin",
      "tests/smoke.mjs",
      "README.md",
      "CHANGELOG.md",
      "quickstart.mjs",
      "artifact-manifest.json",
      "release-manifest.json",
      "surface-manifest.json",
    ],
    scripts: {
      "test:smoke": "node tests/smoke.mjs",
      "quickstart:check": "node quickstart.mjs --check",
      test: "npm run test:smoke && npm run quickstart:check",
    },
    devDependencies: {
      "@types/node": "24.13.3",
      pyright: "1.1.411",
      typescript: ts.version,
    },
    sideEffects: false,
    engines: { node: ">=22" },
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
  "surface-manifest.json",
]
`;
}

export function packageArtifactFiles(api: ApiIR, sources: PackageArtifactSources, options: PackageArtifactOptions): Record<string, string> {
  const names = packageNames(api, options.publish);
  const packageDir = `src/${names.pythonPath}`;
  const compiled = compileTypeScriptArtifacts(sources);
  const packageParents: Record<string, string> = {};
  const segments = names.pythonPath.split("/");
  for (let index = 1; index < segments.length; index += 1) {
    packageParents[`src/${segments.slice(0, index).join("/")}/__init__.py`] = "";
  }
  return {
    ...compiled,
    "package.json": packageJson(api, names, options, Boolean(sources.webhooksTs)),
    "pyproject.toml": pyproject(names, options),
    [`bin/${names.npmBin}.mjs`]: `#!/usr/bin/env node\nimport { main } from "../dist/cli.mjs";\n\nmain().catch((error) => {\n  const value = error && typeof error === "object" ? error : {};\n  process.stderr.write(JSON.stringify({ error: value.message ?? String(error), status: value.status }) + "\\n");\n  process.exit(1);\n});\n`,
    ...packageParents,
    ...(sources.pyModules
      ? Object.fromEntries(Object.entries(sources.pyModules).map(([file, text]) => [`${packageDir}/${file}`, text]))
      : { [`${packageDir}/__init__.py`]: sources.sdkPy }),
    [`${packageDir}/py.typed`]: "",
    ...(sources.webhooksPy
      ? { [`${packageDir}/webhooks.py`]: sources.webhooksPy.replaceAll("from sdk import ", sources.pyModules ? "from .types import " : "from . import ") }
      : {}),
  };
}
