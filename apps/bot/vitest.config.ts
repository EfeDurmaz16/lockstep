import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit and handler tests for the App only. They never call GitHub: the
// GitHub REST API is replaced by a recorded-shape fake that enforces token
// scope the way GitHub does. Run from the repository root with
//   pnpm exec vitest run --config apps/bot/vitest.config.ts
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
