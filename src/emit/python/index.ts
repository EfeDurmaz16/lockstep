/**
 * The native Python pack (design-pr6 4.5, 4.7 and 6.4 E.1/E.2). It reads the
 * ClientModel and the ApiGraph by reference (decision 0.2) and writes, on top
 * of the vendored runtime at `<import>/_runtime`:
 *
 *   src/<import>/__init__.py, _client.py, _types.py, resources/**, types/**   generated
 *   src/<import>/_runtime/**                                                   vendored, plus _runtime/_constants.py
 *   src/<import>/lib/hooks.py                                                  user-owned (written only when absent)
 *   sdk.py                                                                     `from <import> import *` (decision 0.13)
 *   tests/python/**                                                            three tests per operation and a mechanics file
 *   pyproject.toml                                                             through EmitResult.packageFiles
 *
 * The vector host is the runtime's own program at a fixed path; one host
 * serves both Python subjects with `--mode sync` or `--mode async`.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { kitFile, renderPart } from "../../codegen/file.js";
import { pyWriter } from "../../codegen/writers/py.js";
import type { EmittedSymbols } from "../../client/bind.js";
import { PROFILES } from "../../client/targets/registry.js";
import type { KitFile } from "../../kit/generate.js";
import { isolatedPythonEnv, pythonArgv } from "../../python-floor.js";
import type { JsonValue } from "../../source/json.js";
import { exampleCall, fileField } from "../examples.js";
import type { EmitContext, EmitResult, EmitStats, LanguagePack, PackGate } from "../pack.js";
import { vendorRuntime } from "../vendor.js";
import { bodyOptionsTypeOf, emitClient, optionsTypeOf } from "./client.js";
import { PY_SRC, PY_TESTS, pyLayout, type PyLayout } from "./layout.js";
import { emitModels } from "./models.js";
import { emitPackage } from "./package.js";
import { bindingOf, emitResources, resourceBases, type PyResources } from "./resources.js";
import { emitTests } from "./tests.js";
import { pyTyping } from "./typing.js";

import { emitApiMd } from "./apimd.js";
export { emitApiMd };

/** The `runtime` subject host: speaks the wirekit worker protocol, bindings of kind "adapter". */
export const PYTHON_VECTOR_HOST = "runtime/python/tests/vector_host.py";

export function countLines(text: string): number {
  let count = 0;
  for (const ch of text) if (ch === "\n") count += 1;
  return text.length && !text.endsWith("\n") ? count + 1 : count;
}

/** An __init__.py for every package directory under the import root that holds generated modules and has none. */
function packageMarkers(files: readonly KitFile[]): KitFile[] {
  const have = new Set(files.map((file) => file.path));
  const dirs = new Set<string>();
  for (const file of files) {
    if (!file.path.startsWith(`${PY_SRC}/`) || !file.path.endsWith(".py")) continue;
    for (let dir = file.path.slice(0, file.path.lastIndexOf("/")); dir.length > PY_SRC.length; dir = dir.slice(0, dir.lastIndexOf("/"))) dirs.add(dir);
  }
  const text = `${pyWriter.fileHeader}\n`;
  return [...dirs].sort().filter((dir) => !have.has(`${dir}/__init__.py`)).map((dir) => ({ path: `${dir}/__init__.py`, text: () => text }));
}

export interface PythonEmit extends EmitResult {
  readonly resources: PyResources;
  readonly layout: PyLayout;
  /** Planned type names Python cannot spell (a model bug): written out structurally instead of declared. */
}

export function emitPython(ctx: EmitContext): PythonEmit {
  const layout = pyLayout(ctx, ctx.types.modules.keys());
  const typing = pyTyping(ctx, layout);
  const models = emitModels(ctx, layout, typing);
  const bases = resourceBases(layout);
  const isModel = (id: string): boolean => ctx.graph.types.get(id as never)?.shape.kind === "object";
  const resources = emitResources(ctx, { layout, typing, optionsType: optionsTypeOf(layout), bodyOptionsType: bodyOptionsTypeOf(layout), bases, isModel, pythonLie: ctx.inputs.options.pythonLie });
  const client = emitClient(ctx, layout, resources, models.exports, typing);
  const tests = ctx.inputs.client.sdk?.tests === false ? [] : emitTests(ctx, layout, resources);
  const vendored = vendorRuntime(ctx.runtime, { runtime: `${PY_SRC}/${layout.pkg}/_runtime` }, client.constantsText, { tests: true, otel: false });
  const generated: KitFile[] = [...models.files.map(kitFile), kitFile(bases.file), ...resources.files.map(kitFile), ...client.files, ...vendored.files, ...client.userOwned];
  const files: KitFile[] = [...generated, ...packageMarkers(generated), ...tests];
  const resourcePaths = new Set(resources.files.map((file) => file.path));
  const modelPaths = new Set(models.files.map((file) => file.path));
  const emitted: EmittedSymbols = { target: "python", operations: resources.emitted };
  let stats: EmitStats | undefined;
  return {
    files,
    emitted,
    stamp: vendored.stamp,
    packageFiles: emitPackage(ctx, layout),
    get apiMd(): string {
      return emitApiMd(ctx, resources.methods);
    },
    resources,
    layout,
    // Rendering every file to count it: read only when the stats stamp is written.
    get stats(): EmitStats {
      if (stats) return stats;
      let resourceLines = 0;
      let modelLines = 0;
      let largest = { path: "", lines: 0 };
      for (const file of files) {
        const lines = countLines(file.text());
        if (resourcePaths.has(file.path)) resourceLines += lines;
        if (modelPaths.has(file.path)) modelLines += lines;
        if (lines > largest.lines) largest = { path: file.path, lines };
      }
      stats = { operations: resources.emitted.length, resourceLines, modelLines, files: files.length, largestFile: largest };
      return stats;
    },
  };
}

function exampleOf(ctx: EmitContext, key: Parameters<LanguagePack["example"]>[1]): string {
  const contract = ctx.model.operations.get(key);
  const python = contract?.names.python;
  if (!contract || !python) throw new Error(`python pack: ${key} has no Python method`);
  const example = exampleCall(contract);
  const literal = (value: JsonValue): string => renderPart(pyWriter.literal(value), pyWriter);
  const args: string[] = [];
  let pathIndex = 0;
  for (const field of contract.fields) {
    const name = field.symbols.python?.name;
    if (!name || field.in === "body") continue;
    if (field.in === "path") {
      const value = example.path[pathIndex++];
      if (value !== undefined) args.push(literal(value));
      continue;
    }
    const value = example.params[field.id];
    if (value !== undefined) args.push(`${name}=${literal(value)}`);
  }
  if (contract.body && example.body !== undefined) {
    if (contract.body.mode === "value") {
      const whole = contract.fields.find((field) => field.id === "body")?.symbols.python?.name;
      // A raw bytes body is bytes: the runtime refuses a str for it.
      const bytes = contract.body.encoding === "bytes" && typeof example.body === "string";
      if (whole) args.push(`${whole}=${literal(example.body)}${bytes ? ".encode()" : ""}`);
    } else if (example.body && typeof example.body === "object" && !Array.isArray(example.body)) {
      const body = example.body as Readonly<Record<string, JsonValue>>;
      // A multipart file field's text is a file named after the field, the part the contract sends for it.
      const file = (wire: string, value: JsonValue): string => (typeof value === "string" ? `Upload(${literal(value)}.encode(), ${literal(wire)})` : literal(value));
      for (const field of contract.fields) {
        const name = field.symbols.python?.name;
        const value = body[field.wire];
        if (field.in !== "body" || !name || value === undefined) continue;
        const files = contract.body.encoding === "multipart" ? fileField(ctx, field.type) : undefined;
        const text = files === "one" ? file(field.wire, value)
          : files === "many" && Array.isArray(value) ? `[${value.map((item) => file(field.wire, item)).join(", ")}]`
          : literal(value);
        args.push(`${name}=${text}`);
      }
      // The members no field names (an open body schema) go in extra_body, which the runtime merges into the JSON body.
      const named = new Set(contract.fields.filter((field) => field.in === "body").map((field) => field.wire));
      const extra = Object.entries(body).filter(([key, item]) => !named.has(key) && item !== undefined);
      if (contract.body.encoding === "json" && extra.length) args.push(`extra_body=${literal(Object.fromEntries(extra))}`);
    }
  }
  return `client.${python.path.join(".")}(${args.join(", ")})`;
}

const requireHere = createRequire(import.meta.url);

/**
 * The runtime dependencies the gates resolve, pinned to the versions runtime/python/uv.lock tests against, so a gate
 * run is reproducible and never picks up a new release (DECISIONS.md 2026-11-26: generate may reach PyPI once, then
 * runs from the uv cache; UV_OFFLINE=1 keeps it offline).
 */
export const PYTHON_GATE_DEPENDENCIES: readonly string[] = ["typing-extensions==4.16.0", "httpx==0.28.1", "pydantic==2.13.5"];

/** The uv interpreter command with the pinned runtime dependencies and `extra` packages; `tail` replaces `python`. */
function uvPython(floor: string, extra: readonly string[] = [], tail: readonly string[] = ["python", "-I", "-B"]): { command: string; args: string[] } {
  const base = pythonArgv(floor, false);
  const at = base.args.indexOf("python");
  // --no-project: the kit's own pyproject.toml is not built or installed; src/ is put on the path by each gate.
  // -I: the kit directory is never on the path by accident (a module there cannot shadow an import); -B: no
  // bytecode is written into the user's output tree.
  return { command: base.command, args: [...base.args.slice(0, at), ...[...PYTHON_GATE_DEPENDENCIES, ...extra].flatMap((name) => ["--with", name]), ...tail] };
}

/**
 * Every module of the package compiled from source in memory (no .pyc, nothing run): a syntax error fails it.
 * With `importing`, each module is then imported, so a resource or type module that fails at import fails the
 * gate (resources load lazily, so importing only the package root would miss them); that runs the generated
 * code and needs httpx and pydantic, so it is the fast level's, never the default's.
 */
function everyModule(top: string, importing: boolean): string {
  return [
    "import importlib, os, pathlib, sys",
    `root = os.path.abspath(${JSON.stringify(PY_SRC)})`,
    "sys.path.insert(0, root)",
    "names = []",
    `for folder, dirs, files in os.walk(os.path.join(root, ${JSON.stringify(top)})):`,
    "    dirs[:] = sorted(d for d in dirs if d != '__pycache__')",
    "    for name in sorted(files):",
    "        if not name.endswith('.py'):",
    "            continue",
    "        path = os.path.join(folder, name)",
    "        with open(path, 'rb') as handle:",
    "            compile(handle.read(), path, 'exec')",
    "        parts = pathlib.PurePath(os.path.relpath(path, root)).with_suffix('').parts",
    "        names.append('.'.join(parts[:-1] if parts[-1] == '__init__' else parts))",
    ...(importing ? ["for name in names:", "    importlib.import_module(name)"] : []),
  ].join("\n");
}

/** The pinned pyright Lockstep depends on, or undefined where it is not installed (the full gate then has no pyright step). */
function pyrightEntry(): string | undefined {
  try {
    return requireHere.resolve("pyright");
  } catch {
    return undefined;
  }
}

/**
 * The interpreter of the floor through uv, offline and with nothing installed: compile() needs no package. uv
 * downloads no Python under --offline; a machine without that interpreter skips the gate (`unavailable`).
 */
function offlinePython(floor: string): { command: string; args: string[] } {
  const base = pythonArgv(floor, false);
  return { command: base.command, args: [base.args[0]!, "--offline", ...base.args.slice(1)] };
}

const NO_INTERPRETER = "No interpreter found";

/** Toolchain commands for a written kit (design-pr6 5.15). Pure: builds the list, runs nothing. */
export function pythonGates(kitDir: string, importName: string, floor = "3.9"): PackGate[] {
  const python = uvPython(floor);
  const offline = offlinePython(floor);
  const tested = uvPython(floor, ["pytest==8.3.5"]);
  // pyright (the pinned copy Lockstep depends on) picks the interpreter uv puts first on PATH, so the dependencies resolve.
  const entry = pyrightEntry();
  const pyright = entry ? uvPython(floor, [], [process.execPath, entry, "-p", "pyproject.toml"]) : undefined;
  const top = importName.includes(".") ? importName.slice(0, importName.indexOf(".")) : importName;
  return [
    // Compiled in memory, never to .pyc in the user's tree, offline; then (fast) every module imported, not only the package root.
    { id: "py-compile", command: offline.command, args: [...offline.args, "-c", everyModule(top, false)], cwd: kitDir, timeoutMs: 120_000, level: "offline", unavailable: NO_INTERPRETER },
    { id: "py-import", command: python.command, args: [...python.args, "-c", everyModule(top, true)], cwd: kitDir, timeoutMs: 120_000, level: "fast" },
    ...(pyright ? [{ id: "pyright", command: pyright.command, args: pyright.args, cwd: kitDir, timeoutMs: 600_000, level: "full" as const }] : []),
    { id: "pytest", command: tested.command, args: [...tested.args, "-m", "pytest", "-q", "-p", "no:cacheprovider", PY_TESTS], cwd: kitDir, timeoutMs: 600_000, level: "full" },
  ];
}

export const pythonPack: LanguagePack = {
  id: "python",
  profile: PROFILES.python,
  writer: pyWriter,
  emit: emitPython,
  example: exampleOf,
  binding(ctx, key) {
    const contract = ctx.model.operations.get(key);
    if (!contract?.names.python) throw new Error(`python pack: ${key} has no Python method`);
    return bindingOf(contract);
  },
  gates(kitDir, identity) {
    return pythonGates(kitDir, identity.packages.pyImport);
  },
  vectors: {
    targets: ["python", "python-async"],
    runtimeHost(packageRootDir: string, scratch: string, target?) {
      // The runtime package imports as `lockstep_runtime` from runtime/python, with httpx and pydantic beside it.
      const { command, args } = pythonArgv(undefined, true);
      return {
        command,
        args: [...args, join(packageRootDir, PYTHON_VECTOR_HOST), "--mode", target === "python-async" ? "async" : "sync", "--scratch", scratch],
        cwd: scratch,
        env: isolatedPythonEnv({ pythonPath: join(packageRootDir, "runtime/python") }),
      };
    },
  },
};
