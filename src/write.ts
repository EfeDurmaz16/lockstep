import { atomicWriteGenerated, ensureSafeDirectory } from "./safe-write.js";

export function writeGenerated(root: string, files: Record<string, string>): void {
  ensureSafeDirectory(root);
  for (const [rel, contents] of Object.entries(files)) {
    atomicWriteGenerated(root, rel, contents);
  }
}
