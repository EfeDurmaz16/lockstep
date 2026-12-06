#!/usr/bin/env node
// A broken CLI for test/parity-matrix.test.ts: the kit's own CLI, moved to harbor-real.mjs beside this file, run
// with every --status flag dropped, so the query parameter the example passes never reaches the wire.
process.argv = process.argv.filter((word) => !word.startsWith("--status"));
await import("./harbor-real.mjs");
