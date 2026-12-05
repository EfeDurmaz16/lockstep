/**
 * The examples a kit ships (design-pr7 4.9): examples/catalog.yaml, one entry per call with its values, and the
 * tested program text per surface under examples/. They replaced the legacy kitCalls seeds (src/legacy-emit/docs.ts)
 * at stage x1-switch-cut.
 */
import { parseCatalog } from "../../src/examples/catalog.js";
import type { ExampleEntry } from "../../src/examples/types.js";

/** The catalog entries of a kit's files. */
export function catalogEntries(files: Readonly<Record<string, string>>): ExampleEntry[] {
  const parsed = parseCatalog(files["examples/catalog.yaml"] ?? "");
  if ("problem" in parsed) throw new Error(parsed.problem);
  return parsed.catalog.entries;
}

/** Every example program and command file of a kit (examples/** except the catalog), path to text. */
export function examplePrograms(files: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith("examples/") && path !== "examples/catalog.yaml"));
}
