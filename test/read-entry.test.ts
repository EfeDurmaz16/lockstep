// The declared entry of a package (src/read/graph/entry.ts): what a consumer imports and how it
// builds the client, from the package's .d.ts entry (package.json types and exports map) and, with no
// declarations, from the lowered source alone. TypeScript fixtures are synthetic, under test/fixtures/read/ts;
// the Python ones are excerpts of pinned repositories under test/fixtures/read/python.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProgramFacts } from "../src/read/facts.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import { lowerTypeScript } from "../src/read/frontends/ts.js";
import { ctorArgOf, declarationPathsForPackage, declaredSurface, entryOf, hasDeclarations, packageTypesEntry } from "../src/read/graph/entry.js";

const FIXTURES = resolve("test/fixtures/read/ts");
const entryFixture = (name: string): string => join(FIXTURES, "entry", name);

function facts(root: string): ProgramFacts {
  return lowerTypeScript(listSourceFiles(root).files);
}

describe("declaredSurface: the package's .d.ts entry", () => {
  it("reads the types field: call paths, the root export, an options constructor and its keywords", () => {
    const root = entryFixture("types-field");
    expect(packageTypesEntry(root)).toBe(join(root, "lib/index.d.ts"));
    const declared = declaredSurface(root, "ts")!;
    expect(declared.root).toBe("Acme");
    expect([...declared.exports].sort()).toEqual(["Acme", "ClientOptions", "default"]);
    // `get` on the root is transport plumbing and _secret is private; the resource methods remain.
    expect(declared.callPaths).toEqual(["widgets.list", "widgets.create"]);
    expect(declared.ctor).toEqual([{ kind: "options", keys: { token: "apiKey", baseUrl: "baseURL", headers: "defaultHeaders" } }]);
    expect(declared.keywords).toEqual({ token: "apiKey", baseUrl: "baseURL" });
    expect(declaredSurface(root, "js")).toEqual(declared);
  });

  it("reads the exports map before the conventional index.d.ts, and positional constructor arguments", () => {
    const root = entryFixture("exports-map");
    expect(packageTypesEntry(root)).toBe(join(root, "lib/types/index.d.ts"));
    const declared = declaredSurface(root, "ts")!;
    expect(declared.root).toBe("Positional");
    expect(declared.callPaths).toEqual(["users.list", "users.get"]);
    // The widest of the two constructor signatures.
    expect(declared.ctor).toEqual([{ kind: "token" }, { kind: "baseUrl" }]);
    expect(declared.keywords).toBeUndefined();
    expect(declarationPathsForPackage(root)).toEqual(["users.list", "users.get"]);
  });

  it("has no declared surface for a package with no .d.ts, a missing folder, or a language with no reader", () => {
    expect(hasDeclarations(entryFixture("functions"))).toBe(false);
    expect(declaredSurface(entryFixture("functions"), "ts")).toBeUndefined();
    expect(declaredSurface(join(FIXTURES, "does-not-exist"), "ts")).toBeUndefined();
    // Python's reader is added by its own stage; until then the language has none.
    expect(declaredSurface(entryFixture("types-field"), "python")).toBeUndefined();
    expect(declaredSurface(entryFixture("types-field"), "go")).toBeUndefined();
  });

  it("never reads a declaration outside the package: a types path out of the tree, an import out of it, or a link", () => {
    const top = mkdtempSync(join(tmpdir(), "lockstep-entry-out-"));
    try {
      const outside = join(top, "outside");
      mkdirSync(outside);
      writeFileSync(join(outside, "secret.d.ts"), "export declare class OutsideSecretClient { constructor(options: { apiKey: string }); things: { list(): Promise<unknown> }; }\n");
      // 1. package.json types points out of the package.
      const escape = join(top, "escape");
      mkdirSync(escape);
      writeFileSync(join(escape, "package.json"), JSON.stringify({ name: "escape", types: "../outside/secret.d.ts" }));
      expect(packageTypesEntry(escape)).toBeUndefined();
      expect(declaredSurface(escape, "ts")).toBeUndefined();
      // 2. the entry is inside, but re-exports a class from outside: the import is not served.
      const reexport = join(top, "reexport");
      mkdirSync(reexport);
      writeFileSync(join(reexport, "package.json"), JSON.stringify({ name: "reexport", types: "index.d.ts" }));
      writeFileSync(join(reexport, "index.d.ts"), 'export { OutsideSecretClient } from "../outside/secret";\n');
      expect(packageTypesEntry(reexport)).toBe(join(reexport, "index.d.ts"));
      expect(declaredSurface(reexport, "ts")?.root).toBeUndefined();
      expect(declaredSurface(reexport, "ts")?.callPaths ?? []).toEqual([]);
      // 3. a link inside the package to the outside file is neither an entry nor walked.
      const linked = join(top, "linked");
      mkdirSync(linked);
      writeFileSync(join(linked, "package.json"), JSON.stringify({ name: "linked", types: "index.d.ts" }));
      symlinkSync(join(outside, "secret.d.ts"), join(linked, "index.d.ts"));
      symlinkSync(outside, join(linked, "types"));
      expect(packageTypesEntry(linked)).toBeUndefined();
      expect(hasDeclarations(linked)).toBe(false);
      expect(declaredSurface(linked, "ts")).toBeUndefined();
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });

  it("falls back to every .d.ts in the package when the entry declares no client", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-entry-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "loose", types: "index.d.ts" }));
      writeFileSync(join(dir, "index.d.ts"), "export declare const version: string;\n");
      writeFileSync(join(dir, "Customers.d.ts"), "export declare class Customers { retrieve(id: string): Promise<unknown>; list(): Promise<unknown>; }\n");
      const declared = declaredSurface(dir, "ts")!;
      expect(declared.callPaths).toEqual(["customers.retrieve", "customers.list"]);
      expect(declared.ctor).toBeUndefined();
      expect(hasDeclarations(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ctorArgOf: one constructor argument", () => {
  it("names the token, the base URL and an options object by the rules adapt has always used", () => {
    expect(ctorArgOf("apiKey", new Set())).toEqual({ kind: "token" });
    expect(ctorArgOf("baseURL", new Set())).toEqual({ kind: "baseUrl" });
    expect(ctorArgOf("config", new Set(["host", "token"]))).toEqual({ kind: "options", keys: { token: "token", baseUrl: "host" } });
    expect(ctorArgOf("timeout", new Set())).toEqual({ kind: "none" });
    // A bare options parameter whose keys the package reads elsewhere (this._options.baseUrl).
    expect(ctorArgOf("options", new Set(), new Set(["baseUrl", "apiKey", "headers"]))).toEqual({ kind: "options", keys: { token: "apiKey", baseUrl: "baseUrl", headers: "headers" } });
  });
});

describe("entryOf: the client among the program facts", () => {
  it("picks the exported class no other class constructs and reads its constructor from the source", () => {
    const plan = entryOf(facts(join(FIXTURES, "idioms")), undefined);
    expect(plan).toEqual({ kind: "class", exportName: "Client", ctor: [{ kind: "token" }, { kind: "options", keys: { baseUrl: "baseUrl" } }], keywords: { baseUrl: "baseUrl" } });
  });

  it("reads token and baseUrl keywords from a destructured options parameter", () => {
    const plan = entryOf(facts(entryFixture("positional")), undefined);
    expect(plan).toEqual({ kind: "class", exportName: "Gateway", ctor: [{ kind: "options", keys: { token: "apiKey", baseUrl: "baseUrl" } }], keywords: { token: "apiKey", baseUrl: "baseUrl" } });
  });

  it("follows the hint over the ranking", () => {
    const plan = entryOf(facts(join(FIXTURES, "idioms")), undefined, { exportName: "Emails" });
    expect(plan).toEqual({ kind: "class", exportName: "Emails", ctor: [{ kind: "none" }] });
  });

  it("takes the declared root and constructor when the declarations name them", () => {
    const declared = declaredSurface(entryFixture("types-field"), "ts");
    // Declarations only: no class in the facts, the plan comes from the .d.ts.
    const empty = facts(entryFixture("types-field"));
    expect(entryOf(empty, declared)).toEqual({ kind: "class", exportName: "Acme", ctor: [{ kind: "options", keys: { token: "apiKey", baseUrl: "baseURL", headers: "defaultHeaders" } }], keywords: { token: "apiKey", baseUrl: "baseURL" } });
    // A declared root that matches a lowered class keeps the declared constructor.
    const lowered = facts(join(FIXTURES, "idioms"));
    expect(entryOf(lowered, { exports: ["Client"], callPaths: ["emails.send"], root: "Client", ctor: [{ kind: "token" }], keywords: { token: "key" } })).toEqual({ kind: "class", exportName: "Client", ctor: [{ kind: "token" }], keywords: { token: "key" } });
  });

  it("reads a CommonJS ES5 class exported with module.exports", () => {
    const plan = entryOf(facts(join(FIXTURES, "cjs")), undefined);
    expect(plan).toEqual({ kind: "class", exportName: "Client", ctor: [{ kind: "token" }, { kind: "options", keys: { baseUrl: "host" } }], keywords: { baseUrl: "host" } });
  });

  it("calls a package of exported functions 'functions' and one of exported objects 'module'", () => {
    expect(entryOf(facts(entryFixture("functions")), undefined)).toEqual({ kind: "functions" });
    expect(entryOf(facts(entryFixture("module")), undefined)).toEqual({ kind: "module" });
  });

  it("has no entry for a program with nothing public", () => {
    const empty: ProgramFacts = { language: "ts", files: [], fns: [], classes: [], enums: [], imports: [], constants: {}, entry: { names: {}, reexports: [], lazy: {} }, errors: [] };
    expect(entryOf(empty, undefined)).toBeUndefined();
  });
});

describe("Python: the declared client and the entry", () => {
  const PY = resolve("test/fixtures/read/python");
  const pyFacts = async (root: string): Promise<ProgramFacts> => (await lowerTree("python", listSourceFiles(root, { languages: ["python"] }).files.filter((file) => file.language === "python"))).facts;

  it("never takes a transport class as the declared client (stripe AIOHTTPClient, resend RequestsClient)", () => {
    expect(declaredSurface(join(PY, "stripe-client"), "python")).toMatchObject({ root: "StripeClient", keywords: { token: "api_key" } });
    expect(declaredSurface(join(PY, "resend-module"), "python")?.root).toBeUndefined();
  });

  it("reads a module SDK of classmethod resources as a module whose token and base URL are module attributes (resend.api_key)", async () => {
    const root = join(PY, "resend-module");
    expect(entryOf(await pyFacts(root), declaredSurface(root, "python"))).toEqual({ kind: "module", keywords: { token: "api_key", baseUrl: "api_url" } });
  });
});
