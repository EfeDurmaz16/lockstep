#!/usr/bin/env node
// Writes dist/kit-runtime-bundle.json: the TypeScript sources of src/kit-runtime and their compiled ESM, with a
// digest over the sorted (path, sha256) list (design-pr7 4.3). Runs after `tsc -p tsconfig.build.json` as part of
// `pnpm build`. The work is writeKitRuntimeBundle (src/kit/agent-runtime.ts), the same compile generation runs in
// process when the file is stale, so the file and the in-process form are byte-identical. Then writes
// dist/mcp-vendor-index.json, the vendored MCP server's import closure with a sha256 per file (writeMcpVendorIndex,
// src/surfaces/mcp/vendor.ts), so generation reads those files instead of walking the closure each time.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { writeKitRuntimeBundle } = await import(pathToFileURL(join(root, "dist/src/kit/agent-runtime.js")).href);
const bundle = writeKitRuntimeBundle(root);
const modules = Object.keys(bundle.files).filter((path) => path.endsWith(".ts")).length;
process.stdout.write(`kit runtime: ${modules} modules, ${bundle.digest}\n`);
const { writeMcpVendorIndex } = await import(pathToFileURL(join(root, "dist/src/surfaces/mcp/vendor.js")).href);
const index = writeMcpVendorIndex(root);
process.stdout.write(`mcp vendor index: ${Object.keys(index.files).length} files, ${index.runtimeBytes} runtime bytes\n`);
