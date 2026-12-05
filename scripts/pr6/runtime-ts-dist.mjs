#!/usr/bin/env node
// Writes src/data/runtime-ts-dist.json: the compiled output (dist/sdk/core/*.mjs and .d.mts) of every vendored
// TypeScript runtime module, which generate then copies instead of compiling the same bytes for every kit. Run it
// after a change under runtime/ts/src, with Lockstep built (`pnpm build`); test/runtime-ts-dist.test.ts fails while
// the table is stale (generate still compiles a module whose bytes the table does not hold, so a stale table is
// slow, never wrong).
//
// node scripts/pr6/runtime-ts-dist.mjs
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (path) => import(pathToFileURL(join(root, "dist/src", path)).href);
const { loadRuntimePacks } = await load("emit/vendor.js");
const { runtimeDistTable } = await load("emit/ts/runtime-dist.js");
const { RUNTIME_DIST_FILE } = await load("ts-sdk-modules.js");

const table = runtimeDistTable(loadRuntimePacks(root).packs.ts);
writeFileSync(join(root, RUNTIME_DIST_FILE), `${JSON.stringify(table, null, 1)}\n`);
console.log(`wrote ${RUNTIME_DIST_FILE}: ${table.modules.length} modules, typescript ${table.typescript}`);
