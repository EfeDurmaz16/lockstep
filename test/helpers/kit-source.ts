/**
 * The generated SDK source a text assertion reads, now that each SDK is a module tree (design-pr6 1.3): every
 * kit file of that language's own code, the vendored runtime left out, in path order.
 */
export function tsSdkSource(files: Readonly<Record<string, string>>): string {
  return Object.keys(files)
    .filter((path) => path.startsWith("sdk/") && path.endsWith(".ts") && !path.startsWith("sdk/core/"))
    .sort()
    .map((path) => files[path])
    .join("\n");
}

/** The generated Python package's own modules under src/<import>/, the vendored _runtime left out. */
export function pySdkSource(files: Readonly<Record<string, string>>): string {
  return Object.keys(files)
    .filter((path) => path.startsWith("src/") && path.endsWith(".py") && !path.includes("/_runtime/"))
    .sort()
    .map((path) => files[path])
    .join("\n");
}

/** The generated Go root package's own files, the vendored runtime and the tests left out. */
export function goSdkSource(files: Readonly<Record<string, string>>): string {
  return Object.keys(files)
    .filter((path) => path.startsWith("go/") && path.endsWith(".go") && !path.startsWith("go/internal/") && !path.startsWith("go/otel/") && !path.endsWith("_test.go"))
    .sort()
    .map((path) => files[path])
    .join("\n");
}

/** One row of the code-mode catalog mcp.ts exports, as the search tool's `spec` receives it. */
export interface McpCatalogEntry {
  resource: string;
  verb: string;
  operation: string;
  operationId: string;
  method: string;
  path: string;
  summary: string;
  pathParams: string[];
  queryParams: string[];
  body: string[];
  binaryUpload: boolean;
}

/** The code-mode catalog mcp.ts exports, parsed, so an assertion reads entries and not their JSON layout. */
export function readMcpCatalog(source: string): McpCatalogEntry[] {
  const match = /export const catalog = (\[[\s\S]*?\]) as const;/.exec(source);
  if (!match) throw new Error("mcp.ts exports no code-mode catalog");
  return JSON.parse(match[1]!) as McpCatalogEntry[];
}
