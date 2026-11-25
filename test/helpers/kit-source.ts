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
