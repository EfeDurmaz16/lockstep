// The flags of the GitHub commands (pr-check, bump, sync), in a file that imports nothing: the shared flag table
// (src/commands/flags.ts) reads them for every command, and importing them from ./commands.js loaded the audit,
// the harness and every emitter (82 modules, 1.5 MB of JavaScript) before `inspect` read its spec.
// test/startup-imports.test.ts holds the count.

export const GITHUB_VALUE_FLAGS = ["--base", "--base-spec", "--fleet", "--docs", "--repo", "--pr", "--sarif", "--fail-on", "--kit", "--spec-url"] as const;
export const GITHUB_BOOLEAN_FLAGS = ["--write", "--allow-breaking", "--force-branch", "--verbose"] as const;
