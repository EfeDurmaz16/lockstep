/**
 * Lets the worker's event loop turn once before each test, and names a test that holds it too long.
 *
 * Vitest runs the tests of a file one after another through promises. When every test in a file is synchronous
 * (sdk-quality-surface, sdk-quality-gate), the loop never reaches its timer or I/O phase between them, so the
 * whole file is one blocked stretch: 72 s and 98 s in the 2026-12-01 run. The worker's RPC replies wait behind
 * it, and birpc's 60 s timer fails the call ("[vitest-worker]: Timeout calling onTaskUpdate"), which makes the
 * run exit 1 with every test green. One setImmediate per test lets those replies in, so a blocked stretch is
 * one test long, not one file long. A single test that blocks for a minute still fails the run, as it should.
 *
 * That error names no test. A stretch longer than half the limit is written to the log with the tests it
 * spanned, so the next one is found by name before it fails a run (ts-typecheck's corpus loop held a CI
 * runner 61 to 74 s and was found by comparing 21 runs).
 */
import { beforeEach } from "vitest";

// Taken before any test can install fake timers (vi.useFakeTimers replaces setImmediate and setInterval).
const realSetImmediate = globalThis.setImmediate;
const realSetInterval = globalThis.setInterval;
const now = performance.now.bind(performance);

const NAME_STRETCH_MS = 30_000;
let lastTurn = now();
let running = "";
/** The test running at the last turn of the loop, and the tests started since. */
let spanned: string[] = [];
realSetInterval(() => {
  const at = now();
  const held = at - lastTurn;
  lastTurn = at;
  if (held > NAME_STRETCH_MS) {
    const names = [...new Set(spanned)].join("; ") || "collecting the file";
    console.warn(`[event loop] held ${(held / 1000).toFixed(1)} s by: ${names}. The worker's RPC to vitest times out at 60 s: run this work in a child process, split it, or yield inside it.`);
  }
  spanned = running ? [running] : [];
}, 1_000).unref();

beforeEach(async (context) => {
  await new Promise<void>((resolve) => realSetImmediate(() => resolve()));
  running = `${context.task.file.name} > ${context.task.name}`;
  spanned.push(running);
});
