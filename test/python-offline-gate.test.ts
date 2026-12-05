// The default Python gate of generate (founder rule: no network, no generated code run). It resolves no package
// (no `uv --with`, uv --offline) and imports nothing from the kit; the truth the old import gate bought (a resource
// module whose imports do not resolve fails) comes from py-links, which reads the written files: a planted bad
// import in an emitted resource module fails the default gate and names the file and line.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { formatGates, gatesFailed, kitGateCommands, runKitGates } from "../src/emit/gates.js";
import { pythonLinkFindings } from "../src/python-links.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { runAsync } from "./helpers/run-async.js";

const CLI = resolve("dist/src/cli.js");
const HARBOR = resolve("examples/harbor/openapi.yaml");
const root = mkdtempSync(join(tmpdir(), "lockstep-py-offline-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const identity = { packages: { pyImport: "harbor" } } as Parameters<typeof runKitGates>[1];
// The Spawner finds uv and python on the caller's PATH (the runtime's default environment is empty).
const runtime = () => createRuntimeContext({ processEnv: { PATH: process.env.PATH, HOME: process.env.HOME, UV_CACHE_DIR: process.env.UV_CACHE_DIR } });

function write(base: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(base, path, ".."), { recursive: true });
    writeFileSync(join(base, path), text);
  }
}

describe("pythonLinkFindings", () => {
  it("passes a package whose imports resolve, in every form the emitters and the runtime write", () => {
    const src = join(root, "ok/src");
    write(src, {
      "pkg/__init__.py": "from ._client import Client\nfrom . import resources\n__all__ = ['Client']\n",
      "pkg/_client.py": '"""Docs mention from .nowhere import Thing, which is not code."""\nfrom typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from .resources.pets import PetsResource\nclass Client:\n    def pets(self):\n        from .resources.pets import PetsResource\n        return PetsResource()\n',
      "pkg/resources/__init__.py": "",
      "pkg/resources/pets.py": "from .._client import (\n    Client,\n)\nfrom ..types import pet as pet_module\nfrom ..types.pet import Pet as P, PET_KINDS\nclass PetsResource:\n    pass\n",
      "pkg/types/__init__.py": "",
      "pkg/types/pet.py": "try:\n    from typing import Literal\nexcept ImportError:\n    Literal = None\nPET_KINDS: tuple = ('cat',)\nclass Pet:\n    name: str\n",
    });
    expect(pythonLinkFindings(src, "pkg")).toEqual([]);
  });

  it("names a missing module, a missing name, a lazy import inside a method, and a name bound only in a class", () => {
    const src = join(root, "bad/src");
    write(src, {
      "pkg/__init__.py": "from ._clients import Client\n",
      "pkg/types.py": "class Pet:\n    inner = 1\n",
      "pkg/resources.py": "from .types import Pet, Owner\nfrom .types import inner\ndef go():\n    from .types import Later\n",
    });
    expect(pythonLinkFindings(src, "pkg")).toEqual([
      "src/pkg/__init__.py:1: no module pkg._clients (the kit wrote no pkg/_clients.py)",
      "src/pkg/resources.py:1: pkg.types does not define Owner",
      "src/pkg/resources.py:2: pkg.types does not define inner",
      "src/pkg/resources.py:4: pkg.types does not define Later",
    ]);
  });
});

describe("the default Python gate on a written kit", () => {
  const kit = join(root, "harbor");

  it("resolves no package and imports nothing from the kit", async () => {
    const generated = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", kit, "--skip-gates"], { cwd: root, timeoutMs: 300_000 });
    expect(generated.status, generated.stderr).toBe(0);
    const commands = kitGateCommands(kit, identity, "python", "offline");
    expect(typeof commands).not.toBe("string");
    for (const gate of commands as Exclude<typeof commands, string>) {
      expect(gate.args, gate.id).not.toContain("--with");
      expect(gate.args, gate.id).toContain("--offline");
      expect(gate.args.join(" "), gate.id).not.toContain("import_module");
    }
  }, 300_000);

  it("fails on a planted bad import in an emitted resource module and names it", async () => {
    const resources = join(kit, "src/harbor/resources");
    const module = readdirSync(resources).find((name) => name.endsWith(".py") && name !== "__init__.py")!;
    appendFileSync(join(resources, module), "\nfrom ..types import NoSuchModel\n");
    const outcomes = await runKitGates(kit, identity, { level: "offline", spawn: runtime().spawn, targets: ["python"] });
    expect(gatesFailed(outcomes)).toBe(true);
    const text = formatGates(outcomes);
    expect(text).toMatch(/^python gate FAILED: py-links/m);
    expect(text).toContain(`src/harbor/resources/${module}`);
    expect(text).toContain("does not define NoSuchModel");
  }, 300_000);

  it("compiles every module offline: a syntax error fails py-compile without importing anything", async () => {
    if (spawnSync("uv", ["--version"]).status !== 0) return;
    const resources = join(kit, "src/harbor/resources");
    const module = readdirSync(resources).find((name) => name.endsWith(".py") && name !== "__init__.py")!;
    // Undo the planted import (a red py-links stops the language) and plant a syntax error instead.
    const regenerated = await runAsync(process.execPath, [CLI, "generate", HARBOR, "--out", kit, "--skip-gates"], { cwd: root, timeoutMs: 300_000 });
    expect(regenerated.status, regenerated.stderr).toBe(0);
    const clean = await runKitGates(kit, identity, { level: "offline", spawn: runtime().spawn, targets: ["python"] });
    const ran = clean.find((outcome) => outcome.id === "py-compile");
    expect(ran, formatGates(clean)).toBeDefined();
    if (ran?.skipped) return;
    expect(gatesFailed(clean), formatGates(clean)).toBe(false);
    appendFileSync(join(resources, module), "\ndef broken(:\n");
    const outcomes = await runKitGates(kit, identity, { level: "offline", spawn: runtime().spawn, targets: ["python"] });
    const compile = outcomes.find((outcome) => outcome.id === "py-compile");
    if (compile?.skipped) return;
    expect(gatesFailed(outcomes)).toBe(true);
    expect(formatGates(outcomes)).toMatch(/^python gate FAILED: py-compile/m);
  }, 300_000);
});
