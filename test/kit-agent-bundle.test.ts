// The kit runtime bundle (design-pr7 4.3, stage T0): what `pnpm build` writes to dist/kit-runtime-bundle.json and
// what generation compiles in process are the same bytes; a stale or tampered file is never used; an installed
// package (no src/kit-runtime) uses the file; the compiled ESM loads on its own with no other src module.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  compileKitRuntime,
  formatKitRuntimeBundle,
  KIT_RUNTIME_BUNDLE_FILE,
  KIT_RUNTIME_SOURCE_DIR,
  kitRuntimeDigest,
  kitRuntimeSources,
  loadKitRuntimeBundle,
  writeKitRuntimeBundle,
} from "../src/kit/agent-runtime.js";
import type { KitTable } from "../src/kit-runtime/core/row.js";

const REPO = resolve(".");
const roots: string[] = [];

/** A package root with this repo's kit runtime sources and a package.json, and no dist. */
function packageCopy(version = "9.9.9"): string {
  const root = mkdtempSync(join(tmpdir(), "lockstep-kit-runtime-"));
  roots.push(root);
  cpSync(join(REPO, KIT_RUNTIME_SOURCE_DIR), join(root, KIT_RUNTIME_SOURCE_DIR), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "lockstep", version }));
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("kit runtime bundle", () => {
  it("writes the same bytes the in-process compile gives, and loads that file while it holds the sources", () => {
    const built = packageCopy();
    const written = writeKitRuntimeBundle(built);
    const text = readFileSync(join(built, KIT_RUNTIME_BUNDLE_FILE), "utf8");

    // Another root with the same sources and no dist compiles in process.
    const fresh = packageCopy();
    const inProcess = loadKitRuntimeBundle(fresh);
    expect(formatKitRuntimeBundle(inProcess)).toBe(text);
    expect(inProcess).toEqual(written);

    // The built root takes its file: same object as the file holds, not a new compile.
    const loaded = loadKitRuntimeBundle(built);
    expect(loaded).toEqual(JSON.parse(text));
    expect(loaded.schema).toBe("lockstep.kit-runtime/1");
    expect(loaded.version).toBe("9.9.9");
    expect(loaded.digest).toBe(kitRuntimeDigest(loaded.files));
  });

  it("holds every TypeScript source with its compiled .mjs, and nothing else", () => {
    const sources = kitRuntimeSources(REPO);
    expect(Object.keys(sources)).toEqual(expect.arrayContaining(["core/row.ts", "core/sdk-bridge.ts", "core/result.ts"]));
    const bundle = compileKitRuntime(sources, "1.0.0");
    const expected = Object.keys(sources).flatMap((path) => [path, `${path.slice(0, -3)}.mjs`]).sort();
    expect(Object.keys(bundle.files)).toEqual(expected);
    for (const path of Object.keys(sources)) expect(bundle.files[path]).toBe(sources[path]);
    // Types are erased and relative specifiers name the compiled siblings.
    for (const [path, text] of Object.entries(bundle.files)) {
      if (!path.endsWith(".mjs")) continue;
      expect(text).not.toMatch(/from\s+["']\.{1,2}\/[^"']+\.(?:js|ts)["']/);
      expect(text).not.toMatch(/^\s*(?:export\s+)?interface\s/m);
    }
  });

  it("does not use a dist file built from other sources", () => {
    const root = packageCopy();
    const before = writeKitRuntimeBundle(root);
    const fileText = readFileSync(join(root, KIT_RUNTIME_BUNDLE_FILE), "utf8");
    const rowPath = join(root, KIT_RUNTIME_SOURCE_DIR, "core/row.ts");
    const changed = `${readFileSync(rowPath, "utf8")}\nexport const STALE_PROBE = 1;\n`;
    writeFileSync(rowPath, changed);

    const after = loadKitRuntimeBundle(root);
    expect(after.files["core/row.ts"]).toBe(changed);
    expect(after.files["core/row.mjs"]).toContain("STALE_PROBE");
    expect(after.digest).not.toBe(before.digest);
    // The file on disk is left as it was.
    expect(readFileSync(join(root, KIT_RUNTIME_BUNDLE_FILE), "utf8")).toBe(fileText);
  });

  it("does not trust a file whose digest does not cover its files", () => {
    const root = packageCopy();
    const written = writeKitRuntimeBundle(root);
    const tampered = { ...written, files: { ...written.files, "core/row.mjs": `${written.files["core/row.mjs"]}\nprocess.exit(9);\n` } };
    writeFileSync(join(root, KIT_RUNTIME_BUNDLE_FILE), formatKitRuntimeBundle(tampered));
    const loaded = loadKitRuntimeBundle(root);
    expect(loaded.files["core/row.mjs"]).not.toContain("process.exit(9)");
    expect(loaded).toEqual(written);
  });

  it("uses the file as it is in a package without src/kit-runtime, and names the build when there is neither", () => {
    const root = packageCopy();
    const written = writeKitRuntimeBundle(root);
    rmSync(join(root, KIT_RUNTIME_SOURCE_DIR), { recursive: true });
    expect(loadKitRuntimeBundle(root)).toEqual(written);
    rmSync(join(root, KIT_RUNTIME_BUNDLE_FILE));
    expect(() => loadKitRuntimeBundle(root)).toThrow(/pnpm build/);
  });

  it("ships compiled modules that load with Node alone", async () => {
    const bundle = loadKitRuntimeBundle(REPO);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-kit-runtime-load-"));
    roots.push(dir);
    for (const [path, text] of Object.entries(bundle.files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const row = (await import(pathToFileURL(join(dir, "core/row.mjs")).href)) as typeof import("../src/kit-runtime/core/row.js");
    const table: KitTable = {
      format: row.KIT_TABLE_FORMAT,
      graph: "sha256:0",
      identity: {
        product: "P", slug: "p", version: "1.0.0", apiVersion: "1", baseUrl: "http://127.0.0.1", envPrefix: "P", credentialEnv: "P_API_KEY",
        extraCredentialEnv: {}, baseUrlEnv: "P_BASE_URL", cliEnv: { profile: "P_PROFILE", configDir: "P_CONFIG_DIR", debug: "P_DEBUG" },
        bins: { cli: "p", mcp: "p-mcp" }, userAgent: { cli: "p-cli/1.0.0", mcp: "p-mcp/1.0.0" }, auth: {}, servers: [],
      },
      context: [],
      groups: [{ path: [], children: [], operations: [] }],
      operations: [],
      types: [{ id: "c:A", name: "A", shape: { k: "scalar", scalar: { k: "string" } } }],
      goldenPath: [],
    };
    const source = row.tableFromMemory(table);
    expect(await source.type("c:A")).toEqual(table.types[0]);
    await expect(source.type("c:B")).rejects.toThrow(/no type c:B/);
    expect(await source.operation("GET /x")).toBeUndefined();
  });
});
