#!/usr/bin/env node
// The lockstep entry point. Every command is one row in src/commands/index.ts and one module under
// src/commands; dispatch() keeps the order the old if-chain had: help, the table, the spec shortcut,
// then "unknown command" with exit 2.
import * as nodeModule from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { dispatch, findCommand } from "./commands/registry.js";
import { CannotJudgeError, EXIT } from "./exit-policy.js";

async function main(): Promise<void> {
  // Node's code cache for every module loaded from here on (the TypeScript compiler most of all), as tsc and the
  // reader's worker keep it: a warm start skips compiling them again. It lives under the Lockstep cache root
  // (~/.cache/lockstep), never the temp folder, so a command leaves nothing in TMPDIR. Node checks each entry
  // against its source, and a folder that cannot be written only means no cache.
  try {
    nodeModule.enableCompileCache?.(join(homedir(), ".cache", "lockstep", "node-compile-cache"));
  } catch {
    // An older Node: modules compile as before.
  }
  // `lockstep inspect | head` closes the pipe early. Stop quietly instead of a stack
  // trace; a verdict that was never fully written is not a pass, so the code is
  // the one already set, else 2.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    process.exit(typeof process.exitCode === "number" ? process.exitCode : EXIT.cannotJudge);
  });
  const argv = process.argv.slice(2);
  // --version answers before the runtime loads (architecture/AR-06 counts what it loads).
  if (argv[0] === "--version" || argv[0] === "-V") {
    process.exitCode = await dispatch(argv);
    return;
  }
  // A command that reads a source starts the reader's worker first: it loads while this thread loads the
  // runtime and the command. It shares this thread's environment, so it reads with the one cut down below.
  const row = findCommand(argv[0] ?? "");
  if (row?.readsSource) void import("./read/isolate.js").then((reader) => reader.warmReader());
  // generate starts its typecheck processes next, before the runtime, the flag table and the command load: they load
  // the compiler and parse the standard library meanwhile, and their check is what ends a small kit's generate.
  const tsChecks = row?.startsTypecheck ? (await import("./emit/ts-check-entry.js")).startTsChecksAtEntry(argv.slice(1), process) : undefined;
  try {
    // The runtime reads the environment once, through an allowlist; .env is read only with --env-file.
    const { bootstrapRuntime } = await import("./runtime/bootstrap.js");
    const boot = await bootstrapRuntime(argv);
    if (boot.exit !== undefined) {
      process.exitCode = boot.exit;
      return;
    }
    // Legacy code still reads process.env and the global fetch: both are cut down to the runtime's rules.
    const { installLegacyGuards } = await import("./runtime/legacy.js");
    installLegacyGuards(boot.runtime, { allowPrivateHosts: boot.flags.allowPrivateHosts });
    // Set the status and return: process.exit() would drop the tail of a verdict
    // larger than the 64 KiB pipe buffer.
    process.exitCode = await dispatch(boot.argv, { runtime: boot.runtime, ...(tsChecks !== undefined ? { tsChecks } : {}) });
  } finally {
    // A no-op once generate's gates ran; stops the processes when the start was refused or the command threw first.
    if (tsChecks !== undefined && typeof tsChecks !== "string") tsChecks.close();
  }
}

// Exit 2 is "cannot judge": a thrown error is never a finding. See docs/cli.md.
main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exit(error instanceof CannotJudgeError ? error.exitCode : EXIT.cannotJudge);
});
