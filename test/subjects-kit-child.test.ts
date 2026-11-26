// A spec with LARGE_KIT_OPERATIONS operations or more has its check kit written by a child process
// (src/subjects/kit-child.ts), so the generator's heap does not stay in the run's process (Stripe:
// the check process peaked at 2.1 GB generating in process, 1.6 GB with the child). The kit must be
// the one the in-process generator writes.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { LARGE_KIT_OPERATIONS, generateTempKit, writeTempKit } from "../src/subjects/kit.js";

const scratch = mkdtempSync(join(tmpdir(), "kit-child-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function bigSpec(count: number): string {
  const paths: Record<string, unknown> = {};
  for (let i = 0; i < count; i += 1) {
    paths[`/things${i}/{id}`] = { get: { operationId: `getThing${i}`, parameters: [{ in: "path", name: "id", required: true, schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } } } };
  }
  return JSON.stringify({ openapi: "3.0.3", info: { title: "Big", version: "1" }, servers: [{ url: "https://api.example.test" }], paths });
}

function files(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    try {
      out.set(relative(dir, join(dir, name)), readFileSync(join(dir, name), "utf8"));
    } catch {
      // a folder
    }
  }
  return out;
}

describe("the kit of a large spec", () => {
  it("is written by a child process, file for file the kit the in-process generator writes", async () => {
    const spec = join(scratch, "big.json");
    writeFileSync(spec, bigSpec(LARGE_KIT_OPERATIONS));
    const contract = openContract(spec);
    expect(contract.graph.operations.size).toBeGreaterThanOrEqual(LARGE_KIT_OPERATIONS);
    const runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
    try {
      const spawned: string[] = [];
      const watched = { ...runtime, spawn: { ...runtime.spawn, run: (command: string, args: readonly string[], options: Parameters<typeof runtime.spawn.run>[2]) => { spawned.push(args[0] ?? ""); return runtime.spawn.run(command, args, options); } } };
      const made = await generateTempKit(contract, scratch, { maxOmitted: "100%", source: { spec } }, watched);
      if (!("kitDir" in made)) throw new Error(made.refused);
      expect(spawned.some((entry) => entry.endsWith("kit-child.js"))).toBe(true);
      const inProcess = join(scratch, "in-process");
      writeTempKit(contract, scratch, inProcess);
      expect(files(made.kitDir)).toEqual(files(inProcess));
    } finally {
      await runtime.workspace.dispose();
    }
  }, 180_000);
});
