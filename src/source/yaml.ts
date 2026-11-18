/**
 * The only import of the `yaml` package in `src` outside `routes/`, `adapt/` and
 * `docs-check/` (those three are counted by the PRs that own them). Every other
 * file imports the names it needs from here, so the reader of YAML is one module
 * and swapping or pinning the parser touches one line.
 */
export { parse as parseYaml, stringify as stringifyYaml, parseDocument, LineCounter, isMap, isSeq, isScalar } from "yaml";
export type { Node } from "yaml";
