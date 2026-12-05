/**
 * The TypeScript package files (design-pr6 4.7 emitPackage, cut C8): the
 * package.json the packages group takes in place of its own, and the two
 * TypeScript configs a native kit builds and checks with.
 *
 *   package.json         license, repository, homepage, engines, ESM exports of the module tree, a runtime-only
 *                        `files` list (dist and bins: no sources, no tests), build, typecheck and test scripts
 *   tsconfig.build.json  rebuilds dist/ with declarations and source maps from the sources, for a maintainer
 *   tsconfig.sdk.json    the strictest consumer settings (5.15) over the SDK and its tests, no emit
 *   dist/sdk/**          the module tree compiled to ESM (.mjs and .d.mts), one file per module, so the kit
 *                        is runnable as generated: the package entry, the wirekit host entry and the CLI read it
 *   dist/sdk.{mjs,cjs}   the package-root entry files of earlier kits, re-exporting the tree
 */
import type { KitFile } from "../../kit/generate.js";
import { startTsSdkModules } from "../../ts-sdk-modules.js";
import { typescriptVersion } from "../../typescript-lazy.js";
import type { EmitContext } from "../pack.js";
import { SDK_REEXPORT_FILE, TESTS_ROOT } from "./layout.js";

export const BUILD_CONFIG = "tsconfig.build.json";
export const CHECK_CONFIG = "tsconfig.sdk.json";
/** The TypeScript the kit builds with: the one Lockstep itself pins. */
/** The pyright the Python package pins too (src/emit/python/package.ts PY_DEV). */
const PYRIGHT_VERSION = "1.1.411";
const NODE_TYPES = "24.13.3";
/** The oldest Node the TypeScript package, the CLI and the MCP server run on (the engines floor). */
export const NODE_FLOOR = "22.12";
const ENGINES_NODE = `>=${NODE_FLOOR}`;

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const COMMON = {
  target: "ES2022",
  module: "NodeNext",
  moduleResolution: "NodeNext",
  lib: ["ES2022", "DOM", "DOM.Iterable"],
  strict: true,
  verbatimModuleSyntax: true,
  erasableSyntaxOnly: true,
  isolatedModules: true,
  forceConsistentCasingInFileNames: true,
};

export function packageJson(ctx: EmitContext): Record<string, unknown> {
  const identity = ctx.model.identity;
  const publish = ctx.inputs.client.identity.publish;
  const bins = identity.bins;
  const entry = { types: "./dist/sdk/index.d.mts", default: "./dist/sdk/index.mjs" };
  const repository = publish?.repository;
  return {
    name: identity.packages.npm,
    version: identity.version,
    ...(ctx.graph.api.description ? { description: firstLine(ctx.graph.api.description) } : {}),
    // Only a declared license: the publish proof reads package.json back as the project's publish block.
    ...(publish?.license ? { license: publish.license } : {}),
    ...(repository ? { repository: { type: "git", url: repository }, homepage: repository } : {}),
    // The input the kit regenerates from, as the legacy package named it: a GraphQL kit is found by "graphql".
    keywords: [identity.slug, "api", "sdk", ctx.graph.source.dialect === "graphql" ? "graphql" : "openapi"],
    type: "module",
    exports: {
      ".": entry,
      "./core": { types: "./dist/sdk/core/index.d.mts", default: "./dist/sdk/core/index.mjs" },
      "./resources/*": { types: "./dist/sdk/resources/*.d.mts", default: "./dist/sdk/resources/*.mjs" },
      "./cli": { types: "./dist/cli.d.mts", import: "./dist/cli.mjs" },
      "./mcp": { types: "./dist/mcp.d.mts", import: "./dist/mcp.mjs" },
      // The mcp group writes the MCP server and its bin into every kit.
      "./mcp-server": { types: "./dist/mcp-server.d.mts", import: "./dist/mcp-server.mjs" },
    },
    main: entry.default,
    types: entry.types,
    bin: {
      [bins.cli]: `./bin/${bins.cli}.mjs`,
      [bins.mcp]: `./bin/${bins.mcp}.mjs`,
    },
    // What src/release-artifacts.ts npmFiles says the package holds: the docs of every surface, the runnable
    // quickstart and smoke test, and the manifests the publish proof binds (every kit carries the MCP server).
    files: [
      "dist", "bin", "tests/smoke.mjs", "README.md", "CLI.md", "MCP.md", "CHANGELOG.md", "quickstart.mjs",
      "artifact-manifest.json", "release-manifest.json", "surface-manifest.json",
    ],
    scripts: {
      build: `tsc -p ${BUILD_CONFIG}`,
      typecheck: `tsc -p ${CHECK_CONFIG}`,
      test: `node --experimental-strip-types --test "${TESTS_ROOT}/**/*.test.ts"`,
    },
    // Exact pins: the TypeScript that compiled dist/ (so a rebuild gives the same bytes), and the pyright the kit's
    // release job runs with `npx --no-install pyright` (ci/lockstep.yml).
    devDependencies: { "@types/node": NODE_TYPES, pyright: PYRIGHT_VERSION, typescript: typescriptVersion() },
    sideEffects: false,
    engines: { node: ENGINES_NODE },
  };
}

function firstLine(text: string): string {
  const end = text.indexOf("\n");
  return (end < 0 ? text : text.slice(0, end)).trim();
}

export function buildConfig(): Record<string, unknown> {
  return {
    compilerOptions: {
      ...COMMON,
      types: [],
      rootDir: ".",
      outDir: "dist",
      declaration: true,
      declarationMap: true,
      sourceMap: true,
      inlineSources: true,
      rewriteRelativeImportExtensions: true,
      skipLibCheck: true,
    },
    include: ["sdk/**/*.ts", SDK_REEXPORT_FILE],
    exclude: ["sdk/lib/**/*.test.ts"],
  };
}

export function checkConfig(): Record<string, unknown> {
  return {
    compilerOptions: {
      ...COMMON,
      types: ["node"],
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      allowImportingTsExtensions: true,
      noEmit: true,
      skipLibCheck: false,
    },
    include: ["sdk/**/*.ts", SDK_REEXPORT_FILE, `${TESTS_ROOT}/**/*.ts`],
  };
}

/** The root entry files of earlier kits (dist/sdk.mjs, .d.mts, .cjs, .d.cts), now one re-export of the tree. */
const ROOT_ENTRY: Readonly<Record<string, string>> = {
  "dist/sdk.mjs": 'export * from "./sdk/index.mjs";\n',
  "dist/sdk.d.mts": 'export * from "./sdk/index.mjs";\n',
  // require(esm): the tree is ESM only, and Node 22.12 (the engines floor) loads it from require().
  "dist/sdk.cjs": '"use strict";\nmodule.exports = require("./sdk/index.mjs");\n',
  "dist/sdk.d.cts": 'export * from "./sdk/index.mjs";\n',
};

/**
 * The package files of a native TypeScript kit. `sources` are the pack's kit files: the sdk/** modules among
 * them are compiled once, from when a compiled file is started (KitFile.start) or first read.
 */
export function emitPackage(ctx: EmitContext, sources: readonly KitFile[] = []): KitFile[] {
  const sdkPaths = sources.filter((file) => file.path.startsWith("sdk/") && file.path.endsWith(".ts")).map((file) => file.path.slice(0, -3));
  let unread: readonly KitFile[] | undefined = sources;
  let compiled: (() => Readonly<Record<string, string>>) | undefined;
  const start = (): (() => Readonly<Record<string, string>>) => {
    if (!compiled) {
      compiled = startTsSdkModules(Object.fromEntries(unread!.filter((file) => file.path.startsWith("sdk/")).map((file) => [file.path, file.text()] as const)), ctx.runtime.precompiled);
      // The texts are taken: the source files (and the emitter state their closures hold) are not kept for the wait.
      unread = undefined;
    }
    return compiled;
  };
  return [
    { path: "package.json", text: () => json(packageJson(ctx)) },
    { path: BUILD_CONFIG, text: () => json(buildConfig()) },
    { path: CHECK_CONFIG, text: () => json(checkConfig()) },
    ...sdkPaths.flatMap((base): KitFile[] => [`dist/${base}.mjs`, `dist/${base}.d.mts`].map((path) => ({ path, start: () => void start(), text: () => start()()[path] ?? "" }))),
    ...Object.entries(ROOT_ENTRY).map(([path, text]): KitFile => ({ path, text: () => text })),
  ];
}
