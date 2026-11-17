// Write the package and bin name from src/product.ts into package.json.
// Run through `pnpm product:sync`, which builds first.
import { readFileSync, writeFileSync } from "node:fs";
import { BIN_NAME, BIN_PATH, PACKAGE_NAME } from "../dist/src/product.js";

const path = new URL("../package.json", import.meta.url);
const text = readFileSync(path, "utf8");
const pkg = JSON.parse(text);
const before = `${pkg.name} / ${Object.keys(pkg.bin ?? {}).join(",")}`;
pkg.name = PACKAGE_NAME;
pkg.bin = { [BIN_NAME]: BIN_PATH };
const next = `${JSON.stringify(pkg, null, 2)}\n`;
if (next === text) {
  process.stdout.write(`package.json already names ${PACKAGE_NAME} with bin ${BIN_NAME}\n`);
} else {
  writeFileSync(path, next);
  process.stdout.write(`package.json: ${before} -> ${PACKAGE_NAME} / ${BIN_NAME}\n`);
}
