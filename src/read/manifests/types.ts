/**
 * Answer keys: files a generated SDK ships that list its endpoints or name the spec it was built from
 * (.stats.yml, api.md, gen.lock, an embedded spec, a README endpoint table, reference.md, a version
 * header). The types, plus the few line helpers every reader shares; the readers and MANIFEST_READERS
 * live next to this file (design-pr2.md 4.5).
 *
 * PR 4 reads these through an adapter and may add readers. Changing the Manifest shape needs a note in
 * the stage report.
 */
import { parse as parseYaml } from "yaml";
import type { RepoView } from "../../org/repo-view.js";
import type { TreeEntry } from "../../org/types.js";
import type { GeneratorFingerprint, GeneratorId } from "../dialects/fingerprint.js";

export type ManifestKind = "stats" | "apimd" | "gen-lock" | "embedded-spec" | "readme-table" | "fern-reference" | "version-header";

export interface ManifestOperation {
  verb: string;
  path: string;
  operationId?: string;
  line?: number;
}

export interface Manifest {
  kind: ManifestKind;
  /** Path in the repo. */
  file: string;
  /** RepoView.link(file). */
  link: string;
  operations?: ManifestOperation[];
  /** A count the file states, when it lists no operations. */
  endpointCount?: number;
  /** openapi_spec_hash, docChecksum, specHash, descriptionHash. */
  specHash?: string;
  specUrl?: string;
  /** info.version of the spec the SDK was built from. */
  specVersion?: string;
  /** The API version the SDK targets, when it is a dated or numbered API version. */
  apiVersion?: string;
  generatorVersion?: string;
  /**
   * The API the values belong to, when one repository ships several (the title above "The version of the OpenAPI
   * document": "Adyen Checkout API"). Versions compare only inside one scope. Added by stage O2; additive.
   */
  scope?: string;
  /** Lines the values were read from, for evidence. */
  at: Record<string, number>;
}

export interface ManifestReader {
  kind: ManifestKind;
  /** The paths in the tree this reader would read for this generator. */
  applies(generator: GeneratorFingerprint, entries: readonly TreeEntry[]): string[];
  read(view: RepoView, path: string): Promise<Manifest | undefined>;
}

/** A reader that threw or a file it could not read. Never a fact; the facts stage writes it as "not compared". */
export interface ManifestFailure {
  kind: ManifestKind;
  path: string;
  error: string;
}

export { inForeignDir, readCapped } from "../../org/repo-view.js";

/**
 * True when detectGenerator already read this generator's version from its marker file (.openapi-generator/VERSION,
 * .fern/metadata.json). A reader then skips a file it would read only for that version, so the file is read once
 * and does not take one of the 8 reads.
 */
export function versionKnown(generator: GeneratorFingerprint, id: GeneratorId): boolean {
  return generator.generator === id && generator.version !== undefined;
}

/** The last segment of a path. */
export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** 1-based line number of a character offset. */
export function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) line += 1;
  return line;
}

/**
 * A YAML scalar as written after "key:": a quoted string is unquoted by the yaml package, a plain one is kept as
 * written ("1.0" stays "1.0", not 1). A block or flow value ("|", "[", "{") gives undefined.
 */
export function yamlScalar(raw: string): string | undefined {
  const text = raw.trim();
  if (!text || /^[|>[{&*!]/.test(text) || text.startsWith("#")) return undefined;
  if (/^["']/.test(text)) {
    const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/.exec(text)?.[1];
    if (!quoted) return undefined;
    try {
      const value: unknown = parseYaml(quoted);
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  const plain = text.replace(/\s+#.*$/, "").trim();
  return plain || undefined;
}

/** Every "key: value" line of a YAML file, at any depth, with its line number; the first line wins per key. */
export function yamlKeyLines(text: string): Map<string, { value: string; line: number; indent: number }> {
  const out = new Map<string, { value: string; line: number; indent: number }>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*)(?:-\s+)?["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*:\s*(.*)$/.exec(lines[i]!);
    if (!match || out.has(match[2]!)) continue;
    const value = yamlScalar(match[3]!);
    if (value !== undefined) out.set(match[2]!, { value, line: i + 1, indent: match[1]!.length });
  }
  return out;
}
