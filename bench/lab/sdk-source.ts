// The SDK source of a generated kit as one text, in reading order, for lab readers that excerpt or scan source.
// Moved here when the lab's compat module was retired (design-pr7 7.3). These are the lab's own readers;
// test/helpers/kit-source.ts keeps the test variants, which leave the vendored runtime out.

const TS_ORDER = ["sdk/client.ts", "sdk/resources/", "sdk/models/", "sdk/core/errors.ts", "sdk/"];

function rank(path: string, order: readonly string[]): number {
  const at = order.findIndex((prefix) => (prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix));
  return at < 0 ? order.length : at;
}

/**
 * The TypeScript SDK of a kit as one text, for lab readers that excerpt or scan source (a blind-panel
 * excerpt, an incident rule). Since PR 6 `sdk.ts` is a one-line re-export of the `sdk/` module tree; this
 * joins that tree in reading order (client, resources, models, errors, the rest of the runtime). A kit
 * with no `sdk/` tree gives its `sdk.ts` back.
 */
export function tsSdkSource(files: Readonly<Record<string, string>>): string {
  const tree = Object.keys(files).filter((path) => path.startsWith("sdk/") && path.endsWith(".ts") && !path.endsWith(".d.ts"));
  if (tree.length === 0) return files["sdk.ts"] ?? "";
  tree.sort((left, right) => rank(left, TS_ORDER) - rank(right, TS_ORDER) || left.localeCompare(right));
  return tree.map((path) => files[path]!).join("\n");
}

/**
 * The Python SDK of a kit as one text, like tsSdkSource: the package under `src/<name>/` with the client
 * and resources first and the vendored runtime last. A kit with no package tree gives its `sdk.py` back.
 */
export function pySdkSource(files: Readonly<Record<string, string>>): string {
  const tree = Object.keys(files).filter((path) => /^src\/[^/]+\/.+\.py$/.test(path));
  if (tree.length === 0) return files["sdk.py"] ?? "";
  const order = (path: string): number => {
    const inner = path.split("/").slice(2).join("/");
    if (inner === "_client.py") return 0;
    if (inner.startsWith("resources/")) return 1;
    if (inner.startsWith("types/")) return 2;
    if (inner.startsWith("_runtime/_errors")) return 3;
    if (inner.startsWith("_runtime/")) return 5;
    return 4;
  };
  tree.sort((left, right) => order(left) - order(right) || left.localeCompare(right));
  return tree.map((path) => files[path]!).join("\n");
}
