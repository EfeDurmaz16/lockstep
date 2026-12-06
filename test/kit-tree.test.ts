// KitTree: one way to read a kit in memory or on disk, and the custom-kit fixture's anchors.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { treeOfDir, treeOfFiles } from "../src/kit/tree.js";
import { generateKit, kitFiles } from "../src/kit/generate.js";
import { graphOfView } from "../src/graph/legacy.js";
import { commandGeneration } from "../src/commands/shared.js";
import { LAYOUT } from "../src/surfaces/layout.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-kit-tree-"));
  dirs.push(dir);
  return dir;
}

describe("treeOfFiles", () => {
  it("reads by path, lists sorted, filters by prefix and normalizes ./ and backslashes", () => {
    const tree = treeOfFiles({ "sdk/b.ts": "b", "./README.md": "r", "sdk\\a.ts": "a" });
    expect(tree.list()).toEqual(["README.md", "sdk/a.ts", "sdk/b.ts"]);
    expect(tree.list("sdk/")).toEqual(["sdk/a.ts", "sdk/b.ts"]);
    expect(tree.read("./sdk/a.ts")).toBe("a");
    expect(tree.read("missing.ts")).toBeUndefined();
    expect(tree.dir).toBeUndefined();
  });
});

describe("treeOfDir", () => {
  it("lists regular files under a real directory, skips .git, node_modules and links, and reads on demand", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "sdk/resources"), { recursive: true });
    mkdirSync(join(dir, ".git"), { recursive: true });
    mkdirSync(join(dir, "node_modules/x"), { recursive: true });
    writeFileSync(join(dir, "README.md"), "readme");
    writeFileSync(join(dir, "sdk/resources/notes.ts"), "notes");
    writeFileSync(join(dir, ".git/HEAD"), "ref");
    writeFileSync(join(dir, "node_modules/x/index.js"), "x");
    const outside = join(tempDir(), "secret.txt");
    writeFileSync(outside, "outside");
    symlinkSync(outside, join(dir, "link.txt"));
    const tree = treeOfDir(dir);
    expect(tree.dir).toBe(dir);
    expect(tree.list()).toEqual(["README.md", "sdk/resources/notes.ts"]);
    expect(tree.list("sdk")).toEqual(["sdk/resources/notes.ts"]);
    expect(tree.read("sdk/resources/notes.ts")).toBe("notes");
    expect(tree.read("link.txt")).toBeUndefined();
    expect(tree.read("../secret.txt")).toBeUndefined();
    // Changed after the listing: read() returns the bytes on disk now.
    writeFileSync(join(dir, "README.md"), "changed");
    expect(tree.read("README.md")).toBe("changed");
    rmSync(join(dir, "README.md"));
    expect(tree.read("README.md")).toBeUndefined();
  });

  it("lists the MCP package the kit vendors under agent/runtime/node_modules, and no other node_modules", () => {
    const dir = tempDir();
    mkdirSync(join(dir, `${LAYOUT.mcp.vendor}/@scope/pkg/node_modules/dep`), { recursive: true });
    mkdirSync(join(dir, "agent/node_modules/x"), { recursive: true });
    writeFileSync(join(dir, `${LAYOUT.mcp.vendor}/@scope/pkg/index.js`), "pkg");
    writeFileSync(join(dir, `${LAYOUT.mcp.vendor}/@scope/pkg/node_modules/dep/index.js`), "dep");
    writeFileSync(join(dir, "agent/node_modules/x/index.js"), "x");
    expect(treeOfDir(dir).list()).toEqual([`${LAYOUT.mcp.vendor}/@scope/pkg/index.js`]);
  });
});

interface FixtureEdit { kind: "add" | "edit" | "delete"; path: string; text?: string; find?: string; replace?: string }

describe("test/fixtures/custom-kit", () => {
  it("each edit still applies to a kit generated from the fixture spec", () => {
    const root = resolve("test/fixtures/custom-kit");
    const fixture = JSON.parse(readFileSync(join(root, "edits.json"), "utf8")) as { spec: string; edits: FixtureEdit[] };
    const spec = join(root, fixture.spec);
    const text = readFileSync(spec, "utf8");
    const { inputs, view, loaded } = commandGeneration([spec], undefined, undefined, spec, text);
    const tree = treeOfFiles(kitFiles(generateKit(graphOfView(view), inputs, loaded)));
    expect(fixture.edits.map((edit) => edit.kind).sort()).toEqual(["add", "delete", "edit"]);
    for (const edit of fixture.edits) {
      const generated = tree.read(edit.path);
      if (edit.kind === "add") expect(generated, edit.path).toBeUndefined();
      if (edit.kind === "delete") expect(generated, edit.path).toBeDefined();
      if (edit.kind === "edit") {
        expect(generated, edit.path).toBeDefined();
        expect(generated!.split(edit.find!).length - 1, edit.path).toBe(1);
        expect(edit.replace).not.toBe(edit.find);
      }
    }
  }, 60_000);
});
