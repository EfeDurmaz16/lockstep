import { describe, expect, it } from "vitest";
import { asObject } from "../src/schema.js";
import type { Schema } from "../src/ir.js";

// A cycle through an inline (unnamed) union: the name-keyed guard cannot record
// it, so only the depth ceiling stops the descent. asObject must return an
// opaque record rather than overflow the stack.
describe("schema traversal terminates on inline recursive unions", () => {
  it("returns undefined instead of overflowing on a self-referential inline union", () => {
    const cyclic = { kind: "union", variants: [] as Schema[], discriminator: { property: "t", mapping: {} } } as Extract<Schema, { kind: "union" }>;
    cyclic.variants.push(cyclic);
    let result: unknown;
    expect(() => { result = asObject(cyclic, {}, { t: "x" }); }).not.toThrow();
    expect(result).toBeUndefined();
  });

  it("terminates a mutually recursive inline union pair", () => {
    const a = { kind: "union", variants: [] as Schema[], discriminator: { property: "t", mapping: {} } } as Extract<Schema, { kind: "union" }>;
    const b = { kind: "union", variants: [a], discriminator: { property: "t", mapping: {} } } as Extract<Schema, { kind: "union" }>;
    a.variants.push(b);
    expect(() => asObject(a, {}, { t: "x" })).not.toThrow();
  });
});
