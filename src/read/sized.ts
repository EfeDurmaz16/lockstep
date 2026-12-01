// A read in process for a small source, in the reader's worker for anything else (PR 9 fix-review, the docs-check
// speed rule). A worker exists to put a deadline and a heap cap around a read that may run away; a source of a few
// small files cannot, and starting a worker (a fresh isolate that loads the reader and TypeScript again) costs more
// than the read itself: docs-check on the v1 fixture spent about 150 ms in three worker starts.
import { readSdk, type ReadResult } from "./index.js";
import { listSourceFiles } from "./files.js";
import { readSdkIsolated, warmReader, type IsolatedReadOptions } from "./isolate.js";

/** At or under both limits a source is read in process. */
export const IN_PROCESS_MAX_FILES = 40;
export const IN_PROCESS_MAX_BYTES = 256 * 1024;

/**
 * Answers of smallSource by root and languages, for a few seconds: docs-check asks before it loads the spec (to
 * warm a worker or start python3) and again when it reads. The answer only picks where a read runs (in process or
 * in the worker), never what it reads, so a folder that changes meanwhile cannot change a result.
 */
const answers = new Map<string, { at: number; small: boolean }>();
const ANSWER_TTL_MS = 10_000;

/** True when the source's files fit the in-process limits. */
export function smallSource(root: string, languages?: IsolatedReadOptions["languages"]): boolean {
  const key = `${root}\0${languages?.join(",") ?? ""}`;
  const known = answers.get(key);
  if (known && Date.now() - known.at <= ANSWER_TTL_MS) return known.small;
  const small = measure(root, languages);
  answers.set(key, { at: Date.now(), small });
  return small;
}

function measure(root: string, languages?: IsolatedReadOptions["languages"]): boolean {
  try {
    const listed = listSourceFiles(root, languages ? { languages } : {});
    const bytes = listed.files.reduce((sum, file) => sum + file.bytes, 0);
    return listed.files.length <= IN_PROCESS_MAX_FILES && bytes <= IN_PROCESS_MAX_BYTES;
  } catch {
    return false;
  }
}

/** readSdk in process for a small source, readSdkIsolated otherwise (same options, same result shape). */
export async function readSdkSized(root: string, options: IsolatedReadOptions = {}): Promise<ReadResult> {
  if (!smallSource(root, options.languages)) return readSdkIsolated(root, options);
  const { deadlineMs: _deadline, maxHeapMb: _heap, ...read } = options;
  return readSdk(root, read);
}

/** Warms a reader worker only when one of the roots is too large to read in process. */
export function warmReaderFor(roots: ReadonlyArray<{ root: string; languages?: IsolatedReadOptions["languages"] }>): void {
  if (roots.some(({ root, languages }) => !smallSource(root, languages))) warmReader();
}
