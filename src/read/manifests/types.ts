/**
 * Answer keys: files a generated SDK ships that list its endpoints or name the spec it was built from
 * (.stats.yml, api.md, gen.lock, an embedded spec, a README endpoint table, reference.md, a version
 * header). Types only; the readers and MANIFEST_READERS live next to this file (design-pr2.md 4.5).
 *
 * PR 4 reads these through an adapter and may add readers. Changing the Manifest shape needs a note in
 * the stage report.
 */
import type { RepoView } from "../../org/repo-view.js";
import type { TreeEntry } from "../../org/types.js";
import type { GeneratorFingerprint } from "../dialects/fingerprint.js";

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
  /** Lines the values were read from, for evidence. */
  at: Record<string, number>;
}

export interface ManifestReader {
  kind: ManifestKind;
  /** The paths in the tree this reader would read for this generator. */
  applies(generator: GeneratorFingerprint, entries: readonly TreeEntry[]): string[];
  read(view: RepoView, path: string): Promise<Manifest | undefined>;
}
