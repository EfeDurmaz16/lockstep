import { defineConfig } from "vitest/config";
import { RELEASE_SUITE, SLOW_SUITE } from "./test/suites.js";

// Conformance files start real HTTP servers, generate kits, compile TypeScript
// and spawn Python. They also inspect shared temporary-directory state. A
// single worker keeps the green-build gate deterministic and avoids hiding
// resource exhaustion behind per-test timeout increases.
//
// Three projects split the files (see test/suites.ts). `vitest run` runs all
// three; `--project default` is the fast set `pnpm test` runs. A file path
// filter still finds a file in whichever project owns it.
export default defineConfig({
  test: {
    testTimeout: 20_000,
    maxWorkers: 1,
    fileParallelism: false,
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
    ],
  },
});
