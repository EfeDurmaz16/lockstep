// The read worker loads the TypeScript compiler only for a TypeScript or JavaScript program. A Go, Python,
// Java, PHP or Ruby source used to pay for it on every read: about 65 ms of start and 40 MB, which made
// `lockstep routes` slower than main on every smoke source in those languages.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const READER = resolve("dist/src/read/index.js");

/** Reads `root` in a fresh process with the built reader and says whether the compiler was loaded. */
function compilerLoaded(root: string): { loaded: boolean; requests: number } {
  const script = `
    import { createRequire } from "node:module";
    const { readSdk } = await import(${JSON.stringify(READER)});
    const { model } = await readSdk(${JSON.stringify(resolve(root))});
    const require = createRequire(import.meta.url);
    const loaded = Object.keys(require.cache).some((file) => /[\\\\/]typescript[\\\\/]lib[\\\\/]typescript\\.js$/.test(file));
    console.log(JSON.stringify({ loaded, requests: model.requests.length }));
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout.trim().split("\n").pop()!) as { loaded: boolean; requests: number };
}

describe("what the reader loads", () => {
  it("reads a Go SDK without loading the TypeScript compiler", () => {
    const go = compilerLoaded("test/fixtures/read/go/stytch");
    expect(go.requests).toBeGreaterThan(0);
    expect(go.loaded).toBe(false);
  });

  it("loads the compiler for a TypeScript SDK", () => {
    expect(compilerLoaded("test/fixtures/fleet/node").loaded).toBe(true);
  });
});
