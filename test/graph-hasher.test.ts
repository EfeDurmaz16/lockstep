import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CanonicalHasher } from "../src/graph/hash.js";

/** The reference: a key-sorted deep copy through JSON.stringify, hashed in one piece. */
function sortedCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedCopy);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedCopy((value as Record<string, unknown>)[key])]));
  }
  return value;
}

function reference(value: unknown): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(sortedCopy(value))).digest("hex")}`;
}

const hash = (value: unknown): string => new CanonicalHasher().update(value).digest();

describe("CanonicalHasher", () => {
  it("hashes the canonical JSON: sorted keys, no whitespace", () => {
    const value = { b: [1, 2.5, -0, "x y", null, true], a: { "é": "ü", z: false, "": 0 }, c: "quote\"back\\slash" };
    expect(hash(value)).toBe(reference(value));
    expect(hash({ b: 1, a: 2 })).toBe(`sha256:${createHash("sha256").update('{"a":2,"b":1}').digest("hex")}`);
    // Keys sort as strings (RFC 8785 order), not in the integer-first order JavaScript enumerates them.
    expect(hash({ "9": 2, "10": 1 })).toBe(`sha256:${createHash("sha256").update('{"10":1,"9":2}').digest("hex")}`);
  });

  it("does not depend on key order", () => {
    expect(hash({ x: 1, y: { p: [1, { r: 2, q: 3 }], o: null } })).toBe(hash({ y: { o: null, p: [1, { q: 3, r: 2 }] }, x: 1 }));
    expect(hash({ x: 1 })).not.toBe(hash({ x: 2 }));
    expect(hash([1, 2])).not.toBe(hash([2, 1]));
  });

  it("reads values outside JSON the way JSON.stringify does", () => {
    expect(hash({ a: 1, skip: undefined, fn: () => 1 })).toBe(hash({ a: 1 }));
    expect(hash([undefined, Number.NaN, Infinity])).toBe(hash([null, null, null]));
    expect(hash({ when: { toJSON: () => "2026-11-18" } })).toBe(hash({ when: "2026-11-18" }));
    expect(() => hash({ n: 1n })).toThrow("bigint");
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => hash(loop)).toThrow("cycle");
    // The same object twice is not a cycle.
    const shared = { k: 1 };
    expect(hash({ a: shared, b: shared })).toBe(hash({ a: { k: 1 }, b: { k: 1 } }));
  });

  it("finds a cycle of any length and hashes a deep value that has none", () => {
    // The ancestor chain is searched only past a fixed depth, so a cycle must still be found: through an
    // array, through a Map, and one that closes far from the root.
    const viaArray: unknown[] = [];
    viaArray.push({ items: viaArray });
    expect(() => hash(viaArray)).toThrow("cycle");
    const viaMap = new Map<string, unknown>();
    viaMap.set("self", { map: viaMap });
    expect(() => hash(viaMap)).toThrow("cycle");
    const tail: Record<string, unknown> = {};
    let far: Record<string, unknown> = tail;
    for (let depth = 0; depth < 500; depth += 1) far = { next: far };
    tail.next = far;
    expect(() => hash({ far })).toThrow("cycle");
    // 300 levels with no cycle: the text is the nested JSON, hashed whole.
    let deep: unknown = 1;
    for (let depth = 0; depth < 300; depth += 1) deep = { z: deep, a: [depth] };
    expect(hash(deep)).toBe(reference(deep));
  });

  it("hashes an object by its own keys whatever its prototype, and a Map or Set as before", () => {
    // The writer takes a short path for an object literal (prototype Object.prototype) and tells it from a
    // Map, a Set and any other object by the prototype, so each kind must still hash as the same JSON.
    const plain = { b: [1, { d: 1, c: "x" }], a: "y", skip: undefined, empty: {} };
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, plain);
    class Held {
      b = plain.b;
      a = plain.a;
      skip = undefined;
      empty = {};
    }
    const text = '{"a":"y","b":[1,{"c":"x","d":1}],"empty":{}}';
    const expected = `sha256:${createHash("sha256").update(text).digest("hex")}`;
    expect(hash(plain)).toBe(expected);
    expect(hash(bare)).toBe(expected);
    expect(hash(new Held())).toBe(expected);
    expect(hash(new Map(Object.entries(plain)))).toBe(expected);
    expect(hash(new Set([{ z: 1, a: 2 }]))).toBe(hash([{ a: 2, z: 1 }]));
    // A value larger than one chunk is fed to the hash in pieces and still hashes as its whole text.
    const large = { rows: Array.from({ length: 4000 }, (_, index) => ({ wire: `field_${index}`, id: index, tags: ["a", "b"] })) };
    expect(hash(large)).toBe(reference(large));
  });

  it("orders an object's keys by UTF-16 code unit, integer-like keys included", () => {
    // Object.keys lists integer-like keys first and in numeric order; the canonical text sorts them as strings.
    const value = { b: 1, 10: 2, 9: 3, B: 4, "\u00e9": 5, a: 6, "": 7 };
    const text = `{"":7,"10":2,"9":3,"B":4,"a":6,"b":1,"\u00e9":5}`;
    expect(hash(value)).toBe(`sha256:${createHash("sha256").update(text).digest("hex")}`);
    expect(hash(new Map(Object.entries(value)))).toBe(hash(value));
  });

  it("hashes a Map as an object and a Set without regard to insertion order", () => {
    expect(hash(new Map<string, unknown>([["b", 1], ["a", [2]]]))).toBe(hash({ a: [2], b: 1 }));
    expect(hash(new Set([3, 1, { z: 1 }]))).toBe(hash(new Set([{ z: 1 }, 1, 3])));
  });

  it("feeds a large value in chunks with the same result as one piece", () => {
    const big = { rows: Array.from({ length: 5_000 }, (_, index) => ({ id: index, text: `row ${index} ${"x".repeat(40)}` })), tail: "y".repeat(200_000) };
    expect(hash(big)).toBe(reference(big));
  });

  it("chains updates and refuses one after the digest", () => {
    const hasher = new CanonicalHasher().update({ a: 1 }).update([2]);
    expect(hasher.digest()).toBe(`sha256:${createHash("sha256").update('{"a":1}[2]').digest("hex")}`);
    expect(hasher.digest()).toBe(hasher.digest());
    expect(() => hasher.update(3)).toThrow("after digest");
  });
});
