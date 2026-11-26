// adapt --from-dir no longer reads a package's declarations itself: it takes the call paths the reader's
// worker already read for the client's entry (ReadResult.declaredPaths). That is only right while the two are
// the same list, which this holds on every TypeScript and JavaScript fixture adapt is tested with. The reader
// reads the declarations in a thread of its own (index.ts declaredBeside); the list must not depend on it.
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { declarationPathsForPackage } from "../src/read/graph/entry.js";
import { readSdk } from "../src/read/index.js";
import { readSdkIsolated } from "../src/read/isolate.js";

const ROOT = resolve("test/fixtures/adapt-v2");
const folders = readdirSync(ROOT).filter((name) => statSync(join(ROOT, name)).isDirectory() && (name.endsWith("-js") || name.endsWith("-npm") || name === "decl-only"));

describe("the declared call paths a read hands back", () => {
  it.each(folders)("are the ones adapt read from %s itself", async (name) => {
    const dir = join(ROOT, name);
    const read = await readSdk(dir, { languages: ["ts", "js"] });
    expect(read.declaredPaths).toEqual(declarationPathsForPackage(dir));
  });

  it("come back from the worker, and a package with declarations has some", async () => {
    const dir = join(ROOT, "resend-npm");
    const read = await readSdkIsolated(dir, { languages: ["ts", "js"] });
    expect(read.declaredPaths).toEqual(declarationPathsForPackage(dir));
    expect(read.declaredPaths!.length).toBeGreaterThan(0);
  });

  it("are absent when no TypeScript or JavaScript program was read", async () => {
    expect((await readSdk(resolve("test/fixtures/fleet/go"))).declaredPaths).toBeUndefined();
  });
});
