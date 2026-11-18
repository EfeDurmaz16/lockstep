/**
 * The answer-key readers and the one entry that runs them over a repository. At most 8 files are read per
 * repository, in reader order (the files that state a hash or a count first). A reader that throws is a
 * failure row, never a manifest: the facts stage writes it as "not compared", never as a fact.
 */
import { RateLimited } from "../../org/github.js";
import { OfflineMiss } from "../../org/store.js";
import { BudgetSpent } from "../../org/types.js";
import type { RepoView } from "../../org/repo-view.js";
import type { GeneratorFingerprint } from "../dialects/fingerprint.js";
import { apimdReader } from "./apimd.js";
import { embeddedSpecReader } from "./embedded-spec.js";
import { fernReferenceReader } from "./fern-reference.js";
import { genLockReader } from "./gen-lock.js";
import { readmeTableReader } from "./readme-table.js";
import { statsReader } from "./stats.js";
import type { Manifest, ManifestFailure, ManifestReader } from "./types.js";
import { versionHeaderReader } from "./version-header.js";

export type { Manifest, ManifestFailure, ManifestKind, ManifestOperation, ManifestReader } from "./types.js";

/** Reader order is read order: hashes and counts, then route lists, then version headers. PR 4 may append rows. */
export const MANIFEST_READERS: readonly ManifestReader[] = [statsReader, genLockReader, fernReferenceReader, apimdReader, embeddedSpecReader, readmeTableReader, versionHeaderReader];

export const MAX_MANIFEST_FILES = 8;
/** One reader may take at most this many of the 8, so a folder of 30 spec files does not crowd out the version headers. */
const MAX_FILES_PER_READER = 4;

/** Errors that mean the run itself must stop (a spent budget, a rate limit, an offline miss), not that one file is unreadable. */
function stopsTheRun(error: unknown): boolean {
  return error instanceof BudgetSpent || error instanceof RateLimited || error instanceof OfflineMiss;
}

export async function readManifests(view: RepoView, generator: GeneratorFingerprint, options: { maxFiles?: number } = {}): Promise<{ manifests: Manifest[]; failed: ManifestFailure[] }> {
  const maxFiles = options.maxFiles ?? MAX_MANIFEST_FILES;
  const entries = await view.list();
  const manifests: Manifest[] = [];
  const failed: ManifestFailure[] = [];
  const seen = new Set<string>();
  let read = 0;
  for (const reader of MANIFEST_READERS) {
    for (const path of reader.applies(generator, entries).slice(0, MAX_FILES_PER_READER)) {
      if (read >= maxFiles) return { manifests, failed };
      const key = `${reader.kind}\0${path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      read += 1;
      try {
        const manifest = await reader.read(view, path);
        if (manifest) manifests.push(manifest);
      } catch (error) {
        if (stopsTheRun(error)) throw error;
        failed.push({ kind: reader.kind, path, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return { manifests, failed };
}
