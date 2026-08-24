import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

// Conformance tests are not cheap threads. Each one starts a real HTTP server,
// generates a kit, compiles TypeScript and spawns Python. One worker per logical
// core oversubscribes the few fast cores underneath and the heaviest files blow
// their timeout while doing nothing wrong. Half is stable and no slower in wall
// clock, because the work was never thread-bound.
const maxWorkers = Math.max(2, Math.floor(availableParallelism() / 2));

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    maxWorkers,
  },
});
