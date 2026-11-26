// Read a source inside a worker thread with a deadline and a memory cap, so a reader that throws,
// runs out of memory or never ends becomes a typed abstain ("reader-failed", "timeout") instead of a
// crashed or hung command. Workers are kept warm between reads and replaced after any failure.
// The worker loads src/read/worker.js from the build; when this module runs from TypeScript source
// (vitest), the worker loads worker.ts through a TypeScript transpile hook instead.
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { indexWitness, type WitnessData } from "./claims/witness.js";
import type { ReadOptions, ReadResult } from "./index.js";
import type { AbstainReason, SdkModel } from "./model.js";
import { specViewData, type SpecViewData } from "./spec-data.js";

export interface IsolatedReadOptions extends ReadOptions {
  /** Default 60 000. The read is stopped and the source abstains with "timeout" when it passes. */
  deadlineMs?: number;
  /** Default 1024. The worker's old-generation heap; running out abstains with "reader-failed". */
  maxHeapMb?: number;
}

export const DEFAULT_DEADLINE_MS = 60_000;
export const DEFAULT_MAX_HEAP_MB = 1024;

/** What the worker is sent: options with the reference reduced to data a worker can receive. */
export interface ReadJob {
  type: "read";
  id: number;
  root: string;
  /** A spec reference travels as its parsed operation rows (SpecViewData): a worker never parses the spec again. */
  options: Omit<ReadOptions, "reference"> & { reference?: Exclude<ReadOptions["reference"], { kind: "spec" }> | { kind: "spec-data"; view: SpecViewData } };
}

export type ReadReply =
  | { type: "done"; id: number; model: SdkModel; witness: WitnessData; declaredPaths?: string[] }
  | { type: "failed"; id: number; message: string }
  /** A subprocess the read started (running) or that ended: killed when the worker is ended before it answers. */
  | { type: "child"; id: number; pid: number; running: boolean }
  | { type: "fatal"; message: string };

const SELF = fileURLToPath(import.meta.url);
const FROM_SOURCE = SELF.endsWith(".ts");

/**
 * The worker's bootstrap. It runs as CommonJS (eval), so it can install a synchronous module hook first:
 * from TypeScript source, relative ".js" imports resolve to the ".ts" file and are transpiled with the
 * TypeScript compiler the package already depends on. From the build it only imports worker.js.
 */
const BOOTSTRAP = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  // Node's code cache for the modules the reader loads (the 9 MB TypeScript compiler most of all): a warm start
  // skips compiling them again. Under the OS temp folder; Node checks each entry against its source.
  try {
    require("node:module").enableCompileCache?.();
  } catch {}
  if (workerData.typescript) {
    const { registerHooks } = require("node:module");
    const { existsSync, readFileSync } = require("node:fs");
    const { fileURLToPath, pathToFileURL } = require("node:url");
    const ts = require(workerData.typescript);
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (context.parentURL && context.parentURL.startsWith("file:") && context.parentURL.endsWith(".ts") && /^\.\.?\//.test(specifier) && specifier.endsWith(".js")) {
          const candidate = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
          if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url.startsWith("file:") && url.endsWith(".ts")) {
          const fileName = fileURLToPath(url);
          const output = ts.transpileModule(readFileSync(fileName, "utf8"), {
            fileName,
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
          });
          return { format: "module", source: output.outputText, shortCircuit: true };
        }
        return nextLoad(url, context);
      },
    });
  }
  await import(workerData.entryUrl);
})().catch((error) => parentPort.postMessage({ type: "fatal", message: String((error && error.stack) || error) }));
`;

interface Slot {
  worker: Worker;
  heapMb: number;
}

const idle: Slot[] = [];
let running = 0;
const waiting: Array<() => void> = [];
const LIMIT = Math.max(2, Math.min(8, availableParallelism() - 1));
let nextId = 1;

/** The worker module next to this one: worker.js in the build, worker.ts when running from source. */
function entryUrl(): URL {
  return new URL(FROM_SOURCE ? "./worker.ts" : "./worker.js", import.meta.url);
}

/**
 * A thread that loads one module of the reader, named relative to this file without its extension
 * ("./graph/declared-thread"), with `data` as its workerData. From TypeScript source it loads the .ts file
 * through the same transpile hook the reader's worker uses.
 */
export function startThread(module: string, data: Record<string, unknown>, heapMb: number): Worker {
  const entry = new URL(`${module}${FROM_SOURCE ? ".ts" : ".js"}`, import.meta.url);
  const typescript = FROM_SOURCE ? createRequire(import.meta.url).resolve("typescript") : undefined;
  return new Worker(BOOTSTRAP, {
    eval: true,
    workerData: { ...data, entryUrl: entry.href, ...(typescript ? { typescript } : {}) },
    resourceLimits: { maxOldGenerationSizeMb: heapMb },
    env: SHARE_ENV,
    stdout: false,
    stderr: false,
  });
}

function spawnSlot(heapMb: number): Slot {
  const entry = entryUrl();
  const typescript = FROM_SOURCE ? createRequire(import.meta.url).resolve("typescript") : undefined;
  const worker = new Worker(BOOTSTRAP, {
    eval: true,
    workerData: { entryUrl: entry.href, lockstepReader: true, ...(typescript ? { typescript } : {}) },
    resourceLimits: { maxOldGenerationSizeMb: heapMb },
    // The worker shares this thread's environment instead of copying it when it starts: a worker started
    // before the CLI cut the environment down to its allowlist reads, and hands a child (python3), what this
    // thread holds when the read is asked for.
    env: SHARE_ENV,

    stdout: false,
    stderr: false,
  });
  const slot: Slot = { worker, heapMb };
  // A worker that dies while idle is never handed a job, and its error is not an uncaught one of this thread.
  const drop = (): void => {
    const at = idle.indexOf(slot);
    if (at !== -1) idle.splice(at, 1);
  };
  worker.once("exit", drop);
  worker.on("error", drop);
  return slot;
}

/**
 * Start a worker now, before a read is asked for: it loads the reader (about 60 ms) while this thread loads
 * the command that will ask. The CLI entry calls it for the commands that read a source. The worker waits
 * idle and never keeps the process alive; the first read with this heap size takes it.
 */
export function warmReader(maxHeapMb: number = DEFAULT_MAX_HEAP_MB): void {
  if (running > 0 || idle.some((slot) => slot.heapMb === maxHeapMb)) return;
  const slot = spawnSlot(maxHeapMb);
  slot.worker.unref();
  idle.push(slot);
}

async function acquire(heapMb: number): Promise<Slot> {
  while (running >= LIMIT) await new Promise<void>((resolveTurn) => waiting.push(resolveTurn));
  running += 1;
  const at = idle.findIndex((slot) => slot.heapMb === heapMb);
  const slot = at === -1 ? spawnSlot(heapMb) : idle.splice(at, 1)[0]!;
  slot.worker.ref();
  return slot;
}

function release(slot: Slot | undefined, keep: boolean): void {
  running -= 1;
  if (slot) {
    if (keep) {
      // An idle worker never keeps the process alive.
      slot.worker.unref();
      idle.push(slot);
    } else {
      void slot.worker.terminate();
    }
  }
  waiting.shift()?.();
}

/** The model of a source the reader could not finish: the identity known without reading it, and the reason. */
function failedModel(root: string, options: ReadOptions, abstain: AbstainReason, ms: number): SdkModel {
  return {
    schema: "lockstep.sdk-model/v1",
    source: root,
    label: options.label ?? basename(resolve(root)),
    kind: options.kind ?? "sdk",
    languages: [],
    requests: [],
    methods: [],
    unread: [],
    skipped: [],
    regions: [],
    graphShare: 0,
    sites: { graph: 0, package: 0, witnessedUnread: 0 },
    abstain,
    producers: [],
    stats: { files: 0, bytes: 0, ms },
    notes: [],
  };
}

function jobOptions(options: ReadOptions): ReadJob["options"] {
  // A function cannot cross to the worker; worker.ts sets its own onChild.
  const { reference, onChild: _onChild, ...rest } = options;
  void _onChild;
  if (!reference) return rest;
  if (reference.kind === "spec") return { ...rest, reference: { kind: "spec-data", view: specViewData(reference.view) } };
  return { ...rest, reference };
}

/**
 * Same as readSdk, inside a worker thread. Never rejects for a reader failure: a throw, an out-of-memory
 * or a passed deadline returns a model with abstain "reader-failed" or "timeout" and the identity fields
 * that are known without reading (source, label, kind).
 */
export async function readSdkIsolated(root: string, options: IsolatedReadOptions = {}): Promise<ReadResult> {
  const { deadlineMs = DEFAULT_DEADLINE_MS, maxHeapMb = DEFAULT_MAX_HEAP_MB, ...read } = options;
  const slot = await acquire(maxHeapMb);
  const started = Date.now();
  const id = nextId++;
  const ms = (): number => Date.now() - started;
  const empty = indexWitness({ hits: [], pathLike: [] });
  return new Promise<ReadResult>((resolveRead) => {
    let settled = false;
    /** Subprocesses of this read still running; a worker ended before it answers cannot stop them itself. */
    const children = new Set<number>();
    const finish = (result: ReadResult, keep: boolean): void => {
      if (settled) return;
      settled = true;
      if (!keep) {
        for (const pid of children) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Already gone.
          }
        }
      }
      clearTimeout(timer);
      slot.worker.off("message", onMessage);
      slot.worker.off("error", onError);
      slot.worker.off("exit", onExit);
      release(slot, keep);
      resolveRead(result);
    };
    const fail = (code: "reader-failed" | "timeout", detail: string): void => finish({ model: failedModel(root, read, { code, detail, evidence: [] }, ms()), witness: empty }, false);
    const onMessage = (message: ReadReply): void => {
      if (message.type === "fatal") return fail("reader-failed", `the reader could not start: ${message.message.split("\n")[0]}`);
      if (message.id !== id) return;
      if (message.type === "child") {
        if (message.running) children.add(message.pid);
        else children.delete(message.pid);
        return;
      }
      if (message.type === "failed") return fail("reader-failed", message.message);
      finish({ model: message.model, witness: indexWitness(message.witness), ...(message.declaredPaths ? { declaredPaths: message.declaredPaths } : {}) }, true);
    };
    const onError = (error: Error): void => {
      const outOfMemory = (error as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY";
      fail("reader-failed", outOfMemory ? `the reader ran out of memory (${maxHeapMb} MB heap)` : `the reader crashed: ${error.message}`);
    };
    const onExit = (code: number): void => fail("reader-failed", `the reader exited with code ${code} before it answered`);
    const limit = deadlineMs >= 1000 ? `${Math.round(deadlineMs / 1000)} s` : `${deadlineMs} ms`;
    const timer = setTimeout(() => fail("timeout", `the read did not finish within ${limit}`), deadlineMs);
    slot.worker.on("message", onMessage);
    slot.worker.on("error", onError);
    slot.worker.on("exit", onExit);
    const job: ReadJob = { type: "read", id, root, options: jobOptions(read) };
    try {
      slot.worker.postMessage(job);
    } catch (error) {
      fail("reader-failed", `the read could not be sent to the reader: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
