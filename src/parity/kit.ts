/**
 * What a parity run reads from a kit folder: the example catalog, the surface manifest and PR 5's contract of the
 * kit's own spec. Nothing here runs anything. A kit whose catalog was made from another graph than its spec is
 * refused: its examples would be judged against a contract they were not written for.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openContract } from "../contract/doc.js";
import type { Contract } from "../contract/types.js";
import { CATALOG_FILE, parseCatalog } from "../examples/catalog.js";
import { indexSnippets } from "../examples/snippets.js";
import type { ExampleCatalog, ExampleEntry, ExampleLang } from "../examples/types.js";
import { graphDigest } from "../graph/hash.js";
import { PROJECT_FILE } from "../kit/inputs.js";
import { loadProjectFile, projectLoadOptions } from "../project.js";
import { readSurfaceManifest, type SurfaceManifestV2 } from "../surface/manifest.js";

/** A parity run that cannot start: the CLI prints the message and exits 2. */
export class ParityCannotRun extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParityCannotRun";
  }
}

export interface ParityKit {
  readonly kitDir: string;
  readonly catalog: ExampleCatalog;
  readonly manifest: SurfaceManifestV2;
  readonly contract: Contract;
  /** The contract's first base path without a trailing slash: the session URL is the server URL plus this. */
  readonly basePath: string;
  /** The tagged text of one example in one language, read from the file the catalog names. */
  snippet(entry: ExampleEntry, lang: ExampleLang): string | undefined;
}

/** examples/catalog.yaml as the catalog; a text Lockstep did not write cannot run. */
export function readCatalog(text: string, file = CATALOG_FILE): ExampleCatalog {
  const read = parseCatalog(text, file);
  if ("problem" in read) throw new ParityCannotRun(read.problem);
  return read.catalog;
}

export function openParityKit(kitDir: string): ParityKit {
  const dir = resolve(kitDir);
  const catalogPath = join(dir, CATALOG_FILE);
  if (!existsSync(catalogPath)) throw new ParityCannotRun(`${dir} has no ${CATALOG_FILE}: generate the kit with the contract docs renderer first`);
  const catalog = readCatalog(readFileSync(catalogPath, "utf8"));
  let manifest: SurfaceManifestV2;
  try {
    manifest = readSurfaceManifest(dir).manifest;
  } catch (error) {
    throw new ParityCannotRun(`${dir} has no readable surface manifest: ${error instanceof Error ? error.message : String(error)}`);
  }
  const projectPath = join(dir, PROJECT_FILE);
  if (!existsSync(projectPath)) throw new ParityCannotRun(`${dir} has no ${PROJECT_FILE} naming its spec`);
  const project = loadProjectFile(projectPath);
  if (!project.spec || /^https?:\/\//i.test(project.spec)) throw new ParityCannotRun(`${projectPath} names no spec file in the kit (api.spec)`);
  let contract: Contract;
  try {
    contract = openContract(project.spec, projectLoadOptions(project));
  } catch (error) {
    throw new ParityCannotRun(`the kit's spec does not open as a contract: ${error instanceof Error ? error.message : String(error)}`);
  }
  const graph = graphDigest(contract.graph);
  if (catalog.graph !== graph) throw new ParityCannotRun(`${CATALOG_FILE} is of graph ${catalog.graph}, the kit's spec of ${graph}: regenerate the kit`);
  return {
    kitDir: dir,
    catalog,
    manifest,
    contract,
    basePath: (contract.basePaths[0] ?? "").replace(/\/+$/, ""),
    snippet: snippetReader(dir),
  };
}

/** The tagged text of an example, read from the program the catalog names. A program holds every example of one docs page: each file is read and indexed once. */
export function snippetReader(kitDir: string): ParityKit["snippet"] {
  const files = new Map<string, Map<string, string>>();
  const regions = (path: string): Map<string, string> => {
    let found = files.get(path);
    if (!found) {
      const full = join(kitDir, path);
      files.set(path, (found = existsSync(full) ? indexSnippets(readFileSync(full, "utf8")) : new Map()));
    }
    return found;
  };
  return (entry, lang) => {
    const file = entry.files[lang];
    return file ? regions(file.path).get(file.tag) : undefined;
  };
}
