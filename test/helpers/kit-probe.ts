/**
 * Probes that read a generated kit through the tools a user has (design-pr6 6.8 class b): the TypeScript
 * compiler over a consumer file that imports the kit, Python importing the generated package, and the
 * kit's surface manifest. Nothing here reads the text of an emitted SDK file.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pythonArgv } from "../../src/python-floor.js";
import { strictTypeErrors } from "../../src/typecheck.js";
import { writeGenerated } from "../../src/write.js";
import { runAsync } from "./run-async.js";

/** Write a kit's files to a fresh folder. */
export function writeKit(files: Readonly<Record<string, string>>, label = "kit"): string {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-probe-${label}-`));
  writeGenerated(dir, { ...files });
  return dir;
}

/**
 * Strict tsc over a consumer file at the kit root (it imports `./sdk/index.ts`). Returns the diagnostics as
 * `line: message` rows, so an expectation of `[]` means the consumer compiles against the kit.
 */
export function tsProbe(dir: string, source: string, name = "probe.ts"): string[] {
  writeFileSync(join(dir, name), source);
  const errors = strictTypeErrors(dir, [name]);
  if (!errors) throw new Error("node types must be installed for this suite");
  return errors.map((row) => `${row.file}:${row.line} ${row.message}`);
}

/**
 * Run a Python script with the kit's `src` folder on the path (the generated package, imported as a user
 * imports it). The script prints one JSON value; that value is returned.
 */
export async function pyProbe(dir: string, script: string, env: Readonly<Record<string, string>> = {}): Promise<unknown> {
  // Asynchronous: the script may call a server that runs in this process.
  const { command, args } = pythonArgv(undefined, true);
  // --no-project: the kit's pyproject is not installed anywhere; the package is read from src/ as it is.
  const ran = await runAsync(command, [args[0]!, "--no-project", ...args.slice(1), "-c", script], {
    cwd: dir,
    env: { ...process.env, PYTHONPATH: join(dir, "src"), ...env },
    timeoutMs: 180_000,
  });
  if (ran.status !== 0) throw new Error(`python exited ${ran.status}\n${ran.stdout}\n${ran.stderr}`);
  const last = ran.stdout.trim().split("\n").at(-1) ?? "";
  return JSON.parse(last) as unknown;
}

export interface ManifestOperation {
  readonly key: string;
  readonly operationId?: string;
  readonly ts?: { readonly path: readonly string[] };
  readonly python?: { readonly path: readonly string[] };
  readonly go?: { readonly service: string; readonly method: string };
}

/** The operations of the kit's surface-manifest.v2.json. */
export function manifestOperations(files: Readonly<Record<string, string>>): ManifestOperation[] {
  const text = files["surface-manifest.v2.json"];
  if (!text) throw new Error("the kit has no surface-manifest.v2.json");
  return (JSON.parse(text) as { operations: ManifestOperation[] }).operations;
}

/** The type names the kit's surface-contract.json lists, per language. */
export function contractTypeNames(files: Readonly<Record<string, string>>, target: "ts" | "python" | "go"): Set<string> {
  const text = files["surface-contract.json"];
  if (!text) throw new Error("the kit has no surface-contract.json");
  const types = (JSON.parse(text) as { types: { names: Partial<Record<string, string>> }[] }).types;
  return new Set(types.map((row) => row.names[target]).filter((name): name is string => Boolean(name)));
}
