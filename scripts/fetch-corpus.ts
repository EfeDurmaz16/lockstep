import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import manifest from "../corpus/manifest.json" with { type: "json" };

async function main() {
  mkdirSync(resolve("corpus/raw"), { recursive: true });
  for (const spec of manifest.specs) {
    if (!("url" in spec) || !spec.url) continue;
    const response = await fetch(spec.url);
    if (!response.ok) {
      process.stderr.write(`${spec.name}: HTTP ${response.status}\n`);
      continue;
    }
    const text = await response.text();
    mkdirSync(dirname(resolve(spec.file)), { recursive: true });
    writeFileSync(resolve(spec.file), text);
    process.stdout.write(`${spec.name}: ${text.length} bytes → ${spec.file}\n`);
  }
}

main().catch((error) => {
  process.stderr.write(String(error) + "\n");
  process.exit(1);
});
