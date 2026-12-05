import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The runtime is vendored into a consumer's project and compiled with the consumer's lib. A strict consumer with
// lib ["ES2022", "DOM"] and no DOM.Iterable must compile it: no Headers or URLSearchParams iterator is used.

const runtime = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("the core compiles under a strict consumer's lib ES2022 and DOM, without DOM.Iterable", () => {
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  const scratch = mkdtempSync(join(tmpdir(), "lockstep-runtime-lib-"));
  try {
    const config = join(scratch, "tsconfig.json");
    writeFileSync(config, JSON.stringify({
      extends: join(runtime, "tsconfig.core.json"),
      compilerOptions: { lib: ["ES2022", "DOM"], types: [], noEmit: true },
      include: [join(runtime, "src/**/*.ts")],
      exclude: [join(runtime, "src/testing.ts")],
    }));
    const result = spawnSync(process.execPath, [tsc, "-p", config], { encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
