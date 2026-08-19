import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeGenerated(root: string, files: Record<string, string>): void {
  for (const [rel, contents] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, contents);
  }
}
