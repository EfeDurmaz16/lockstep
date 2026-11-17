// Everything adapt writes lives in the customer's project, never inside the installed
// Lockstep package: a reinstall must not lose a reviewed mapping, and CI must see it.
//
//   .lockstep/registry.json            reviewed mappings, keyed by language, package, version
//   .lockstep/adapt/<id>.md and .json  the mapping table for review
//   .lockstep/sdks/<ecosystem>/<pkg>/  the SDK install the adapter imports (git-ignored)
//   adapters/<id>.ts or .py            the adapter audit runs
//   lockstep.yaml clients[]            the audit entry for the adapter
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import { upsertRegistry, type AdaptPackageEntry } from "../adapt.js";
import type { CoverageReport, OperationMapping, SdkSurface } from "./types.js";

export { projectRegistryFile as projectRegistryPath } from "./registry.js";

export function sdkInstallDir(projectRoot: string, ecosystem: "npm" | "pypi", pkg: string): string {
  return join(projectRoot, ".lockstep", "sdks", ecosystem, pkg.replace(/^@/, "").replace(/[^A-Za-z0-9._-]+/g, "__"));
}

/** Keep SDK installs out of git; keep the registry and reports in. */
export function ensureLockstepIgnore(projectRoot: string): void {
  const dir = join(projectRoot, ".lockstep");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, ".gitignore");
  const want = "sdks/\n";
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (!current.split("\n").includes("sdks/")) writeFileSync(path, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${want}`);
}

export function clientId(surface: Pick<SdkSurface, "package" | "language">): string {
  const base = surface.package.replace(/^@/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return base.endsWith(`-${surface.language}`) ? base : `${base}-${surface.language}`;
}

export function writeRegistryEntry(path: string, surface: SdkSurface, mappings: OperationMapping[]): string {
  const entry: AdaptPackageEntry = { package: surface.package, language: surface.language, ...(surface.version ? { version: surface.version } : {}), mappings };
  // A new run replaces the entry for this exact package and version: merging would keep rows a newer reading dropped.
  upsertRegistry(path, entry, false);
  return path;
}

export function writeReport(projectRoot: string, surface: SdkSurface, coverage: CoverageReport, mappings: OperationMapping[], markdown: string): string[] {
  const dir = join(projectRoot, ".lockstep", "adapt");
  mkdirSync(dir, { recursive: true });
  const id = clientId(surface);
  const md = join(dir, `${id}.md`);
  const json = join(dir, `${id}.json`);
  writeFileSync(md, markdown);
  writeFileSync(json, `${JSON.stringify({ schema: "lockstep.adapt/v2", coverage, notes: surface.notes, mappings }, null, 2)}\n`);
  return [md, json];
}

export interface ClientEntry {
  id: string;
  label: string;
  language: "ts" | "py";
  path: string;
  className: string;
  kind: "published";
  package: string;
  version?: string;
  /**
   * Where the Python runner finds the SDK. `installedFrom` says the folder is an exact PyPI
   * release adapt installed, so audit can bind it to the reviewed mapping for that version.
   */
  provenance?: { ecosystem: "local"; artifact: string; installedFrom?: "pypi" };
  /**
   * Where adapt installed the SDK from, so `lockstep adapt --restore` can reinstall exactly this
   * version into the git-ignored folder on a fresh checkout (CI) without remapping.
   */
  source?: { ecosystem: "npm" | "pypi"; install: string };
}

function rel(from: string, to: string): string {
  const out = relative(from, to).split(sep).join("/");
  // ".lockstep/sdks" starts with a dot and is still not relative-looking to a YAML reader.
  return out === ".." || out.startsWith("../") ? out : `./${out}`;
}

export function clientEntry(configDir: string, surface: SdkSurface, adapterPath: string, className: string, installDir?: string): ClientEntry {
  return {
    id: clientId(surface),
    label: `${surface.package} ${surface.ecosystem}${surface.version ? ` ${surface.version}` : ""} (published, adapted)`,
    language: surface.language,
    path: rel(configDir, adapterPath),
    className,
    kind: "published",
    package: surface.package,
    ...(surface.version ? { version: surface.version } : {}),
    // Published Python runs isolated and needs to know where its dependencies are.
    ...(surface.language === "py" && surface.pythonPath
      ? { provenance: { ecosystem: "local" as const, artifact: rel(configDir, surface.pythonPath), ...(surface.ecosystem === "pypi" ? { installedFrom: "pypi" as const } : {}) } }
      : {}),
    ...(surface.ecosystem !== "local" && installDir ? { source: { ecosystem: surface.ecosystem, install: rel(configDir, installDir) } } : {}),
  };
}

/**
 * Add or replace the clients[] entry with the same id, editing the YAML sequence in place: only
 * that one item is rewritten, so comments on other clients (a pinned version a security review
 * asked for, a hand-written adapter) and everywhere else in the file survive.
 */
export function upsertClientEntry(configPath: string, entry: ClientEntry): "added" | "updated" {
  const doc = parseDocument(readFileSync(configPath, "utf8"));
  const clients = doc.get("clients", true);
  const node = doc.createNode(entry);
  if (!isSeq(clients)) {
    doc.set("clients", doc.createNode([entry]));
    writeFileSync(configPath, String(doc));
    return "added";
  }
  const index = clients.items.findIndex((item) => isMap(item) && item.get("id") === entry.id);
  if (index >= 0) {
    // Keep a comment written above the old item on the new one.
    const old = clients.items[index] as { commentBefore?: string | null };
    if (old.commentBefore) (node as { commentBefore?: string | null }).commentBefore = old.commentBefore;
    clients.items[index] = node;
  } else {
    clients.items.push(node);
  }
  writeFileSync(configPath, String(doc));
  return index >= 0 ? "updated" : "added";
}

export function writeAdapter(path: string, source: string): string {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, source);
  return path;
}
