import { createHash } from "node:crypto";

export const CORPUS_SHARD_ALGORITHM = "sha256-id-v1" as const;

/** A parsed human-facing shard such as `1/4`, normalized to a zero-based index. */
export interface CorpusShard {
  algorithm: typeof CORPUS_SHARD_ALGORITHM;
  index: number;
  total: number;
}

function requireTotal(total: number): void {
  if (!Number.isSafeInteger(total) || total < 1) {
    throw new Error("corpus shard total must be a positive safe integer");
  }
}

/** Parse one-based `INDEX/TOTAL` CLI syntax into a zero-based shard index. */
export function parseCorpusShard(value: string): CorpusShard {
  const match = /^(\d+)\/(\d+)$/.exec(value.trim());
  if (!match) throw new Error("corpus shard must use one-based INDEX/TOTAL syntax, for example 1/4");
  const ordinal = Number(match[1]);
  const total = Number(match[2]);
  requireTotal(total);
  if (!Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > total) {
    throw new Error(`corpus shard index must be between 1 and ${total}`);
  }
  return { algorithm: CORPUS_SHARD_ALGORITHM, index: ordinal - 1, total };
}

/** Assign a stable corpus id to a zero-based shard using the full SHA-256 digest. */
export function corpusShardIndex(id: string, total: number): number {
  if (!id) throw new Error("corpus shard id must be a non-empty string");
  requireTotal(total);
  const digest = createHash("sha256").update(id, "utf8").digest("hex");
  return Number(BigInt(`0x${digest}`) % BigInt(total));
}

/** Select the records assigned to a shard without changing their input order. */
export function selectCorpusSpecs<T extends { id: string }>(
  specs: readonly T[],
  shard: CorpusShard,
): T[] {
  if (shard.algorithm !== CORPUS_SHARD_ALGORITHM) {
    throw new Error(`unsupported corpus shard algorithm ${String(shard.algorithm)}`);
  }
  requireTotal(shard.total);
  if (!Number.isSafeInteger(shard.index) || shard.index < 0 || shard.index >= shard.total) {
    throw new Error(`corpus shard index must be between 0 and ${shard.total - 1}`);
  }
  return specs.filter((spec) => corpusShardIndex(spec.id, shard.total) === shard.index);
}
