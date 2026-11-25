/**
 * The TypeScript package files (design-pr6 4.7 emitPackage, cut C8): the
 * package.json the packages group takes in place of its own, and the two
 * TypeScript configs a native kit builds and checks with.
 *
 *   package.json         license, repository, homepage, engines, ESM exports of the module tree, a runtime-only
 *                        `files` list (dist and bins: no sources, no tests), build, typecheck and test scripts
 *   tsconfig.build.json  emits dist/ with declarations and source maps (sources inlined, so none are shipped);
 *                        `.ts` specifiers are rewritten to `.js` by the compiler, not by Lockstep
 *   tsconfig.sdk.json    the strictest consumer settings (5.15) over the SDK and its tests, no emit
 */
import type { KitFile } from "../../kit/generate.js";
import type { EmitContext } from "../pack.js";
import { SDK_REEXPORT_FILE, TESTS_ROOT } from "./layout.js";

export const BUILD_CONFIG = "tsconfig.build.json";
export const CHECK_CONFIG = "tsconfig.sdk.json";
/** The TypeScript the kit builds with: the one Lockstep itself pins. */
const TYPESCRIPT_RANGE = "^5.9.3";
const NODE_TYPES = "24.13.3";
const ENGINES_NODE = ">=22.12";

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
  const mcpServer = Boolean(ctx.inputs.options.mcpServer);
  const entry = { types: "./dist/sdk/index.d.ts", default: "./dist/sdk/index.js" };
  const repository = publish?.repository;
  return {
    name: identity.packages.npm,
    version: identity.version,
    ...(ctx.graph.api.description ? { description: firstLine(ctx.graph.api.description) } : {}),
    license: publish?.license ?? "UNLICENSED",
    ...(repository ? { repository: { type: "git", url: repository }, homepage: repository } : {}),
    keywords: [identity.slug, "api", "sdk"],
    type: "module",
    exports: {
      ".": entry,
      "./core": { types: "./dist/sdk/core/index.d.ts", default: "./dist/sdk/core/index.js" },
      "./resources/*": { types: "./dist/sdk/resources/*.d.ts", default: "./dist/sdk/resources/*.js" },
      "./cli": { types: "./dist/cli.d.mts", import: "./dist/cli.mjs" },
      "./mcp": { types: "./dist/mcp.d.mts", import: "./dist/mcp.mjs" },
      ...(mcpServer ? { "./mcp-server": { types: "./dist/mcp-server.d.mts", import: "./dist/mcp-server.mjs" } } : {}),
    },
    main: entry.default,
    types: entry.types,
    bin: {
      [bins.cli]: `./bin/${bins.cli}.mjs`,
      ...(mcpServer ? { [bins.mcp]: `./bin/${bins.mcp}.mjs` } : {}),
    },
    files: ["dist", "bin", "README.md", "CHANGELOG.md"],
    scripts: {
      build: `tsc -p ${BUILD_CONFIG}`,
      typecheck: `tsc -p ${CHECK_CONFIG}`,
      test: `node --experimental-strip-types --test "${TESTS_ROOT}/**/*.test.ts"`,
      prepack: `tsc -p ${BUILD_CONFIG}`,
    },
    devDependencies: { "@types/node": NODE_TYPES, typescript: TYPESCRIPT_RANGE },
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

/** The package files of a native TypeScript kit. */
export function emitPackage(ctx: EmitContext): KitFile[] {
  return [
    { path: "package.json", text: () => json(packageJson(ctx)) },
    { path: BUILD_CONFIG, text: () => json(buildConfig()) },
    { path: CHECK_CONFIG, text: () => json(checkConfig()) },
  ];
}
