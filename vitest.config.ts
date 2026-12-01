import { defineConfig } from "vitest/config";
import { RELEASE_SUITE, SLOW_SUITE } from "./test/suites.js";

// Conformance files start real HTTP servers, generate kits, compile TypeScript
// and spawn Python. They also inspect shared temporary-directory state. A
// single worker keeps the green-build gate deterministic and avoids hiding
// resource exhaustion behind per-test timeout increases.
//
// Four projects split the files (see test/suites.ts). `vitest run` runs all
// four; `--project default` is the fast set `pnpm test` runs. `bench` holds the
// private bench package's own tests, the moved lab tests among them. A file path
// filter still finds a file in whichever project owns it.
export default defineConfig({
  test: {
    testTimeout: 20_000,
    maxWorkers: 1,
    fileParallelism: false,
    // One event-loop turn before each test keeps the worker's RPC answered when a file's tests are all
    // synchronous; see the file for the onTaskUpdate timeout it prevents.
    setupFiles: ["test/helpers/yield-between-tests.ts"],
    projects: [
      {
        extends: true,
        test: {
          name: "default",
          include: ["test/**/*.test.ts"],
          exclude: [...SLOW_SUITE, ...RELEASE_SUITE],
        },
      },
      {
        extends: true,
        test: { name: "slow", include: [...SLOW_SUITE] },
      },
      {
        extends: true,
        test: {
          name: "release",
          include: [...RELEASE_SUITE],
          globalSetup: ["test/helpers/release-toolchain.ts"],
        },
      },
      {
        extends: true,
        test: { name: "bench", include: ["bench/test/**/*.test.ts"] },
      },
    ],
  },
});
