/**
 * Surface snapshots as data (design-pr8 2.4, 3.5): the one spelling of a symbol id, the digest of a snapshot's
 * symbols, and the one constructor every extractor and the model snapshots (from-model.ts) end in.
 *
 * Ids are stable inside one package and are built here only:
 *   ts:client.widgets.list            owner, member
 *   ts:client.widgets.list(region)    owner, param (language targets put a param in parentheses)
 *   ts:WidgetStatus=archived          owner, literal
 *   cli:widgets list --region         owner, param (the CLI joins with a space)
 *   mcp:widgets_list.region           owner, param (MCP joins with a dot)
 */
import { CanonicalHasher } from "../../graph/hash.js";
import type { Digest } from "../../source/document.js";
import type { PackageRef, SurfaceSnapshot, SurfaceSymbol, SurfaceTarget, SymbolKind } from "../model.js";

export interface SymbolIdParts {
  owner?: string;
  member?: string;
  param?: string;
  literal?: string | number;
}

export function symbolId(target: SurfaceTarget, parts: SymbolIdParts): string {
  let id = `${target}:${parts.owner ?? ""}`;
  if (parts.member !== undefined) id += parts.owner === undefined ? parts.member : `.${parts.member}`;
  if (parts.param !== undefined) {
    if (target === "cli") id += ` ${parts.param}`;
    else if (target === "mcp") id += `.${parts.param}`;
    else id += `(${parts.param})`;
  }
  if (parts.literal !== undefined) id += `=${parts.literal}`;
  return id;
}

/** sha256 over the canonical JSON (sorted keys, no whitespace) of the symbols, in id order. */
export function snapshotDigest(symbols: readonly SurfaceSymbol[]): Digest {
  return new CanonicalHasher().update(sortById(symbols)).digest();
}

/** Symbols that no operation or type can own. They are never counted as unlabeled. */
const UNLABELABLE: ReadonlySet<SymbolKind> = new Set<SymbolKind>(["env", "exit-code"]);

/** Sorts the symbols by id, refuses a duplicate id, counts the unlabeled ones and takes the digest. */
export function snapshotOf(pkg: PackageRef, basis: SurfaceSnapshot["basis"], symbols: SurfaceSymbol[], notes: string[] = []): SurfaceSnapshot {
  const sorted = sortById(symbols);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.id === sorted[i - 1]!.id) throw new Error(`surface snapshot of ${pkg.key}: symbol id ${sorted[i]!.id} is written twice`);
  }
  return {
    format: "lockstep.surface-snapshot/1",
    package: pkg,
    basis,
    symbols: sorted,
    unlabeled: sorted.filter((symbol) => symbol.origin.length === 0 && !UNLABELABLE.has(symbol.kind)).length,
    digest: snapshotDigest(sorted),
    notes: [...notes],
  };
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortById(symbols: readonly SurfaceSymbol[]): SurfaceSymbol[] {
  return [...symbols].sort((left, right) => compareText(left.id, right.id));
}
