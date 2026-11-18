import { createHash, type Hash } from "node:crypto";
import type { Digest } from "../source/document.js";

/**
 * Canonical JSON straight into sha256: object keys sorted by UTF-16 code unit
 * (JavaScript's default sort), no whitespace, numbers and strings as
 * `JSON.stringify` writes them. The bytes are fed in small chunks as they are
 * produced; one string of the whole value is never built, so a large graph
 * hashes in constant extra memory.
 *
 * Values outside JSON are read the way `JSON.stringify` reads them (an
 * undefined, function or symbol property is left out; in an array it is
 * `null`; a non-finite number is `null`; `toJSON` is honored), with two
 * additions the graph needs: a `Map` is an object of its entries (keys as
 * strings, sorted like any object's keys) and a `Set` is an array of its values
 * ordered by each value's own canonical digest, so insertion order never
 * matters. A bigint or a cycle throws. Keys sort as strings in every object,
 * integer-like ones included (RFC 8785 order), unlike JavaScript's enumeration.
 *
 * The digest functions over graph nodes (nodeDigest, contractDigest,
 * graphDigest) are added to this file by the stage that builds the index.
 */
export class CanonicalHasher {
  private readonly hash: Hash = createHash("sha256");
  private buffer = "";
  private result: Digest | undefined;

  /** Feeds canonical JSON bytes (sorted keys, no whitespace) straight into the hash. Never builds one string of the whole value. */
  update(value: unknown): this {
    if (this.result) throw new Error("CanonicalHasher: update after digest");
    this.write(value, new Set());
    return this;
  }

  digest(): Digest {
    if (!this.result) {
      this.flush();
      this.result = `sha256:${this.hash.digest("hex")}`;
    }
    return this.result;
  }

  private emit(text: string): void {
    this.buffer += text;
    if (this.buffer.length >= CHUNK) this.flush();
  }

  private flush(): void {
    if (!this.buffer) return;
    this.hash.update(this.buffer, "utf8");
    this.buffer = "";
  }

  private write(input: unknown, ancestors: Set<object>): void {
    const value = toJsonValue(input);
    if (value === null || typeof value === "boolean") {
      this.emit(value === null ? "null" : value ? "true" : "false");
      return;
    }
    if (typeof value === "number") {
      this.emit(Number.isFinite(value) ? JSON.stringify(value) : "null");
      return;
    }
    if (typeof value === "string") {
      this.emit(JSON.stringify(value));
      return;
    }
    if (typeof value === "bigint") throw new TypeError("CanonicalHasher: a bigint has no JSON form");
    if (typeof value !== "object") {
      // undefined, a function or a symbol at the top or in an array.
      this.emit("null");
      return;
    }
    if (ancestors.has(value)) throw new TypeError("CanonicalHasher: the value holds a cycle");
    ancestors.add(value);
    if (Array.isArray(value) || value instanceof Set) {
      const items = value instanceof Set ? sortedValues(value) : value;
      this.emit("[");
      let first = true;
      for (const item of items) {
        if (!first) this.emit(",");
        first = false;
        this.write(skippable(item) ? null : item, ancestors);
      }
      this.emit("]");
    } else {
      const entries: Array<[string, unknown]> = value instanceof Map
        ? [...value].map(([key, item]) => [String(key), item])
        : Object.keys(value).map((key) => [key, (value as Record<string, unknown>)[key]]);
      entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      this.emit("{");
      let first = true;
      for (const [key, item] of entries) {
        if (skippable(item)) continue;
        if (!first) this.emit(",");
        first = false;
        this.emit(JSON.stringify(key));
        this.emit(":");
        this.write(item, ancestors);
      }
      this.emit("}");
    }
    ancestors.delete(value);
  }
}

/** Characters buffered before they are handed to the hash. */
const CHUNK = 64 * 1024;

/** `toJSON`, as JSON.stringify applies it. */
function toJsonValue(value: unknown): unknown {
  if (value !== null && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return (value as { toJSON(): unknown }).toJSON();
  }
  return value;
}

/** Left out of an object, `null` in an array: what JSON.stringify drops. */
function skippable(value: unknown): boolean {
  return value === undefined || typeof value === "function" || typeof value === "symbol";
}

/** A set's values in the order of their canonical text, so insertion order does not matter. */
function sortedValues(values: Set<unknown>): unknown[] {
  return [...values]
    .map((item) => ({ item, key: new CanonicalHasher().update(item).digest() }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((entry) => entry.item);
}
