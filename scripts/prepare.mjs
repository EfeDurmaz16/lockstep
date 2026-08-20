import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

if (!existsSync("src/cli.ts")) process.exit(0);
const result = spawnSync("npx", ["tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
process.exit(result.status ?? 1);
