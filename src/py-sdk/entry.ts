import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The file a Python runner should load for a generated kit: the package entry
 * (`src/<pkg>/__init__.py`) when the kit ships the multi-module package, else
 * the single-file `sdk.py` older kits carry. `check` proves the package, which
 * is what the wheel ships.
 */
export function pythonEntryOf(files: Record<string, string>): string {
  const entry = Object.keys(files)
    .filter((path) => /^src\/.+\/__init__\.py$/.test(path))
    .find((path) => files[path.replace(/__init__\.py$/, "_client.py")] !== undefined);
  return entry ?? "sdk.py";
}

export function pythonEntryPath(dir: string, files: Record<string, string>): string {
  return join(dir, pythonEntryOf(files));
}

/**
 * The same choice made from a kit folder on disk: the package entry when the kit
 * ships `src/<pkg>/__init__.py` beside `_client.py`, else `sdk.py`.
 */
export function pythonEntryInDir(dir: string): string {
  const src = join(dir, "src");
  const pkg = existsSync(src)
    ? readdirSync(src, { withFileTypes: true }).find((entry) => entry.isDirectory() && existsSync(join(src, entry.name, "__init__.py")) && existsSync(join(src, entry.name, "_client.py")))
    : undefined;
  return pkg ? join(src, pkg.name, "__init__.py") : join(dir, "sdk.py");
}
