/** One packed tarball as `npm pack --json` reports it. */
export interface NpmPackResult {
  filename: string;
  files: string[];
  size?: number;
  unpackedSize?: number;
  integrity?: string;
}

/** Parse `npm pack --json`. npm 11 prints an array with one entry per
 * package; npm 12 prints an object keyed by package name. Both are accepted.
 *
 * Lifecycle output can come first and can itself contain [ or {. npm prints
 * the JSON last, with its opening bracket at the start of a line, so every
 * line that starts with [ or { is a candidate, tried from the last one back;
 * the first that parses to one package entry wins. */
export function parseNpmPackJson(stdout: string): NpmPackResult {
  const starts = [...stdout.matchAll(/^[[{]/gm)].map((match) => match.index);
  if (!starts.length) throw new Error("npm pack did not return JSON");
  let lastError: unknown;
  for (const start of starts.reverse()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout.slice(start));
    } catch (error) {
      lastError = error;
      continue;
    }
    try {
      return packEntry(parsed);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("npm pack did not return JSON");
}

function packEntry(parsed: unknown): NpmPackResult {
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? Object.values(parsed as Record<string, unknown>)
      : [];
  if (entries.length !== 1) throw new Error(`npm pack JSON describes ${entries.length} packages, expected 1`);
  const first = entries[0] as { filename?: unknown; files?: Array<{ path?: unknown }>; size?: unknown; unpackedSize?: unknown; integrity?: unknown };
  if (!first || typeof first.filename !== "string" || !Array.isArray(first.files)) {
    throw new Error("npm pack JSON is missing filename or files");
  }
  const files = first.files.map((file) => file.path).filter((path): path is string => typeof path === "string");
  if (files.length !== first.files.length) throw new Error("npm pack JSON contains an invalid file path");
  return {
    filename: first.filename,
    files,
    ...(typeof first.size === "number" ? { size: first.size } : {}),
    ...(typeof first.unpackedSize === "number" ? { unpackedSize: first.unpackedSize } : {}),
    ...(typeof first.integrity === "string" ? { integrity: first.integrity } : {}),
  };
}
