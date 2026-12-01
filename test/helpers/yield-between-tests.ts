/**
 * Lets the worker's event loop turn once before each test.
 *
 * Vitest runs the tests of a file one after another through promises. When every test in a file is synchronous
 * (sdk-quality-surface, sdk-quality-gate), the loop never reaches its timer or I/O phase between them, so the
 * whole file is one blocked stretch: 72 s and 98 s in the 2026-12-01 run. The worker's RPC replies wait behind
 * it, and birpc's 60 s timer fails the call ("[vitest-worker]: Timeout calling onTaskUpdate"), which makes the
 * run exit 1 with every test green. One setImmediate per test lets those replies in, so a blocked stretch is
 * one test long, not one file long. A single test that blocks for a minute still fails the run, as it should.
 */
import { beforeEach } from "vitest";

// Taken before any test can install fake timers (vi.useFakeTimers replaces setImmediate).
const realSetImmediate = globalThis.setImmediate;

beforeEach(() => new Promise<void>((resolve) => realSetImmediate(() => resolve())));
