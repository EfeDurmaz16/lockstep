// The declared surface of a package read in a thread of its own (index.ts declaredBeside): it builds a
// TypeScript program over the package's .d.ts files, which shares nothing with the lowering and the evaluator
// the reader runs meanwhile. Answers once with the surface, or with nothing when there is none.
import { parentPort, workerData } from "node:worker_threads";
import type { LanguageId } from "../../lang.js";
import { declaredSurface } from "./entry.js";

const job = (workerData as { lockstepDeclared?: { root: string; language: LanguageId } } | undefined)?.lockstepDeclared;
if (parentPort && job) parentPort.postMessage({ surface: declaredSurface(job.root, job.language) });
