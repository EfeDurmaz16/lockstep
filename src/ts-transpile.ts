/**
 * Where generation's TypeScript transpiles run: on this thread (the default), or on worker threads generate starts
 * before it loads the generation modules (startTranspileWorkers, src/ts-transpile-thread.ts). The transpile
 * functions (src/ts-sdk-modules.ts, src/package-artifacts.ts) start their jobs as soon as the sources are rendered
 * and wait for the texts only where the kit needs them, so on the workers the compiler's load and the compiles
 * overlap the rest of generation. The output is the same text either way: the same compiler, the same function
 * (transpileJob) on the same inputs.
 *
 * The workers are process state, like the compiler typescript() loads: generate installs them for its run and
 * stops them when it ends. Every other command, and the tests, compile on this thread.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";
import { collectGrowth } from "./memory.js";
import { observationsHold, transpileJob, type FromWorker, type Observation, type ToWorker, type TranspileJob, type WorkerInput } from "./ts-transpile-thread.js";
import { typescript } from "./typescript-lazy.js";

export type { Observation, TranspileJob } from "./ts-transpile-thread.js";

/** Started jobs: the returned function blocks until every text is ready and returns them in job order. */
export type Started = () => readonly string[];

/** Compile on this thread when the texts are first asked for. */
function inProcess(jobs: readonly TranspileJob[]): Started {
  let texts: readonly string[] | undefined;
  return () =>
    (texts ??= jobs.map((job) => {
      // Each pass parses the whole source again and leaves the tree behind (src/memory.ts).
      collectGrowth();
      return transpileJob(typescript(), job);
    }));
}

interface Pool {
  start(jobs: readonly TranspileJob[]): Started;
  holds(observed: readonly Observation[]): Promise<boolean>;
  close(): void;
}

let pool: Pool | undefined;

/** Start transpile jobs: on the workers when generate started them, else on this thread when first waited for. */
export function startTranspiles(jobs: readonly TranspileJob[]): Started {
  return pool && jobs.length > 0 ? pool.start(jobs) : inProcess(jobs);
}

/** True when the file system still gives every answer, asked through the compiler's file system calls. */
export function observationsStillHold(observed: readonly Observation[]): Promise<boolean> {
  return pool ? pool.holds(observed) : Promise.resolve(observationsHold(typescript(), observed));
}

/** The worker module beside this one; under the test runner, the TypeScript source (types are stripped). */
function threadFile(): string | undefined {
  for (const name of ["ts-transpile-thread.js", "ts-transpile-thread.ts"]) {
    const path = fileURLToPath(new URL(`./${name}`, import.meta.url));
    if (existsSync(path)) return path;
  }
  return undefined;
}

/** A batch that has not answered within this long is compiled on this thread instead (a worker that died). */
const STALL_MS = 60_000;
/** The longest single sleep while waiting: a lost wake-up costs at most this. */
const SLICE_MS = 20;

/**
 * Start `count` transpile workers and send generation's transpiles to them until the returned function stops
 * them. A job a worker cannot do (its error, or no answer within STALL_MS) is done on this thread, so a broken
 * worker costs time, never a different text. Undefined when no worker could start.
 */
export function startTranspileWorkers(count: number): (() => void) | undefined {
  if (pool) return undefined;
  const file = threadFile();
  if (!file || count < 1) return undefined;
  const posted = new Int32Array(new SharedArrayBuffer(4));
  let alive = count;
  let broken = false;
  const ports: MessagePort[] = [];
  const workers: Worker[] = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const { port1, port2 } = new MessageChannel();
      const input: WorkerInput = { lockstepTranspile: true, port: port2, posted };
      const worker = new Worker(file, { workerData: input, transferList: [port2] });
      // A worker that fails is left alone: the others take its jobs, and once none is left they are compiled here.
      worker.on("error", () => undefined);
      worker.on("exit", () => {
        alive -= 1;
        if (alive === 0) broken = true;
      });
      worker.unref();
      workers.push(worker);
      ports.push(port1);
    }
  } catch {
    for (const worker of workers) void worker.terminate();
    for (const port of ports) port.close();
    return undefined;
  }
  let nextBatch = 0;
  let nextHolds = 0;
  const batches = new Map<number, { texts: (string | undefined)[]; errors: number; answered: number }>();
  const waiting = new Map<number, { resolve(ok: boolean): void; reject(error: Error): void }>();
  const handle = (message: FromWorker): void => {
    if (message.kind === "holds") {
      const entry = waiting.get(message.id);
      if (!entry) return;
      waiting.delete(message.id);
      if (message.error !== undefined || message.ok === undefined) entry.reject(new Error(message.error ?? "no answer"));
      else entry.resolve(message.ok);
      return;
    }
    const batch = batches.get(message.batch);
    if (!batch || batch.texts[message.index] !== undefined) return;
    batch.answered += 1;
    if (message.text === undefined) batch.errors += 1;
    else batch.texts[message.index] = message.text;
  };
  for (const port of ports) {
    port.on("message", handle);
    port.unref();
  }
  const drain = (): void => {
    for (const port of ports) {
      for (let got = receiveMessageOnPort(port); got; got = receiveMessageOnPort(port)) handle(got.message as FromWorker);
    }
  };
  pool = {
    start(jobs) {
      if (broken) return inProcess(jobs);
      const batch = nextBatch++;
      const entry = { texts: new Array<string | undefined>(jobs.length).fill(undefined), errors: 0, answered: 0 };
      batches.set(batch, entry);
      // Largest first, so the last job to finish is a small one.
      const order = jobs.map((job, index) => ({ job, index })).sort((left, right) => right.job.source.length - left.job.source.length);
      const claim = new Int32Array(new SharedArrayBuffer(4));
      const message: ToWorker = { kind: "batch", batch, claim, jobs: order.map((entry) => entry.job) };
      for (const port of ports) port.postMessage(message);
      let texts: readonly string[] | undefined;
      return () => {
        if (texts) return texts;
        const deadline = performance.now() + STALL_MS;
        for (;;) {
          drain();
          if (entry.answered >= jobs.length) break;
          const seen = Atomics.load(posted, 0);
          drain();
          if (entry.answered >= jobs.length) break;
          const left = deadline - performance.now();
          if (left <= 0) {
            broken = true;
            break;
          }
          Atomics.wait(posted, 0, seen, Math.min(left, SLICE_MS));
        }
        batches.delete(batch);
        // The answers came in the sorted order: put each text back at its job's index. A job with no text (an
        // error, a stalled worker) is compiled here, which throws the compiler's own error if it has one.
        const sorted = entry.texts;
        const out = new Array<string>(jobs.length);
        const missing: number[] = [];
        order.forEach(({ index }, position) => {
          const text = sorted[position];
          if (text === undefined) missing.push(index);
          else out[index] = text;
        });
        if (missing.length > 0) {
          const here = inProcess(missing.map((index) => jobs[index]!))();
          missing.forEach((index, position) => (out[index] = here[position]!));
        }
        return (texts = out);
      };
    },
    holds(observed) {
      if (broken) return Promise.resolve(observationsHold(typescript(), observed));
      const id = nextHolds++;
      let timer: NodeJS.Timeout | undefined;
      return new Promise<boolean>((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        // Asked once every transpile has been waited for, so the first worker is free.
        ports[0]!.postMessage({ kind: "holds", id, observed } satisfies ToWorker);
        timer = setTimeout(() => reject(new Error("no answer")), STALL_MS);
      })
        .catch(() => observationsHold(typescript(), observed))
        .finally(() => {
          waiting.delete(id);
          clearTimeout(timer);
        });
    },
    close() {
      pool = undefined;
      for (const port of ports) port.close();
      for (const worker of workers) void worker.terminate();
    },
  };
  return () => pool?.close();
}
