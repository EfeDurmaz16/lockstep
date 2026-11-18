import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { LanguageId } from "../src/lang.js";
import type { Expr } from "../src/read/facts.js";
import { listSourceFiles, type SourceFile } from "../src/read/files.js";
import { GRAMMAR_PINS } from "../src/read/frontends/grammars.js";
import { GO_MAP } from "../src/read/frontends/maps/go.js";
import { PYTHON_MAP } from "../src/read/frontends/python.js";
import { lowerTree, nodeMapFor, treeSitterFrontend, treeSitterLanguages, type NodeMap } from "../src/read/frontends/treesitter.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-treesitter-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function source(rel: string, text: string, language: LanguageId): SourceFile {
  const path = join(scratch, rel);
  writeFileSync(path, text);
  return { path, rel, language, bytes: Buffer.byteLength(text), built: false, generatedHeader: false };
}

function fixture(name: string, language: LanguageId): SourceFile[] {
  return listSourceFiles(join(import.meta.dirname, "fixtures", "read", name), { languages: [language] }).files.filter((file) => file.language === language);
}

/** How many calls are nested inside each other through their first argument, counted without recursion. */
function callDepth(expr: Expr): number {
  let depth = 0;
  let current: Expr | undefined = expr;
  while (current?.k === "call") {
    depth += 1;
    current = current.args[0]?.value;
  }
  return depth;
}

describe("tree-sitter walker", () => {
  it("lowers 20,000 nested calls and a 50,000-term concatenation without using the JavaScript stack", async () => {
    const calls = 20_000;
    const terms = 50_000;
    const text = [
      "def deep():",
      `    return ${"f(".repeat(calls)}1${")".repeat(calls)}`,
      "",
      "def long(x):",
      `    return "/a"${" + x".repeat(terms)}`,
      "",
    ].join("\n");
    const lowered = await lowerTree("python", [source("deep.py", text, "python")]);
    expect(lowered.facts.errors).toEqual([]);
    const deep = lowered.facts.fns.find((fn) => fn.name === "deep")!;
    expect(deep.calls).toHaveLength(calls);
    expect(callDepth(deep.returns[0]!)).toBe(calls);
    // Source order: the outermost call starts first.
    expect(deep.calls[0]!.expr).toBe(deep.returns[0]);
    const long = lowered.facts.fns.find((fn) => fn.name === "long")!;
    const value = long.returns[0]!;
    expect(value.k).toBe("concat");
    expect(value.k === "concat" ? value.parts.length : 0).toBe(terms + 1);
  });

  it("walks 3,000 nested blocks with an explicit stack", async () => {
    const depth = 3_000;
    const text = ["package deep", "", "func Deep(x bool) string {", "\tpath := \"/top\"", `${"\tif x {\n".repeat(depth)}\t\tpath = "/deep"\n${"\t}\n".repeat(depth)}\treturn path`, "}", ""].join("\n");
    const lowered = await lowerTree("go", [source("deep.go", text, "go")]);
    expect(lowered.facts.errors).toEqual([]);
    const fn = lowered.facts.fns.find((entry) => entry.name === "Deep")!;
    const inner = fn.assigns.find((assign) => assign.value.k === "lit" && assign.value.v === "/deep")!;
    expect(inner.at.line).toBe(5 + depth);
    expect(inner.branch).toBeGreaterThan(0);
    expect(inner.arm).toBe(0);
  });

  it("records syntax errors with their line and still lowers the rest of the file", async () => {
    const lowered = await lowerTree("python", fixture("python/broken", "python"));
    expect(lowered.facts.errors.length).toBeGreaterThan(0);
    for (const error of lowered.facts.errors) expect(error).toMatchObject({ file: "broken.py", reason: expect.stringMatching(/^syntax error/) });
    expect(lowered.facts.errors.map((error) => error.line)).toContain(9);
    const names = lowered.facts.fns.map((fn) => fn.name);
    expect(names).toContain("before");
    expect(names).toContain("after");
    const after = lowered.facts.fns.find((fn) => fn.name === "after")!;
    expect(after.calls.map((call) => call.at.line)).toEqual([14]);
  });

  it("answers a missing grammar with a typed skip, never a throw", async () => {
    const files = [source("one.py", "x = 1\n", "python"), source("two.py", "y = 2\n", "python")];
    const changed = await lowerTree("python", files, { pins: { python: { ...GRAMMAR_PINS.python!, sha256: "0".repeat(64) } } });
    expect(changed.grammarMissing).toMatch(/has sha256 .* not the pinned 000000000000/);
    expect(changed.skipped).toEqual([
      { file: "one.py", bytes: 6, reason: "grammar-missing" },
      { file: "two.py", bytes: 6, reason: "grammar-missing" },
    ]);
    expect(changed.facts.fns).toEqual([]);
    expect(changed.facts.errors.map((error) => error.reason)).toEqual([expect.stringMatching(/^grammar-missing: /), expect.stringMatching(/^grammar-missing: /)]);

    const ruby = await lowerTree("ruby", [source("client.rb", "def get; end\n", "ruby")]);
    expect(ruby.grammarMissing).toBe("no tree-sitter node map for ruby");
    expect(ruby.skipped).toEqual([{ file: "client.rb", bytes: 13, reason: "grammar-missing" }]);

    await expect(treeSitterFrontend("python").lower(files)).resolves.toMatchObject({ language: "python", files: ["one.py", "two.py"] });
  });

  it("finds a NodeMap by LanguageId, and lowers with a map it was handed (a new language is a new map)", async () => {
    expect(nodeMapFor("python")).toBe(PYTHON_MAP);
    expect(nodeMapFor("go")).toBe(GO_MAP);
    expect(nodeMapFor("java")).toBeUndefined();
    expect(treeSitterLanguages()).toEqual(["python", "go"]);
    expect(treeSitterLanguages({ python: GRAMMAR_PINS.python! })).toEqual(["python"]);

    // A map the walker has never seen: functions and calls only, everything else falls through.
    const tiny: NodeMap = {
      language: "python",
      ignore: new Set(["comment"]),
      statements: {
        function_definition: (node, cx) => {
          cx.defineFunction({ name: cx.text(node.childForFieldName("name")!), node, params: [], visibility: "public", body: node.childForFieldName("body") });
        },
      },
      expressions: {
        call: {
          kids: (node) => [node.childForFieldName("function")],
          build: (node, kids, cx) => ({ k: "call", callee: kids[0]!, args: [], at: cx.at(node) }),
        },
        identifier: { build: (node, _kids, cx) => cx.ident(cx.text(node), node) },
      },
      assignedNames: () => [],
    };
    const text = ["def a():", "    if True:", "        while x:", "            send()", "", "top()", ""].join("\n");
    const lowered = await lowerTree("python", [source("tiny.py", text, "python")], { map: tiny });
    const a = lowered.facts.fns.find((fn) => fn.name === "a")!;
    expect(a.calls.map((call) => call.expr.k === "call" && call.expr.callee.k === "var" && call.expr.callee.name)).toEqual(["send"]);
    const module = lowered.facts.fns.find((fn) => fn.name === "<module>")!;
    expect(module).toMatchObject({ id: "tiny.py#<module>", visibility: "private" });
    expect(module.calls).toHaveLength(1);
  });

  it("costs one statement, not the file, when a rule throws", async () => {
    const failing: NodeMap = {
      ...PYTHON_MAP,
      statements: {
        ...PYTHON_MAP.statements,
        if_statement: () => {
          throw new Error("rule broke");
        },
      },
    };
    const text = ["import requests", "", "def a(x):", "    if x:", "        requests.get('/a')", "    return requests.get('/b')", ""].join("\n");
    const lowered = await lowerTree("python", [source("failing.py", text, "python")], { map: failing });
    expect(lowered.facts.errors).toEqual([{ file: "failing.py", line: 4, reason: "lowering failed: rule broke" }]);
    const a = lowered.facts.fns.find((fn) => fn.name === "a")!;
    expect(a.calls.map((call) => call.at.line)).toEqual([6]);
  });

  it("gives every function a unique id and keeps overloads apart", async () => {
    const text = ["def dup():", "    pass", "", "def dup():", "    pass", "", "class K:", "    def dup(self):", "        def dup():", "            pass", ""].join("\n");
    const lowered = await lowerTree("python", [source("ids.py", text, "python")]);
    expect(lowered.facts.fns.map((fn) => fn.id)).toEqual(["ids.py#dup", "ids.py#dup~2", "ids.py#K.dup", "ids.py#K.dup.dup"]);
    expect(lowered.facts.fns.map((fn) => fn.owner)).toEqual([undefined, undefined, "K", "K"]);
    expect(lowered.facts.classes[0]!.methods).toEqual(["ids.py#K.dup"]);
  });

  it("loads grammars only through grammars.ts and starts no child process", () => {
    const read = join(import.meta.dirname, "..", "src", "read");
    const maps = join(read, "frontends", "maps");
    const files = [join(read, "frontends", "treesitter.ts"), join(read, "frontends", "python.ts"), ...readdirSync(maps).map((name) => join(maps, name)), join(read, "sinks", "python.ts"), join(read, "sinks", "go.ts")];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/child_process|spawnSync|execFile|process\.env|\bfetch\(/);
      expect(text, file).not.toMatch(/Language\.load|Parser\.init|\.wasm\b/);
    }
  });
});
