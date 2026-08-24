import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export function maxWorkersFor(available: number): number {
  const vitestDefault = Math.max(available - 1, 1);
  const halfAvailable = Math.max(Math.floor(available / 2), 1);
  return Math.min(vitestDefault, halfAvailable);
}

// Conformance files start real HTTP servers, generate kits, compile TypeScript
// and spawn Python. Fewer workers reduce resource contention without claiming
// that concurrent scheduling is deterministic.
const maxWorkers = maxWorkersFor(availableParallelism());

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    maxWorkers,
  },
});
