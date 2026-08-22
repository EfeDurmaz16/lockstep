// Attempt to import the already-built local @solana/pay-kit package.
// Must not write inside ~/oss/pay-kit.
import { existsSync } from "node:fs";

const dist = "/Users/efebarandurmaz/oss/pay-kit/typescript/packages/pay-kit/dist/index.js";
process.stdout.write(`dist exists: ${existsSync(dist)}\n`);
try {
  await import(dist);
  process.stdout.write("import dist: ok\n");
} catch (error) {
  process.stdout.write(`import dist: ${error instanceof Error ? error.message : String(error)}\n`);
}

const pkg = "/Users/efebarandurmaz/oss/pay-kit/typescript/packages/pay-kit";
try {
  const { createRequire } = await import("node:module");
  const req = createRequire(`${pkg}/package.json`);
  req("@solana/pay-kit");
  process.stdout.write("require @solana/pay-kit from package dir: ok\n");
} catch (error) {
  process.stdout.write(`require @solana/pay-kit from package dir: ${error instanceof Error ? error.message : String(error)}\n`);
}
