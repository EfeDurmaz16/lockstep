#!/usr/bin/env node
/**
 * The corpus gate's executable entry. It runs unconditionally: an "am I the main
 * module" guard compares argv[1] with the module URL, and Node realpaths only the
 * latter, so through a symlinked path (macOS /tmp) the guard skipped main() and the
 * process exited 0 without running. Tests import `commands.ts`, never this file.
 */
import { main } from "./commands.js";

process.exitCode = await main(process.argv.slice(2));
