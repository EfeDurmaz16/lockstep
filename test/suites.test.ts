import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RELEASE_SUITE, SLOW_SUITE } from "./suites.js";

describe("test suites", () => {
  it("names only test files that exist", () => {
    const missing = [...SLOW_SUITE, ...RELEASE_SUITE].filter((path) => !existsSync(resolve(path)));
    expect(missing).toEqual([]);
  });

  it("puts each file in exactly one suite", () => {
    const all = [...SLOW_SUITE, ...RELEASE_SUITE];
    const repeated = all.filter((path, index) => all.indexOf(path) !== index);
    expect(repeated).toEqual([]);
  });

  it("wires each suite to a named package script", () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.test).toBe("vitest run --project default");
    expect(pkg.scripts["test:slow"]).toBe("vitest run --project slow");
    // The release suite needs python3 with the pinned build module; scripts/release-python.mjs
    // provisions it with uv when python3 on PATH has none, as CI's .quality-venv step does.
    expect(pkg.scripts["test:release"]).toBe("node scripts/release-python.mjs vitest run --project release");
    // test:all builds dist/bench first: bench/test/lab/types-cli.test.ts spawns dist/bench/cli.js.
    expect(pkg.scripts["test:all"]).toBe("tsc -p tsconfig.bench.json && node scripts/release-python.mjs vitest run");
    expect(pkg.scripts["test:bench"]).toBe("tsc -p tsconfig.bench.json && vitest run --project bench");
  });
});
