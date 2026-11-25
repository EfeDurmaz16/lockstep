// The reader's worker thread: answers each read job from isolate.ts with the SdkModel and the
// witness as plain data. A throw is answered as "failed"; an out-of-memory or a deadline ends the
// thread, and isolate.ts turns that into the abstain.
import { parentPort, workerData } from "node:worker_threads";
import { witnessDataOf } from "./claims/witness.js";
import { readSdk, type ReadOptions } from "./index.js";
import type { ReadJob, ReadReply } from "./isolate.js";
import type { ReferenceModel } from "./reference.js";
import { specViewFromData } from "./spec-data.js";
import { referenceFromSpec } from "./reference.js";

function referenceOf(job: ReadJob): ReferenceModel | undefined {
  const reference = job.options.reference;
  if (!reference) return undefined;
  return reference.kind === "spec-data" ? referenceFromSpec(specViewFromData(reference.view)) : reference;
}

async function answer(job: ReadJob): Promise<ReadReply> {
  try {
    const reference = referenceOf(job);
    const { reference: _sent, ...rest } = job.options;
    void _sent;
    const options: ReadOptions = { ...rest, ...(reference ? { reference } : {}) };
    const result = await readSdk(job.root, options);
    return { type: "done", id: job.id, model: result.model, witness: witnessDataOf(result.witness), ...(result.declaredPaths ? { declaredPaths: result.declaredPaths } : {}) };
  } catch (error) {
    return { type: "failed", id: job.id, message: error instanceof Error ? `the reader failed: ${error.message}` : `the reader failed: ${String(error)}` };
  }
}

const port = parentPort;
if (port && (workerData as { lockstepReader?: boolean } | undefined)?.lockstepReader) {
  port.on("message", (job: ReadJob) => {
    if (job?.type !== "read") return;
    void answer(job).then((reply) => port.postMessage(reply));
  });
}
