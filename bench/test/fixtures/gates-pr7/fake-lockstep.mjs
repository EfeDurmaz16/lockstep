#!/usr/bin/env node
// A fake Lockstep build for bench's PR 7 gate tests. `parity <kit> ... --json` prints <kit>/parity-report.json
// (no such file: the build has no parity command); `generate <spec> --out <dir>` writes a small kit, or two
// copies of a 1.1 MB MCP file when the spec says x-fake-big, or exits 1 when it says x-fake-fail.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [command, ...rest] = process.argv.slice(2);
if (command === "parity") {
  const path = join(rest[0], "parity-report.json");
  if (!existsSync(path)) {
    process.stdout.write("unknown command parity\n");
    process.exit(2);
  }
  process.stdout.write(readFileSync(path, "utf8"));
  process.exit(0);
}
if (command === "generate") {
  const spec = JSON.parse(readFileSync(rest[0], "utf8"));
  const out = rest[rest.indexOf("--out") + 1];
  if (spec["x-fake-fail"]) {
    process.stderr.write("generate failed on purpose\n");
    process.exit(1);
  }
  mkdirSync(join(out, "agent", "table"), { recursive: true });
  writeFileSync(join(out, "README.md"), "# kit\n");
  writeFileSync(join(out, "agent", "table", "index.json"), "{}\n");
  if (spec["x-fake-big"]) {
    const big = `export const TOOLS = ${JSON.stringify("x".repeat(1_100_000))};\n`;
    writeFileSync(join(out, "mcp-server.ts"), big);
    mkdirSync(join(out, "dist"), { recursive: true });
    writeFileSync(join(out, "dist", "mcp-server.mjs"), `${big}// compiled\n`);
  }
  process.exit(0);
}
process.stdout.write(`unknown command ${command}\n`);
process.exit(2);
