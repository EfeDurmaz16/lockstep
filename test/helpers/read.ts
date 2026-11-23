// Read a few source files written into a fresh temp folder with the one reader (readSdk), the old
// extractors off for every language that has a syntax frontend. Tests of a reading rule use this
// instead of building their own pipeline. Java, PHP, Ruby and C# are read by their tree-sitter
// frontends here (the TEMPORARY ReadOptions.syntaxFrontends lever) while src/lang.ts still sends them to
// the old extractors; a test of the old extractors passes `syntaxFrontends: []`.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { LanguageId } from "../../src/lang.js";
import { readSdk, type ReadOptions } from "../../src/read/index.js";
import { toRouteExtraction } from "../../src/read/legacy/routes-view.js";
import { judgedRequests, type RequestFact, type SdkModel } from "../../src/read/model.js";
import type { RouteExtraction } from "../../src/routes/types.js";

/** Relative path to file text. A path may name folders ("pkg/client.go"); they are created. */
export type SnippetFiles = Readonly<Record<string, string>>;

/** The languages landing B moves onto the tree-sitter frontend, read by it in snippets before src/lang.ts says so. */
const LANDING_B: readonly LanguageId[] = ["java", "php", "ruby", "csharp"];

/** The model of the files, read in their own temp folder, which is removed afterwards. */
export async function readSnippetModel(language: LanguageId | readonly LanguageId[], files: SnippetFiles, options: ReadOptions = {}): Promise<SdkModel> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-snippet-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const file = join(dir, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    const languages = typeof language === "string" ? [language] : [...language];
    const syntaxFrontends = languages.filter((id) => LANDING_B.includes(id));
    return (await readSdk(dir, { languages, legacy: "off", ...(syntaxFrontends.length ? { syntaxFrontends } : {}), ...options })).model;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Run `use` on a copy of a fixture folder in a fresh temp dir, with every `.ts.txt` file written as `.ts`.
 * TypeScript copied from a public SDK imports packages this repository does not have, so it is stored as
 * `.ts.txt`, which the repository typecheck skips. The copy is removed afterwards.
 */
export function withFixtureCopy<T>(dir: string, use: (copy: string) => T): T {
  const copy = mkdtempSync(join(tmpdir(), "lockstep-fixture-"));
  let async = false;
  try {
    cpSync(dir, copy, { recursive: true });
    for (const entry of readdirSync(copy, { recursive: true, encoding: "utf8" })) if (entry.endsWith(".ts.txt")) renameSync(join(copy, entry), join(copy, entry.slice(0, -4)));
    const result = use(copy);
    if (result instanceof Promise) {
      async = true;
      return result.finally(() => rmSync(copy, { recursive: true, force: true })) as T;
    }
    return result;
  } finally {
    if (!async) rmSync(copy, { recursive: true, force: true });
  }
}

/** The request facts of the files that count (no field guessed from a name). */
export async function readSnippet(language: LanguageId | readonly LanguageId[], files: SnippetFiles, options: ReadOptions = {}): Promise<RequestFact[]> {
  return judgedRequests(await readSnippetModel(language, files, options));
}

/** The routes view (lockstep routes, fleet, recover) of the files, read the same way. */
export async function readSnippetRoutes(language: LanguageId | readonly LanguageId[], files: SnippetFiles, options: ReadOptions = {}): Promise<RouteExtraction> {
  return toRouteExtraction(await readSnippetModel(language, files, options));
}

/** Every file of a fixture folder by its relative path, so a folder is read (or edited) like a snippet. */
export function fixtureFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const name of readdirSync(at).sort()) {
      const full = join(at, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(dir, full).split(sep).join("/")] = readFileSync(full, "utf8");
    }
  };
  walk(dir);
  return out;
}

/**
 * A copy of a fixture folder with some files rewritten (relative path to a text edit), alive until `remove` is
 * called. An edit that changes nothing throws, so a test notices when the fixture it rewrites has moved on.
 */
export function editedFixture(dir: string, edits: Readonly<Record<string, (text: string) => string>>): { dir: string; remove: () => void } {
  const copy = mkdtempSync(join(tmpdir(), "lockstep-fixture-"));
  cpSync(dir, copy, { recursive: true });
  for (const [rel, edit] of Object.entries(edits)) {
    const file = join(copy, rel);
    const text = readFileSync(file, "utf8");
    const next = edit(text);
    if (next === text) throw new Error(`${join(dir, rel)} changed: its edit in test/helpers/read.ts no longer applies`);
    writeFileSync(file, next);
  }
  return { dir: copy, remove: () => rmSync(copy, { recursive: true, force: true }) };
}

const FLEET = resolve("test/fixtures/fleet");

/**
 * test/fixtures/fleet/node/lib/client.ts with its transport typed the way jotform-api-nodejs types it
 * (`inner: AxiosInstance`, lib/client.ts:13 at 2d5f2354). The fixture's `inner: any` leaves every verb only the
 * name of a method called on an unknown object, which the reader never takes for a request (design decision 2):
 * test/routes.test.ts reads it both ways. Two lines are added above the class; user.ts and form.ts are unchanged.
 */
export function typedNodeClient(text = readFileSync(join(FLEET, "node/lib/client.ts"), "utf8")): string {
  return text.replace("export class Client {\n  constructor(private inner: any) {}", 'import type { AxiosInstance } from "axios";\n\nexport class Client {\n  constructor(private inner: AxiosInstance) {}');
}

/** A copy of test/fixtures/fleet whose node client is typedNodeClient(), for the tests that read the six SDKs as a whole (fleet, recover). */
export function typedFleetFixtures(): { dir: string; remove: () => void } {
  return editedFixture(FLEET, { "node/lib/client.ts": typedNodeClient });
}

/**
 * A copy of test/fixtures/read/claims/fleet whose notes-js and witnessed-js keep their transport as
 * `this.http = axios.create()` instead of an untyped constructor argument. An untyped `this.http.get("/notes")`
 * only names its verb, which the reader never takes for a request, so those two SDKs as committed are not judged.
 */
export function typedClaimsFleetFixtures(): { dir: string; remove: () => void } {
  const typed = (text: string): string => `const axios = require("axios");\n${text.replace("    this.http = http;", "    this.http = axios.create();")}`;
  return editedFixture(resolve("test/fixtures/read/claims/fleet"), { "notes-js/index.js": typed, "witnessed-js/index.js": typed });
}
