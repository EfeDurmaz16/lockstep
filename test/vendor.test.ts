import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { formatRuntimeStamp, loadRuntimePacks, RUNTIME_STAMP_FILE, vendorRuntime } from "../src/emit/vendor.js";
import { writeKit, type GeneratedKit, type KitFile } from "../src/kit/generate.js";

const ROOT = join(import.meta.dirname, "..");
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "lockstep-vendor-"));
  dirs.push(root);
  mkdirSync(join(root, "runtime"), { recursive: true });
  copyFileSync(join(ROOT, "runtime/contract.json"), join(root, "runtime/contract.json"));
  writeFileSync(join(root, "runtime/VERSION"), "1.0.0\n");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const TREE = {
  "runtime/ts/src/client.ts": "export const client = 1;\n",
  "runtime/ts/src/constants.ts": "export const FIXTURE = true;\n",
  "runtime/ts/src/testing.ts": "export const testing = 1;\n",
  "runtime/ts/src/client.test.ts": "test\n",
  "runtime/ts/test/vector-host.ts": "host\n",
  "runtime/python/lockstep_runtime/__init__.py": "from ._sync._client import Client\n",
  "runtime/python/lockstep_runtime/_constants.py": "FIXTURE = True\n",
  "runtime/python/lockstep_runtime/_testing.py": "TESTING = 1\n",
  "runtime/python/lockstep_runtime/_sync/_client.py": "class Client: ...\n",
  "runtime/python/lockstep_runtime/__pycache__/x.cpython-312.pyc": "junk",
  "runtime/python/lockstep_runtime/py.typed": "",
  "runtime/python/tests/test_retry.py": "def test(): ...\n",
};

describe("loadRuntimePacks", () => {
  test("lists runtime files, skips tests, caches and the constants fixture, and tolerates an absent tree", () => {
    const packs = loadRuntimePacks(fakeRoot(TREE));
    expect(packs.contract.schema).toBe("lockstep.runtime-contract/v1");
    expect(packs.packs.ts.files.map((file) => [file.from, file.to, file.role])).toEqual([
      ["src/client.ts", "client.ts", "runtime"],
      ["src/testing.ts", "testing.ts", "testing"],
    ]);
    expect(packs.packs.python.files.map((file) => [file.from, file.role])).toEqual([
      ["lockstep_runtime/__init__.py", "runtime"],
      ["lockstep_runtime/_sync/_client.py", "runtime"],
      ["lockstep_runtime/_testing.py", "testing"],
      ["lockstep_runtime/py.typed", "runtime"],
    ]);
    expect(packs.packs.go.files).toEqual([]);
    expect(packs.packs.ts.constantsPath).toBe("constants.ts");
    expect(packs.packs.python.constantsPath).toBe("_constants.py");
    expect(packs.packs.go.constantsPath).toBe("constants.go");
    for (const pack of Object.values(packs.packs)) expect(pack.version).toBe("1.0.0");
  });

  test("sourceSha256 covers the sorted (from, sha256) list: it changes with a byte and not with anything skipped", () => {
    const first = loadRuntimePacks(fakeRoot(TREE)).packs.ts.sourceSha256;
    expect(loadRuntimePacks(fakeRoot({ ...TREE, "runtime/ts/src/other.test.ts": "x" })).packs.ts.sourceSha256).toBe(first);
    expect(loadRuntimePacks(fakeRoot({ ...TREE, "runtime/ts/src/constants.ts": "changed" })).packs.ts.sourceSha256).toBe(first);
    expect(loadRuntimePacks(fakeRoot({ ...TREE, "runtime/ts/src/client.ts": "export const client = 2;\n" })).packs.ts.sourceSha256).not.toBe(first);
  });

  test("Go: the runtime package and the otel module, tests skipped", () => {
    const packs = loadRuntimePacks(fakeRoot({
      "runtime/go/internal/runtime/client.go": "package runtime\n",
      "runtime/go/internal/runtime/client_test.go": "package runtime\n",
      "runtime/go/internal/runtime/constants.go": "package runtime\n",
      "runtime/go/internal/runtime/testing.go": "package runtime\n",
      "runtime/go/otel/otel.go": "package otel\n",
      "runtime/go/otel/go.mod": "module x\n",
    }));
    expect(packs.packs.go.files.map((file) => [file.from, file.to, file.role])).toEqual([
      ["internal/runtime/client.go", "client.go", "runtime"],
      ["internal/runtime/testing.go", "testing.go", "testing"],
      ["otel/go.mod", "go.mod", "otel"],
      ["otel/otel.go", "otel.go", "otel"],
    ]);
  });

  test("the repository's own runtime tree loads, whatever the lanes have built so far", () => {
    const packs = loadRuntimePacks(ROOT);
    for (const pack of Object.values(packs.packs)) expect(pack.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("vendorRuntime", () => {
  test("vendors byte for byte, adds the constants module, and stamps every file with an empty rewrite list", () => {
    const pack = loadRuntimePacks(fakeRoot(TREE)).packs.ts;
    const { files, stamp } = vendorRuntime(pack, { runtime: "sdk/core", tests: "tests/ts/support" }, "export const SLUG = \"harbor\";\n", { tests: false, otel: false });
    expect(files.map((file) => file.path)).toEqual(["sdk/core/client.ts", "sdk/core/constants.ts"]);
    expect(files[0]!.text()).toBe(TREE["runtime/ts/src/client.ts"]);
    expect(stamp).toEqual({
      target: "ts",
      version: "1.0.0",
      sourceSha256: pack.sourceSha256,
      root: "sdk/core",
      rewrites: [],
      files: [
        { path: "sdk/core/client.ts", sha256: sha(TREE["runtime/ts/src/client.ts"]) },
        { path: "sdk/core/constants.ts", sha256: sha("export const SLUG = \"harbor\";\n") },
      ],
    });
    const withTests = vendorRuntime(pack, { runtime: "sdk/core", tests: "tests/ts/support" }, "c", { tests: true, otel: false });
    expect(withTests.files.map((file) => file.path)).toEqual(["sdk/core/client.ts", "tests/ts/support/testing.ts", "sdk/core/constants.ts"]);
  });

  test("Go otel files go under their own root only when otel is on", () => {
    const pack = loadRuntimePacks(fakeRoot({ "runtime/go/internal/runtime/client.go": "package runtime\n", "runtime/go/otel/otel.go": "package otel\n" })).packs.go;
    const roots = { runtime: "go/internal/runtime", otel: "go/otel" };
    expect(vendorRuntime(pack, roots, "package runtime\n", { tests: false, otel: false }).files.map((file) => file.path)).toEqual(["go/internal/runtime/client.go", "go/internal/runtime/constants.go"]);
    expect(vendorRuntime(pack, roots, "package runtime\n", { tests: false, otel: true }).files.map((file) => file.path)).toEqual(["go/internal/runtime/client.go", "go/otel/otel.go", "go/internal/runtime/constants.go"]);
  });

  test("the stamp file holds one entry per language in target order", () => {
    const packs = loadRuntimePacks(fakeRoot(TREE)).packs;
    const python = vendorRuntime(packs.python, { runtime: "harbor/_runtime" }, "X = 1\n", { tests: false, otel: false }).stamp;
    const ts = vendorRuntime(packs.ts, { runtime: "sdk/core" }, "x\n", { tests: false, otel: false }).stamp;
    const text = formatRuntimeStamp([python, ts]);
    expect(RUNTIME_STAMP_FILE).toBe(".lockstep/runtime.json");
    const parsed = JSON.parse(text) as { schema: string; entries: { target: string; rewrites: unknown[] }[] };
    expect(parsed.schema).toBe("lockstep.runtime-stamp/v1");
    expect(parsed.entries.map((entry) => entry.target)).toEqual(["ts", "python"]);
    expect(parsed.entries.every((entry) => entry.rewrites.length === 0)).toBe(true);
    expect(text.endsWith("\n")).toBe(true);
  });
});

describe("user-owned files", () => {
  test("writeKit writes a user-owned file only when it is absent and never over the user's edit", () => {
    const out = mkdtempSync(join(tmpdir(), "lockstep-owned-"));
    dirs.push(out);
    let generatedText = "generated v1\n";
    const kit = (): GeneratedKit => ({
      files: (): Iterable<KitFile> => [
        { path: "sdk/lib/hooks.ts", text: () => "export const hooks = {};\n", ownership: "user" },
        { path: "sdk/index.ts", text: () => generatedText },
      ],
    }) as unknown as GeneratedKit;
    expect(writeKit(kit(), out).written.sort()).toEqual(["sdk/index.ts", "sdk/lib/hooks.ts"]);
    writeFileSync(join(out, "sdk/lib/hooks.ts"), "export const hooks = { mine: true };\n");
    generatedText = "generated v2\n";
    const second = writeKit(kit(), out);
    expect(second.written).toEqual(["sdk/index.ts"]);
    expect(second.skipped).toEqual(["sdk/lib/hooks.ts"]);
    expect(readFileSync(join(out, "sdk/lib/hooks.ts"), "utf8")).toBe("export const hooks = { mine: true };\n");
  });
});
