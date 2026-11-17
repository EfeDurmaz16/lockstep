#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cli = join(root, "dist/src/cli.js");
// The package name is not final (src/product.ts), so read it, do not spell it.
const packageName = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name;

function findTsc() {
  const candidates = [
    join(root, "node_modules/typescript/bin/tsc"),
    join(process.cwd(), "node_modules/typescript/bin/tsc"),
    join(process.cwd(), "node_modules", packageName, "node_modules/typescript/bin/tsc"),
  ];
  return candidates.find((path) => existsSync(path));
}

if (!existsSync(cli)) {
  if (!existsSync(join(root, "src/cli.ts"))) {
    process.stderr.write("Lockstep is not built. In the Lockstep checkout run pnpm build.\n");
    process.exit(1);
  }
  const tsc = findTsc();
  const result = tsc
    ? spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: root, stdio: "inherit" })
    : spawnSync("npx", ["tsc", "-p", "tsconfig.build.json"], { cwd: root, stdio: "inherit" });
  if (result.status) process.exit(result.status ?? 1);
  if (!existsSync(cli)) {
    process.stderr.write("Lockstep build did not write dist/src/cli.js.\n");
    process.exit(1);
  }
}

await import(pathToFileURL(cli).href);
