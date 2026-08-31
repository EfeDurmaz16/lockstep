import { describe, expect, it } from "vitest";
import {
  CORPUS_SHARD_ALGORITHM,
  corpusShardIndex,
  parseCorpusShard,
  selectCorpusSpecs,
  type CorpusShard,
} from "../src/corpus-shard.js";

describe("corpus shard parsing", () => {
  it("normalizes one-based CLI syntax to a labeled zero-based shard", () => {
    expect(parseCorpusShard("1/4")).toEqual({
      algorithm: "sha256-id-v1",
      index: 0,
      total: 4,
    });
    expect(parseCorpusShard(" 4/4 ")).toEqual({
      algorithm: CORPUS_SHARD_ALGORITHM,
      index: 3,
      total: 4,
    });
  });

  it.each(["", "0/4", "5/4", "1/0", "1.5/4", "1/4.5", "1 of 4"])(
    "rejects invalid shard syntax %j",
    (value) => {
      expect(() => parseCorpusShard(value)).toThrow(/corpus shard/);
    },
  );
});

describe("corpus shard assignment", () => {
  it("uses the full SHA-256 digest modulo the shard total", () => {
    expect(corpusShardIndex("a", 4)).toBe(3);
    expect(corpusShardIndex("b", 4)).toBe(1);
    expect(corpusShardIndex("widget", 4)).toBe(0);
    expect(corpusShardIndex("github", 4)).toBe(2);
    expect(corpusShardIndex("stripe", 7)).toBe(0);
  });

  it("rejects invalid totals and empty ids", () => {
    expect(() => corpusShardIndex("widget", 0)).toThrow(/positive safe integer/);
    expect(() => corpusShardIndex("widget", 1.5)).toThrow(/positive safe integer/);
    expect(() => corpusShardIndex("", 4)).toThrow(/non-empty string/);
  });

  it("partitions records exhaustively without overlap and preserves input order", () => {
    const specs = ["a", "b", "widget", "github", "stripe", "zeta"].map((id, order) => ({ id, order }));
    const selected = Array.from({ length: 4 }, (_, index) => selectCorpusSpecs(specs, {
      algorithm: CORPUS_SHARD_ALGORITHM,
      index,
      total: 4,
    }));
    expect(selected.flat().map((spec) => spec.id).sort()).toEqual(specs.map((spec) => spec.id).sort());
    expect(new Set(selected.flat().map((spec) => spec.id)).size).toBe(specs.length);
    for (const shard of selected) {
      expect(shard.map((spec) => spec.order)).toEqual([...shard.map((spec) => spec.order)].sort((a, b) => a - b));
    }
  });

  it("assigns membership independently of manifest order", () => {
    const specs = ["a", "b", "widget", "github", "stripe", "zeta"].map((id) => ({ id }));
    const shard = parseCorpusShard("2/4");
    const forward = selectCorpusSpecs(specs, shard).map((spec) => spec.id).sort();
    const reverse = selectCorpusSpecs([...specs].reverse(), shard).map((spec) => spec.id).sort();
    expect(reverse).toEqual(forward);
  });

  it("returns an empty list when a valid shard has no assigned records", () => {
    expect(selectCorpusSpecs([{ id: "widget" }], parseCorpusShard("2/4"))).toEqual([]);
  });

  it("rejects malformed shard objects at the selection boundary", () => {
    expect(() => selectCorpusSpecs([], {
      algorithm: "sha256-id-v2",
      index: 0,
      total: 1,
    } as unknown as CorpusShard)).toThrow(/unsupported corpus shard algorithm/);
    expect(() => selectCorpusSpecs([], {
      algorithm: CORPUS_SHARD_ALGORITHM,
      index: 4,
      total: 4,
    })).toThrow(/between 0 and 3/);
  });
});
