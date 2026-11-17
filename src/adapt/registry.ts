// The one place audit and trust find reviewed mappings. `lockstep adapt` writes them into the
// project (.lockstep/registry.json); the copy inside the installed Lockstep package holds the
// mappings reviewed upstream. Both are read, entries are keyed by language:package@version, and
// the project's entry wins for the same key. Before, audit read the project file instead of the
// package copy and trust read only the package copy, so each lost one half.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type AdaptRegistry, defaultRegistryPath, loadRegistry } from "../adapt.js";

export function projectRegistryFile(projectRoot: string): string {
  return join(projectRoot, ".lockstep", "registry.json");
}

export function loadReviewedRegistry(projectRoot: string | undefined, packageRegistry: string = defaultRegistryPath()): AdaptRegistry {
  const base = loadRegistry(packageRegistry);
  const local = projectRoot ? projectRegistryFile(projectRoot) : undefined;
  if (!local || !existsSync(local)) return base;
  const project = loadRegistry(local);
  return { ...base, updated: project.updated || base.updated, packages: { ...base.packages, ...project.packages } };
}
