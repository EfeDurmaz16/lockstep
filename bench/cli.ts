#!/usr/bin/env node
// bench: the private instrument that grades Lockstep. PR 1 stage K2 ships only `bench lab`;
// stage B1 adds run, score, selftest, guard, lint, ledger and the rest (design-pr1.md 4.7).
import { loadEnv } from "../src/env.js";
import { CannotJudgeError, EXIT } from "../src/exit-policy.js";
import { runLab } from "./lab/commands.js";

const USAGE = `pnpm bench <command>

  lab <command> [args]   lab instruments moved out of the lockstep CLI (pnpm bench lab help)
`;

async function main(): Promise<void> {
  // `pnpm bench lab help | head` closes the pipe early: stop quietly, as the lockstep CLI does.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    process.exit(typeof process.exitCode === "number" ? process.exitCode : EXIT.cannotJudge);
  });
  loadEnv();
  const [command, ...rest] = process.argv.slice(2);
  if (command === "lab") return runLab(rest);
  if (!command || command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return;
  }
  process.stderr.write(`unknown bench command ${command}\n\n${USAGE}`);
  process.exitCode = 2;
}

main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exit(error instanceof CannotJudgeError ? error.exitCode : EXIT.cannotJudge);
});
