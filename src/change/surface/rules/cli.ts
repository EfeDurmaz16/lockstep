/**
 * CLI rules (design-pr8 3.6, the cli column). Every CLI symbol is written by the caller (variance "in"), and no
 * witness can typecheck a shell script, so every row is confirm "none".
 *
 * Symbols: a command ("acme widgets list"), its flags ("--region") and positionals ("<id>", keyed by position, so
 * renaming a positional is not a change: `acme users get user_1` keeps working, regrade/change-impact.md 4.4 T03).
 */
import type { SurfaceRule } from "./index.js";

const T = "regrade/change-impact.md 4.4";
const TABLE = "design-pr8 3.6 cli column";

export const CLI_RULES: readonly SurfaceRule[] = Object.freeze([
  // Commands.
  { id: "cli.command.removed", symbolKind: "command", change: "removed", requires: "major", compat: "breaking", confirm: "none",
    message: "{name} is removed", reference: `${TABLE}: method removed` },
  { id: "cli.command.renamed", symbolKind: "command", change: "renamed", requires: "major", compat: "breaking", confirm: "none",
    message: "{old} is now {name}", hint: "keep the old command as a hidden alias to make this a minor", reference: `${TABLE}: method renamed without an alias` },
  { id: "cli.command.added", symbolKind: "command", change: "added", requires: "minor", compat: "additive", confirm: "none",
    message: "{name} is a new command", reference: `${TABLE}: an added symbol is additive` },
  { id: "cli.command.origin-changed", symbolKind: "command", change: "origin-changed", requires: "major", compat: "breaking", confirm: "none",
    message: "{name} now calls a different endpoint", reference: `${TABLE}: origin-changed` },
  { id: "cli.command.deprecated", symbolKind: "command", change: "deprecated", requires: "patch", compat: "cosmetic", confirm: "none",
    message: "{name} is deprecated", reference: `${TABLE}: deprecated` },

  // Flags.
  { id: "cli.flag.added-required", symbolKind: "flag", change: "added", required: true, requires: "major", compat: "breaking", confirm: "none",
    message: "{owner} has a new required flag {name}", hint: "scripts that call {owner} must pass {name}", reference: `${TABLE}: param added, required; ${T} T05, T10` },
  { id: "cli.flag.added", symbolKind: "flag", change: "added", required: false, requires: "minor", compat: "additive", confirm: "none",
    message: "{owner} has a new optional flag {name}", reference: `${TABLE}: an added optional param is additive` },
  { id: "cli.flag.removed", symbolKind: "flag", change: "removed", requires: "major", compat: "breaking", confirm: "none",
    message: "{owner} no longer accepts {name}", hint: "scripts that pass {name} to {owner} now fail", reference: `${TABLE}: param removed (in); ${T} T06, T11` },
  { id: "cli.flag.renamed", symbolKind: "flag", change: "renamed", requires: "major", compat: "breaking", confirm: "none",
    message: "{old} on {owner} is now {name}", reference: `${TABLE}: a flag is matched by its name` },
  { id: "cli.flag.became-required", symbolKind: "flag", change: "now-required", requires: "major", compat: "breaking", confirm: "none",
    message: "{name} on {owner} is now required", reference: `${TABLE}: param now required; ${T} T09` },
  { id: "cli.flag.became-optional", symbolKind: "flag", change: "now-optional", requires: "minor", compat: "additive", confirm: "none",
    message: "{name} on {owner} is now optional", reference: `${TABLE}: field now-optional (in)` },
  { id: "cli.flag.type-narrowed", symbolKind: "flag", change: "type-narrowed", requires: "major", compat: "breaking", confirm: "none",
    message: "{name} on {owner} now takes {to} instead of {from}", reference: `${TABLE}: param type narrowed (in)` },
  // A flag value is text on the command line: a type change moves what the CLI parses, and a script that passed a
  // valid value before usually still does (integer to string). The design table says major; the label says not breaking.
  { id: "cli.flag.type-changed", symbolKind: "flag", change: "type-changed", requires: "minor", compat: "behavioral", confirm: "none",
    message: "{name} on {owner} now takes {to} instead of {from}", hint: "check scripts that pass {name}: the value is parsed as {to} now", reference: `${T} T07: a flag value is text, so integer to string keeps scripts working` },
  { id: "cli.flag.type-widened", symbolKind: "flag", change: "type-widened", requires: "minor", compat: "additive", confirm: "none",
    message: "{name} on {owner} now also takes {to}", reference: `${TABLE}: param type widened (in)` },
  { id: "cli.flag.member-removed", symbolKind: "flag", change: "member-removed", requires: "major", compat: "breaking", confirm: "none",
    message: "{name} on {owner} no longer accepts the value {member}", reference: `${TABLE}: enum member removed; ${T} T08` },
  { id: "cli.flag.member-added", symbolKind: "flag", change: "member-added", requires: "minor", compat: "additive", confirm: "none",
    message: "{name} on {owner} now also accepts the value {member}", reference: `${TABLE}: enum member added to an input is additive` },
  { id: "cli.flag.deprecated", symbolKind: "flag", change: "deprecated", requires: "patch", compat: "cosmetic", confirm: "none",
    message: "{name} on {owner} is deprecated", reference: `${TABLE}: deprecated` },
  { id: "cli.flag.origin-changed", symbolKind: "flag", change: "origin-changed", requires: "major", compat: "breaking", confirm: "none",
    message: "{name} on {owner} now sends a different field", reference: `${TABLE}: origin-changed` },

  // Positionals, keyed by position.
  { id: "cli.positional.added-required", symbolKind: "positional", change: "added", required: true, requires: "major", compat: "breaking", confirm: "none",
    message: "{owner} now takes a required argument {name}", reference: `${TABLE}: param added, required` },
  { id: "cli.positional.added", symbolKind: "positional", change: "added", required: false, requires: "minor", compat: "additive", confirm: "none",
    message: "{owner} now takes an optional argument {name}", reference: `${TABLE}: an added optional param is additive` },
  { id: "cli.positional.removed", symbolKind: "positional", change: "removed", requires: "major", compat: "breaking", confirm: "none",
    message: "{owner} no longer takes the argument {name}", reference: `${TABLE}: param removed (in)` },
  { id: "cli.positional.became-required", symbolKind: "positional", change: "now-required", requires: "major", compat: "breaking", confirm: "none",
    message: "the argument {name} of {owner} is now required", reference: `${TABLE}: param now required` },
  { id: "cli.positional.became-optional", symbolKind: "positional", change: "now-optional", requires: "minor", compat: "additive", confirm: "none",
    message: "the argument {name} of {owner} is now optional", reference: `${TABLE}: field now-optional (in)` },
  { id: "cli.positional.type-narrowed", symbolKind: "positional", change: "type-narrowed", requires: "major", compat: "breaking", confirm: "none",
    message: "the argument {name} of {owner} now takes {to} instead of {from}", reference: `${TABLE}: param type narrowed (in)` },
  { id: "cli.positional.type-changed", symbolKind: "positional", change: "type-changed", requires: "minor", compat: "behavioral", confirm: "none",
    message: "the argument {name} of {owner} now takes {to} instead of {from}", reference: `${T} T07: a command line value is text` },
  { id: "cli.positional.type-widened", symbolKind: "positional", change: "type-widened", requires: "minor", compat: "additive", confirm: "none",
    message: "the argument {name} of {owner} now also takes {to}", reference: `${TABLE}: param type widened (in)` },
  { id: "cli.positional.member-removed", symbolKind: "positional", change: "member-removed", requires: "major", compat: "breaking", confirm: "none",
    message: "the argument {name} of {owner} no longer accepts the value {member}", reference: `${TABLE}: enum member removed` },
  { id: "cli.positional.member-added", symbolKind: "positional", change: "member-added", requires: "minor", compat: "additive", confirm: "none",
    message: "the argument {name} of {owner} now also accepts the value {member}", reference: `${TABLE}: enum member added to an input is additive` },
  { id: "cli.positional.deprecated", symbolKind: "positional", change: "deprecated", requires: "patch", compat: "cosmetic", confirm: "none",
    message: "the argument {name} of {owner} is deprecated", reference: `${TABLE}: deprecated` },
  { id: "cli.positional.origin-changed", symbolKind: "positional", change: "origin-changed", requires: "major", compat: "breaking", confirm: "none",
    message: "the argument {name} of {owner} now sends a different field", reference: `${TABLE}: origin-changed` },

  // Env names and exit codes, once PR 7's contract sections carry them.
  { id: "cli.env.removed", symbolKind: "env", change: "removed", requires: "major", compat: "breaking", confirm: "none",
    message: "the CLI no longer reads {name}", reference: "design-pr8 8: PR 7 CliContractSection env" },
  { id: "cli.env.added", symbolKind: "env", change: "added", requires: "minor", compat: "additive", confirm: "none",
    message: "the CLI now reads {name}", reference: "design-pr8 8: PR 7 CliContractSection env" },
  { id: "cli.exit-code.removed", symbolKind: "exit-code", change: "removed", requires: "major", compat: "breaking", confirm: "none",
    message: "the CLI no longer exits with {name}", reference: "design-pr8 8: PR 7 CliContractSection exitCodes" },
  { id: "cli.exit-code.added", symbolKind: "exit-code", change: "added", requires: "minor", compat: "behavioral", confirm: "none",
    message: "the CLI can now exit with {name}", reference: "design-pr8 8: PR 7 CliContractSection exitCodes" },
] satisfies SurfaceRule[]);
