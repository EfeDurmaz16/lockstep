// Where adapt installs a published SDK, and the one rule that keeps it from deleting a
// customer's files: lockstep only ever removes what it wrote.
//
//   - The default folder, .lockstep/sdks/<ecosystem>/<pkg>, belongs to lockstep. It is
//     cleared before each install so a stale build cannot linger next to the new one.
//   - A folder passed with --sandbox belongs to the user. It is used only when it is empty
//     or carries the marker lockstep wrote after an earlier install, and then only the
//     entries that marker lists are removed. Anything else in it is refused, never wiped.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const SANDBOX_MARKER = ".lockstep-sandbox.json";

export class SandboxRefusedError extends Error {}

interface Marker {
  schema: "lockstep.sandbox/v1";
  /** Top-level entries lockstep's install created; the only ones a later run may remove. */
  entries: string[];
}

function readMarker(dir: string): Marker | undefined {
  const path = join(dir, SANDBOX_MARKER);
  if (!existsSync(path)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Marker>;
    if (raw.schema !== "lockstep.sandbox/v1" || !Array.isArray(raw.entries)) return undefined;
    return { schema: raw.schema, entries: raw.entries.filter((entry): entry is string => typeof entry === "string" && entry !== SANDBOX_MARKER && !entry.includes("/") && !entry.includes("\\") && entry !== "." && entry !== "..") };
  } catch {
    return undefined;
  }
}

/**
 * Make `dir` ready for an install. `owned` is true only for lockstep's own default folder.
 * Throws SandboxRefusedError, before anything is touched, for a user folder that holds files
 * lockstep did not write.
 */
export function prepareSandbox(dir: string, owned: boolean): void {
  const absolute = resolve(dir);
  if (owned) {
    rmSync(absolute, { recursive: true, force: true });
    mkdirSync(absolute, { recursive: true });
    return;
  }
  if (!existsSync(absolute)) {
    mkdirSync(absolute, { recursive: true });
    return;
  }
  const present = readdirSync(absolute);
  if (present.length === 0) return;
  const marker = readMarker(absolute);
  if (!marker) {
    throw new SandboxRefusedError(`--sandbox ${dir}: sandbox is not empty and was not created by lockstep adapt. Pass an empty or new folder; nothing in it was changed.`);
  }
  const ours = new Set(marker.entries);
  const foreign = present.filter((entry) => entry !== SANDBOX_MARKER && !ours.has(entry));
  if (foreign.length) {
    throw new SandboxRefusedError(`--sandbox ${dir}: sandbox holds ${foreign.length} entr${foreign.length === 1 ? "y" : "ies"} lockstep adapt did not write (${foreign.slice(0, 3).join(", ")}). Pass an empty or new folder; nothing in it was changed.`);
  }
  for (const entry of marker.entries) rmSync(join(absolute, entry), { recursive: true, force: true });
  rmSync(join(absolute, SANDBOX_MARKER), { force: true });
}

/** Record what the install wrote, so a later run may replace exactly that and nothing else. */
export function sealSandbox(dir: string): void {
  const absolute = resolve(dir);
  if (!existsSync(absolute)) return;
  const entries = readdirSync(absolute).filter((entry) => entry !== SANDBOX_MARKER);
  const marker: Marker = { schema: "lockstep.sandbox/v1", entries };
  writeFileSync(join(absolute, SANDBOX_MARKER), `${JSON.stringify(marker, null, 2)}\n`);
}
