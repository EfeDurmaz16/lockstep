/**
 * The surface ledger's public face (design-pr8 2.4). A kit is read as a KitTree whether it sits in memory
 * (generateKit's output) or on disk; the tree lives in src/kit/tree.ts because kit/manifest.ts and
 * kit/verify.ts sit below change in the import direction, and is re-exported here so the extractors and the
 * ChangeSet name one module.
 */
export { treeOfDir, treeOfFiles, type KitTree } from "../../kit/tree.js";
export { snapshotDigest, snapshotOf, symbolId } from "./snapshot.js";
export { cliSnapshot, mcpSnapshot } from "./from-model.js";
export { confirm, diffSurface, type DiffOptions } from "./diff.js";
