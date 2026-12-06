// Runs a command module in this process, the way dispatch does, and returns what it printed.
// Test only. The engine and the commands under test are loaded from src (a build is not needed
// for them); the wirekit hosts a kit subject starts are the built ones (dist), as everywhere.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openContract } from "../../../src/contract/doc.js";
import type { CommandContext, CommandModule } from "../../../src/commands/registry.js";
import { createRuntimeContext } from "../../../src/runtime/context.js";
import { generateTempKit } from "../../../src/subjects/kit.js";
import { rewriteKitTable } from "../../helpers/kit-table.js";

export const REPO = resolve(import.meta.dirname, "..", "..", "..");
export const HARBOR = join(REPO, "examples", "harbor", "openapi.yaml");
/**
 * The planted lie: the SDKs and the CLI of the kit call /line-items where the spec says /items. The kit's
 * manifest still names the operation by the spec's key, so the subject is asked for it and the
 * request goes to the wrong path. (A kit generated from an edited spec is another thing: its
 * manifest has no binding for the true operation at all.)
 */
export const PLANTED_PATH = "/v1/orders/{id}/items";
export const PLANTED_OPERATION = "GET /v1/orders/{id}/items";
// The native kit names the route once per SDK, in the operation's descriptor (the list's comes first in each file).
// The contract CLI and MCP server (campaign 2 PR 7) run the TypeScript client from the descriptor the kit table
// carries (OperationRow.sdk.descriptor in agent/table), not from the SDK's resource file, so the table gets its own
// plant (plantTable); the row's own route, which names the spec's operation, is left as it is.
const PLANTS: ReadonlyArray<{ file: string; find: string; replace: string }> = [
  { file: "dist/sdk/resources/orders/items.mjs", find: '"path": "/v1/orders/{id}/items"', replace: '"path": "/v1/orders/{id}/line-items"' },
  { file: "src/harbor/resources/orders/items.py", find: '"path": "/v1/orders/{id}/items"', replace: '"path": "/v1/orders/{id}/line-items"' },
  { file: "go/orders_items.go", find: 'Path:   "/v1/orders/{id}/items"', replace: 'Path:   "/v1/orders/{id}/line-items"' },
];

export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
  json<T = unknown>(): T;
}

/** One command, in `cwd`, with its own cache root. Calls of `runCommand` must not overlap: the working directory is the process's. */
export async function runCommand(command: string, module: CommandModule, argv: string[], cwd: string, cacheDir: string): Promise<Ran> {
  const out: string[] = [];
  const err: string[] = [];
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const stderrWrite = process.stderr.write.bind(process.stderr);
  const before = process.cwd();
  const exitBefore = process.exitCode;
  process.chdir(cwd);
  process.stdout.write = ((chunk: string | Uint8Array) => (out.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")), true)) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => (err.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")), true)) as typeof process.stderr.write;
  let code: number;
  try {
    const runtime = createRuntimeContext({ cwd, processEnv: process.env, cacheDir });
    const ctx: CommandContext = { command, argv, stdout: process.stdout, stderr: process.stderr, runtime };
    const returned = await module.run(ctx);
    code = typeof returned === "number" ? returned : typeof process.exitCode === "number" ? process.exitCode : 0;
  } finally {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
    process.chdir(before);
    process.exitCode = exitBefore;
  }
  const stdout = out.join("");
  return { code, stdout, stderr: err.join(""), json: <T,>() => JSON.parse(stdout) as T };
}

export interface Projects {
  root: string;
  cache: string;
  /** A project whose ./kit is the kit generated from its spec. */
  truth: string;
  /** The same project with the lie planted in the kit's SDKs. */
  lying: string;
  remove(): void;
}

function project(dir: string, kitDir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "openapi.yaml"), readFileSync(HARBOR));
  writeFileSync(join(dir, "lockstep.yaml"), 'name: "harbor"\napi:\n  spec: ./openapi.yaml\ngenerate:\n  out: ./kit\n');
  cpSync(kitDir, join(dir, "kit"), { recursive: true });
}

/** Applies the planted lie to the kit in `dir`. Throws when a file no longer holds the text it replaces. */
export function plant(kitDir: string): void {
  // Every descriptor of the route (the list and the add of the items), as the SDK plants below edit every call.
  let planted = 0;
  rewriteKitTable(kitDir, (table) => {
    for (const row of table.operations) {
      if (row.sdk.descriptor.path !== PLANTED_PATH) continue;
      row.sdk.descriptor.path = "/v1/orders/{id}/line-items";
      planted += 1;
    }
  });
  if (!planted) throw new Error(`the kit table has no descriptor at ${PLANTED_PATH} (a stale fixture)`);
  for (const { file, find, replace } of PLANTS) {
    const path = join(kitDir, file);
    const text = readFileSync(path, "utf8");
    if (!text.includes(find)) throw new Error(`the planted edit ${JSON.stringify(find)} is not in ${file} (a stale fixture)`);
    writeFileSync(path, text.split(find).join(replace));
  }
}

/** Two Harbor projects with the same generated kit: one as generated, one with the lie planted in its SDKs. */
export async function makeProjects(prefix: string): Promise<Projects> {
  const root = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const cache = join(root, "cache");
  const runtime = createRuntimeContext({ cwd: root, processEnv: process.env, cacheDir: cache });
  try {
    const made = await generateTempKit(openContract(HARBOR), join(root, "empty"), { maxOmitted: "10%" }, runtime);
    if (!("kitDir" in made)) throw new Error(made.refused);
    const truth = join(root, "truth");
    const lying = join(root, "lying");
    project(truth, made.kitDir);
    project(lying, made.kitDir);
    plant(join(lying, "kit"));
    return { root, cache, truth, lying, remove: () => rmSync(root, { recursive: true, force: true }) };
  } finally {
    await runtime.workspace.dispose();
  }
}

/** Puts the true kit in the lying project: what `lockstep generate` on the spec does there. */
export function fix(projects: Projects): void {
  rmSync(join(projects.lying, "kit"), { recursive: true, force: true });
  cpSync(join(projects.truth, "kit"), join(projects.lying, "kit"), { recursive: true });
}

/**
 * A TypeScript SDK that is strict about what it reads: `customers.get` throws on a field it does
 * not know. Correct against today's spec, and broken by the first field the API adds.
 */
export function plantStrict(kitDir: string): void {
  const path = join(kitDir, "dist/sdk/resources/customers.mjs");
  const text = readFileSync(path, "utf8");
  const find = "this.#client.call(_OP_CUSTOMERS_GET, { path: [id] }, options);";
  if (!text.includes(find)) throw new Error("the strict edit is not in dist/sdk/resources/customers.mjs (a stale fixture)");
  const strict = '\nconst KNOWN = ["id", "email", "name", "phone", "created_at"];\nfunction strict(value) {\n    for (const key of Object.keys(value)) if (!KNOWN.includes(key)) throw new TypeError(`unknown field ${key}`);\n    return value;\n}\n';
  writeFileSync(path, `${text.split(find).join("this.#client.call(_OP_CUSTOMERS_GET, { path: [id] }, options).then(strict);")}${strict}`);
}

export function tool(name: string): boolean {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

/** Runs a shell line and returns its exit code and output. */
export function sh(line: string, cwd: string, env: Record<string, string> = {}): { status: number | null; output: string } {
  const done = spawnSync("/bin/sh", ["-c", line], { cwd, encoding: "utf8", env: { ...process.env, ...env }, timeout: 300_000 });
  return { status: done.status, output: `${done.stdout}${done.stderr}` };
}
