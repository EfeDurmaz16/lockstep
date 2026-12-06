/**
 * The columns a wirekit host runs: ts, python and python-async load the kit's examples adapter
 * (examples/<lang>/_adapter) and call it with each example id as the operation key; go runs the example host
 * goExampleHostSource builds once per kit; cli and mcp (cli.ts, mcp.ts) bind each example id to its printed line or
 * call. Each column's host starts on its first example and lives until the job ends.
 */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { programPath } from "../../examples/catalog.js";
import type { ExampleId } from "../../examples/types.js";
import { loadSpecFor, type SurfaceName } from "../../surface/manifest.js";
import { goHost } from "../../wirekit/hosts/go.js";
import type { HostProgram } from "../../wirekit/hosts/index.js";
import { WirekitError, type CallArgs, type OpBinding } from "../../wirekit/protocol.js";
import { startWorker, type LoadSpec, type WorkerClient } from "../../wirekit/worker.js";
import type { ParityCase } from "../evidence.js";
import type { ParityKit } from "../kit.js";
import type { ParitySurface } from "../types.js";
import { excludedBecause, LANG_OF, message, withBasePath, type Driver, type DriverContext, type DriverResult } from "./driver.js";

/** How a host column calls one example: its binding and arguments, or why it cannot. */
export interface HostPlan {
  surface: Exclude<ParitySurface, "http">;
  /** The load without bindings: entry, client, credentials, env, the adapter or host program. */
  spec: Omit<LoadSpec, "bindings">;
  bind(example: ParityCase): { binding: OpBinding; args: Partial<CallArgs> } | { refused: string };
}

/** The client option a kit takes its credential in when the manifest names no environment name for it. */
const CREDENTIAL_OPTION: Readonly<Record<SurfaceName, string>> = Object.freeze({ ts: "apiKey", python: "api_key", go: "apiKey", cli: "apiKey", mcp: "apiKey" });

/** The credential as the kit's own environment name when the manifest gives one, else as the client option. */
export function credentialOf(kit: ParityKit, surface: SurfaceName, credential: string): Pick<LoadSpec, "credentials" | "env"> {
  const name = kit.manifest.env[surface]?.credential;
  return name ? { credentials: {}, env: { [name]: credential } } : { credentials: { [CREDENTIAL_OPTION[surface]]: credential } };
}

const SURFACE_OF: Readonly<Record<Exclude<ParitySurface, "http">, SurfaceName>> = Object.freeze({ ts: "ts", python: "python", "python-async": "python", go: "go", cli: "cli", mcp: "mcp" });

/** One host column on one job's server. */
export function hostDriver(context: DriverContext, plan: HostPlan, examples: readonly ParityCase[]): Driver {
  const lang = LANG_OF[plan.surface];
  const planned = new Map<ExampleId, { binding: OpBinding; args: Partial<CallArgs> } | { refused: string }>();
  for (const example of examples) if (!excludedBecause(example, lang)) planned.set(example.entry.id, plan.bind(example));
  const bindings: Record<string, OpBinding> = {};
  for (const [id, bound] of planned) if ("binding" in bound) bindings[id] = bound.binding;
  const spec: LoadSpec = { ...plan.spec, bindings };

  let started: Promise<{ worker: WorkerClient; missing: Set<string> } | { failed: DriverResult }> | undefined;
  const start = (): NonNullable<typeof started> =>
    (started ??= (async () => {
      mkdirSync(context.scratch, { recursive: true });
      let worker: WorkerClient | undefined;
      try {
        worker = await startWorker(withBasePath(context.server, context.kit.basePath), spec, {
          scratch: context.scratch,
          cacheDir: context.goCacheDir,
          ...(context.callTimeoutMs !== undefined ? { callTimeoutMs: context.callTimeoutMs } : {}),
        });
        const loaded = await worker.load(spec);
        return { worker, missing: new Set(loaded.missing) };
      } catch (error) {
        await worker?.close().catch(() => undefined);
        const missingTool = error instanceof WirekitError && error.code === "toolchain-missing";
        return { failed: { kind: missingTool ? "not-run" : "error", detail: `the ${plan.surface} host did not start: ${message(error)}` } };
      }
    })());

  return {
    surface: plan.surface,
    // The worker names its own window after the call; the job's id is not needed here.
    async run(_callId: string, example: ParityCase): Promise<DriverResult> {
      const skipped = excludedBecause(example, lang);
      if (skipped) return { kind: "excluded", detail: skipped };
      const bound = planned.get(example.entry.id);
      if (!bound) return { kind: "error", detail: `${example.entry.id} was not planned` };
      if ("refused" in bound) return { kind: "error", detail: bound.refused };
      const host = await start();
      if ("failed" in host) return host.failed;
      if (host.missing.has(example.entry.id)) return { kind: "error", detail: `the ${plan.surface} host cannot call ${example.entry.id}: its binding did not resolve` };
      try {
        const result = await host.worker.call(example.entry.id, bound.args, "call", { script: example.script });
        return { kind: "ran", outcome: result.outcome, wire: result.wire, ms: result.ms };
      } catch (error) {
        return { kind: "error", detail: message(error) };
      }
    },
    async close() {
      const host = started ? await started : undefined;
      if (host && "worker" in host) await host.worker.close().catch(() => undefined);
    },
  };
}

/** The ts, python and python-async columns: the examples adapter of the language, one binding of kind adapter per example. */
export function adapterPlan(kit: ParityKit, surface: "ts" | "python" | "python-async", credential: string): HostPlan {
  const manifestSurface = SURFACE_OF[surface];
  const adapter = join(kit.kitDir, programPath(surface === "ts" ? "ts" : "python", "_adapter"));
  return {
    surface,
    spec: { ...loadSpecFor(kit.manifest, surface, kit.kitDir), adapter, ...credentialOf(kit, manifestSurface, credential) },
    bind: () => ({ binding: { kind: "adapter" }, args: {} }),
  };
}

/** The directory of the kit's Go examples module. */
export function goExamplesDir(kit: ParityKit): string {
  return join(kit.kitDir, dirname(programPath("go", "examples")));
}

/** The Go example host of a kit: built once, before any job starts. */
export async function goExampleProgram(kit: ParityKit, scratch: string, cacheDir: string): Promise<HostProgram> {
  const base = loadSpecFor(kit.manifest, "go", kit.kitDir);
  const program = await goHost({ entry: base.entry, ...(base.client?.export ? { client: { export: base.client.export } } : {}) }, scratch, cacheDir, goExamplesDir(kit));
  await program.prepare?.();
  return program;
}

/** The go column: the prebuilt example host, one binding of kind adapter per example. */
export function goPlan(kit: ParityKit, program: HostProgram, credential: string): HostPlan {
  return {
    surface: "go",
    spec: {
      ...loadSpecFor(kit.manifest, "go", kit.kitDir),
      ...credentialOf(kit, "go", credential),
      // Without cwd: each job's host runs in the job's own scratch.
      hostCommand: { command: program.command, args: program.args },
    },
    bind: () => ({ binding: { kind: "adapter" }, args: {} }),
  };
}
