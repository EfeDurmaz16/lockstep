// Beside a large program the witness scan, the dialect packs, the route tables and delegation run in a
// thread of their own (src/read/lexical.ts). Where they run must not show in what is read: the model and the
// witness of a source are the same with the thread and without it.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { witnessDataOf } from "../src/read/claims/witness.js";
import { readSdk } from "../src/read/index.js";

const SOURCES = ["test/fixtures/fleet/node", "test/fixtures/fleet/go", "test/fixtures/adapt-v2/stainless-js", "test/fixtures/adapt-v2/notes-py", "test/fixtures/read/go/stytch"];

describe("the text-scanning producers in a thread of their own", () => {
  it.each(SOURCES)("read %s to the same model and witness", async (source) => {
    const root = resolve(source);
    const inline = await readSdk(root, { lexicalThread: false });
    const beside = await readSdk(root, { lexicalThread: true });
    const plain = (read: typeof inline): unknown => JSON.parse(JSON.stringify({ ...read.model, stats: { ...read.model.stats, ms: 0 } }));
    expect(plain(beside)).toEqual(plain(inline));
    expect(inline.model.requests.length + inline.model.unread.length).toBeGreaterThan(0);
    expect(witnessDataOf(beside.witness)).toEqual(witnessDataOf(inline.witness));
  });
});
