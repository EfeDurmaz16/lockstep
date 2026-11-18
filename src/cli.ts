#!/usr/bin/env node
// The lockstep entry point. Every command is one row in src/commands/index.ts and one module under
// src/commands; dispatch() keeps the order the old if-chain had: help, the table, the spec shortcut,
// then "unknown command" with exit 2.
import { dispatch } from "./commands/registry.js";
import { loadEnv } from "./env.js";
import { CannotJudgeError, EXIT } from "./exit-policy.js";

async function main(): Promise<void> {
  // `lockstep inspect | head` closes the pipe early. Stop quietly instead of a stack
  // trace; a verdict that was never fully written is not a pass, so the code is
  // the one already set, else 2.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    process.exit(typeof process.exitCode === "number" ? process.exitCode : EXIT.cannotJudge);
  });
  loadEnv();
  // Set the status and return: process.exit() would drop the tail of a verdict
  // larger than the 64 KiB pipe buffer.
  process.exitCode = await dispatch(process.argv.slice(2));
}

// Exit 2 is "cannot judge": a thrown error is never a finding. See docs/cli.md.
main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exit(error instanceof CannotJudgeError ? error.exitCode : EXIT.cannotJudge);
});
