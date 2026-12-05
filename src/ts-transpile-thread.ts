/**
 * The TypeScript compiler on a worker thread, for generate (src/ts-transpile.ts starts it before the generation
 * modules load). The thread loads the compiler while the spec is read, then compiles the kit's TypeScript modules
 * to JavaScript and declarations (the transpile jobs of src/ts-sdk-modules.ts and src/package-artifacts.ts) while
 * the main thread renders the rest of the kit, and answers the file system questions of the early typecheck
 * (src/emit/ts-check.ts), so generate's own thread never loads the compiler.
 *
 * Self-contained on purpose, as src/emit/ts-check-child.ts is: it imports only node built-ins and the compiler, so
 * the compiled dist/ module runs as is, and under the test runner the TypeScript source runs with its types
 * stripped. The same functions run on the main thread when no worker runs (transpileJob, observationsHold).
 *
 * Protocol. workerData is { lockstepTranspile: true, port, posted }. The main thread posts on `port`:
 *   { kind: "batch", batch, claim, jobs }  every worker gets every batch; each takes the next job index from the
 *                                          shared `claim` counter, so the jobs spread over the workers as they
 *                                          free up. Each answer is { kind: "job", batch, index, text } or
 *                                          { ..., error }.
 *   { kind: "holds", id, observed }        answered { kind: "holds", id, ok } (or { ..., error }).
 * After each answer the worker adds one to the shared `posted` counter and wakes the main thread, which may be
 * blocked in Atomics.wait for a batch (generation is synchronous).
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { workerData, type MessagePort } from "node:worker_threads";
import type * as TypeScript from "typescript";

/** One compiler pass over one module: a declaration, or JavaScript in one module format. */
export interface TranspileJob {
  readonly source: string;
  readonly fileName: string;
  readonly emit: "declaration" | "esnext" | "nodenext" | "commonjs";
  readonly verbatimModuleSyntax?: boolean;
}

/**
 * The job's output text. Diagnostics are not asked for (the strict gate checks the kit); JSDoc is parsed as tsc's
 * own command line parses it (ParseForTypeErrors), which changes no emitted byte: emit copies comments from the
 * source text, never from the parsed JSDoc.
 */
export function transpileJob(ts: typeof TypeScript, job: TranspileJob): string {
  const target = ts.ScriptTarget.ES2022;
  const jsDocParsingMode = ts.JSDocParsingMode.ParseForTypeErrors;
  if (job.emit === "declaration") {
    return ts.transpileDeclaration(job.source, { compilerOptions: { target }, fileName: job.fileName, reportDiagnostics: false, jsDocParsingMode }).outputText;
  }
  const module = job.emit === "esnext" ? ts.ModuleKind.ESNext : job.emit === "nodenext" ? ts.ModuleKind.NodeNext : ts.ModuleKind.CommonJS;
  const compilerOptions = { module, target, ...(job.verbatimModuleSyntax ? { verbatimModuleSyntax: true } : {}) };
  return ts.transpileModule(job.source, { compilerOptions, fileName: job.fileName, reportDiagnostics: false, jsDocParsingMode }).outputText;
}

/** An answer an early typecheck process got from the file system: [kind, absolute path, answer] (ts-check-child.ts). */
export type Observation = readonly [kind: "file" | "read" | "dir" | "dirs" | "realpath", path: string, answer: string];

/** True when the file system now gives every answer, asked through the compiler's own file system calls. */
export function observationsHold(ts: typeof TypeScript, observed: readonly Observation[]): boolean {
  const system = ts.sys;
  return observed.every(([kind, path, answer]) => {
    switch (kind) {
      case "file":
        return String(system.fileExists(path)) === answer;
      case "read": {
        const text = system.readFile(path);
        return (text === undefined ? "" : `=${createHash("sha256").update(text).digest("hex")}`) === answer;
      }
      case "dir":
        return String(system.directoryExists(path)) === answer;
      case "dirs":
        return JSON.stringify(system.getDirectories(path)) === answer;
      case "realpath":
        return (system.realpath?.(path) ?? path) === answer;
      default:
        return false;
    }
  });
}

export type ToWorker =
  | { readonly kind: "batch"; readonly batch: number; readonly claim: Int32Array; readonly jobs: readonly TranspileJob[] }
  | { readonly kind: "holds"; readonly id: number; readonly observed: readonly Observation[] };

export type FromWorker =
  | { readonly kind: "job"; readonly batch: number; readonly index: number; readonly text?: string; readonly error?: string }
  | { readonly kind: "holds"; readonly id: number; readonly ok?: boolean; readonly error?: string };

export interface WorkerInput {
  /** Marks the data as this module's: a worker of another module (the test runner's) has other data. */
  readonly lockstepTranspile: true;
  readonly port: MessagePort;
  readonly posted: Int32Array;
}

function serve(input: WorkerInput): void {
  const { port, posted } = input;
  let compiler: typeof TypeScript | Error | undefined;
  const ts = (): typeof TypeScript => {
    if (compiler === undefined) {
      try {
        compiler = createRequire(import.meta.url)("typescript") as typeof TypeScript;
      } catch (error) {
        compiler = error instanceof Error ? error : new Error(String(error));
      }
    }
    if (compiler instanceof Error) throw compiler;
    return compiler;
  };
  const answer = (message: FromWorker): void => {
    port.postMessage(message);
    Atomics.add(posted, 0, 1);
    Atomics.notify(posted, 0);
  };
  const failure = (error: unknown): string => (error instanceof Error ? error.message : String(error));
  port.on("message", (message: ToWorker) => {
    if (message.kind === "holds") {
      try {
        answer({ kind: "holds", id: message.id, ok: observationsHold(ts(), message.observed) });
      } catch (error) {
        answer({ kind: "holds", id: message.id, error: failure(error) });
      }
      return;
    }
    for (;;) {
      const index = Atomics.add(message.claim, 0, 1);
      if (index >= message.jobs.length) return;
      try {
        answer({ kind: "job", batch: message.batch, index, text: transpileJob(ts(), message.jobs[index]!) });
      } catch (error) {
        answer({ kind: "job", batch: message.batch, index, error: failure(error) });
      }
    }
  });
  // Load the compiler now, while the main thread reads the spec, not when the first job comes.
  try {
    ts();
  } catch {
    // Every job then answers with the error, and the main thread compiles it itself.
  }
}

const input = workerData as Partial<WorkerInput> | null | undefined;
if (input?.lockstepTranspile === true && input.port && input.posted) serve(input as WorkerInput);
