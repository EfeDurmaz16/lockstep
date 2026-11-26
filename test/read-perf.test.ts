// What the reader does to stay fast, each with the behavior it must keep: the TypeScript compiler loads only
// for a TypeScript or JavaScript read, a listed file is read from disk once per listing, the old python3
// reader run in the background answers as the blocking one does when python3 is missing, and a long run of
// blanks costs linear time. That the background run gives what the blocking run gives is
// test/routes-python-async.test.ts.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { splitBlocks } from "../src/read/dialects/blocks.js";
import { listSourceFiles, readText } from "../src/read/files.js";
import { readSdk } from "../src/read/index.js";
import { lexFile } from "../src/read/lex.js";
import { extractPythonFiles, extractPythonFilesAsync } from "../src/routes/extract-python.js";
import { typescriptLoaded } from "../src/typescript-lazy.js";

const FLEET = join(import.meta.dirname, "fixtures", "fleet");

describe("reader start-up", () => {
  it("does not load the TypeScript compiler for a source without TypeScript or JavaScript", async () => {
    const ruby = await readSdk(join(FLEET, "ruby"), { languages: ["ruby"] });
    expect(ruby.model.languages).toEqual(["ruby"]);
    expect(typescriptLoaded()).toBe(false);
    await readSdk(join(FLEET, "js"));
    expect(typescriptLoaded()).toBe(true);
  });
});

describe("file text of one listing", () => {
  it("is read from disk once: a second read gets the same text even after the file changed", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-read-perf-"));
    try {
      writeFileSync(join(dir, "client.go"), 'package c\n\nfunc Get() { http.Get("/v1/users") }\n');
      const [file] = listSourceFiles(dir).files;
      const first = readText(file!);
      expect(first).toContain("/v1/users");
      writeFileSync(join(dir, "client.go"), "package c\n");
      expect(readText(file!)).toBe(first);
      expect(lexFile(file!)).toBe(lexFile(file!));
      // Another listing of the same folder reads the disk again.
      const [again] = listSourceFiles(dir).files;
      expect(readText(again!)).toBe("package c\n");
      expect(lexFile(again!).code).toBe("package c\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("old python3 reader in the background", () => {
  it("answers undefined, as the blocking run does, when python3 is not there", async () => {
    const empty = mkdtempSync(join(tmpdir(), "lockstep-no-python-"));
    const path = process.env.PATH;
    process.env.PATH = empty;
    try {
      const files = [{ path: join(FLEET, "python", "formo.py"), rel: "formo.py" }];
      expect(extractPythonFiles(files)).toBeUndefined();
      expect(await extractPythonFilesAsync(files)).toBeUndefined();
    } finally {
      process.env.PATH = path;
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("dialect block headers", () => {
  // A comment is blanked to spaces before the header patterns run; 60 000 of them took seconds when two runs of
  // blanks sat side by side in a pattern (TypeScript) or a lazy prefix scanned every split (Java, C#).
  for (const [language, header, member] of [
    ["ts", "export class A {", "  get(): void { call(); }"],
    ["java", "class A {", "  void get() { call(); }"],
    ["csharp", "class A {", "  void Get() { Call(); }"],
  ] as const) {
    it(`${language}: a long blanked comment costs linear time and changes no block`, () => {
      const text = `${header}\n  /* ${"x".repeat(60_000)} */\n${member}\n}\n`;
      const started = performance.now();
      const blocks = splitBlocks(text, language);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(blocks.map((block) => block.name)).toEqual(["A", language === "csharp" ? "Get" : "get"]);
    });
  }
});
