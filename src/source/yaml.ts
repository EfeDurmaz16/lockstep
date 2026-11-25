import { createRequire } from "node:module";
import type * as Yaml from "yaml";

/**
 * The only import of the `yaml` package in `src` outside `routes/`, `adapt/` and
 * `docs-check/` (those three are counted by the PRs that own them). Every other
 * file imports the names it needs from here, so the reader of YAML is one module
 * and swapping or pinning the parser touches one line.
 *
 * The package is loaded the first time YAML is read or written. Loading it costs
 * about 10 ms of every start, and a static import here made every command pay
 * that, a command reading a JSON spec with no project file included. So this
 * module imports the package's types only and each export below calls `yaml()`.
 * test/startup-imports.test.ts holds the rule.
 */
export type { Node } from "yaml";

let loaded: typeof Yaml | undefined;

function yaml(): typeof Yaml {
  return (loaded ??= createRequire(import.meta.url)("yaml") as typeof Yaml);
}

export const parseYaml = ((...args: Parameters<typeof Yaml.parse>) => yaml().parse(...args)) as typeof Yaml.parse;
export const stringifyYaml = ((...args: Parameters<typeof Yaml.stringify>) => yaml().stringify(...args)) as typeof Yaml.stringify;
export const parseDocument = ((...args: Parameters<typeof Yaml.parseDocument>) => yaml().parseDocument(...args)) as typeof Yaml.parseDocument;
export const isMap = ((node: unknown) => yaml().isMap(node)) as typeof Yaml.isMap;
export const isSeq = ((node: unknown) => yaml().isSeq(node)) as typeof Yaml.isSeq;
export const isScalar = ((node: unknown) => yaml().isScalar(node)) as typeof Yaml.isScalar;

/** A new LineCounter (a class of the package, so it is made here and not exported as a value). */
export function lineCounter(): Yaml.LineCounter {
  return new (yaml().LineCounter)();
}
