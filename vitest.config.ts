import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export function maxWorkersFor(available: number): number {
  const vitestDefault = Math.max(available - 1, 1);
  return Math.min(vitestDefault, 1);
}

// Conformance files start real HTTP servers, generate kits, compile TypeScript
// and spawn Python. They also inspect shared temporary-directory state. A
// single worker keeps the green-build gate deterministic and avoids hiding
// resource exhaustion behind per-test timeout increases.
const maxWorkers = maxWorkersFor(availableParallelism());

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    maxWorkers,
    fileParallelism: false,
  },
});
