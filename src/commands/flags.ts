// The flag sets every legacy command accepts, and the argument helpers, moved unchanged from
// src/cli.ts. A command row in src/commands/index.ts with flags "legacy-global" is checked against
// VALUE_FLAGS and BOOLEAN_FLAGS (today's behavior); a row with its own list is checked against it.
import { formatHelp } from "../help.js";
import { ALLOW_PRIVATE_SPEC_URL_FLAG } from "../spec-source.js";
import { ALLOW_STUB_FLAG } from "../stub.js";
import { GITHUB_BOOLEAN_FLAGS, GITHUB_VALUE_FLAGS } from "../github/flags.js";
import type { FlagSpec } from "./registry.js";

export function usage(topic?: string): never {
  process.stderr.write(formatHelp(topic));
  process.exit(2);
}

export function arg(name: string, argv: string[]): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  return argv[i + 1];
}

export function argsAll(name: string, argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1];
    if (argv[i] === name && value) {
      out.push(value);
      i += 1;
    }
  }
  return out;
}

export function positiveNumberFlag(name: string, raw: string | undefined, integer = false): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) {
    process.stderr.write(`${name} must be a positive${integer ? " integer" : " number"}\n`);
    process.exit(2);
  }
  return value;
}

export function strictFlagValue(name: string, argv: string[]): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    process.stderr.write(`${name} requires a value\n`);
    process.exit(2);
  }
  return value;
}

export const VALUE_FLAGS = new Set([
  "--out",
  "--mcp",
  "--mode",
  "--previous",
  "--config",
  "--base-url",
  "--ir",
  "--gen",
  "--limit",
  "--tasks",
  "--only",
  "--port",
  "--scenarios",
  "--header",
  "--token",
  "--spec",
  "--class",
  "--language",
  "--registry",
  "--exports",
  "--ctor",
  "--import",
  "--from-dir",
  "--pkg-version",
  "--sandbox",
  "--accept",
  "--date",
  "--dir",
  "--lang",
  "--opponent",
  "--against",
  "--emulate",
  "--jobs",
  "--timeout",
  "--lock",
  "--policy-lock",
  "--shard",
  "--kind",
  "--input-dir",
  "--previous-manifest",
  "--evidence",
  "--validator",
  "--blind-bundle",
  "--source-root",
  "--max-omitted",
  "--type",
  "--url",
  "--docs",
  "--stale-days",
  "--title",
  "--sdk",
  "--har",
  "--postman",
  "--target",
  "--env",
  "--redact",
  "--max-body",
  "--report",
  ...GITHUB_VALUE_FLAGS,
]);

// Every flag any command reads. A flag outside this set is a typo (--ot for
// --out) that would otherwise be silently ignored and change behavior.
export const BOOLEAN_FLAGS = new Set([
  "--accept-all", "--all", "--baseline", "--claims-max-ops", "--demo", "--fail-on-predicted",
  "--force", "--help", "--house", "--json", "--matrix", "--no-docker", "--no-generator",
  "--no-house", "--no-install", "--no-sanitize", "--observe", "--proposals", "--python",
  "--python-lie", "--review", "--sanitize", "--skip-runtime", ALLOW_STUB_FLAG, ALLOW_PRIVATE_SPEC_URL_FLAG,
  "--live", "--npm", "--pypi",
  "--initial-release",
  "--update-lock",
  "--accept-removals",
  "--fetch-refs",
  "--no-sweep",
  "--require-oracle",
  "--explain",
  "--fresh", "--why", "--md", "--strict",
  "--skip-go-gate",
  // generate's kit gates (src/emit/gates.ts): every language, or a list as --skip-gates=ts,python,go; --gate=fast names
  // the compile gates explicitly, --gate=full adds the test runners.
  "--skip-gates", "--gate=fast", "--gate=full",
  "--no-registry",
  "--fail-on-auth", "--require-live",
  // Hidden: `inspect --graph` prints the model block alone, with graphBytes.
  "--graph",
  ...GITHUB_BOOLEAN_FLAGS,
]);

/** helpHint is where the caller's help lives: `lockstep help <cmd>` by default, `pnpm bench lab help <cmd>` for lab commands. */
export function rejectUnknownFlags(command: string, argv: string[], helpHint = `lockstep help ${command}`): void {
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (!value) continue;
    if (VALUE_FLAGS.has(value)) {
      i += 1;
      continue;
    }
    if (value === "-h" || BOOLEAN_FLAGS.has(value) || value.startsWith("--skip-gates=")) continue;
    if (value.startsWith("--")) {
      process.stderr.write(`unknown flag ${value} for ${command}. Run ${helpHint}.\n`);
      process.exit(2);
    }
  }
}

/** A command with its own flag list accepts only those flags, plus --help and -h. */
export function rejectFlagsOutside(command: string, argv: string[], specs: readonly FlagSpec[]): void {
  const values = new Set(specs.filter((spec) => spec.kind === "value").map((spec) => spec.name as string));
  const booleans = new Set(specs.filter((spec) => spec.kind === "boolean").map((spec) => spec.name as string));
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (!value) continue;
    if (values.has(value)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        process.stderr.write(`${value} requires a value\n`);
        process.exit(2);
      }
      i += 1;
      continue;
    }
    if (value === "-h" || value === "--help" || booleans.has(value)) continue;
    // `--skip-gates=ts,go`: the languages are checked by gateTargets (src/emit/gate-flags.ts).
    if (booleans.has("--skip-gates") && value.startsWith("--skip-gates=")) continue;
    if (value.startsWith("--")) {
      process.stderr.write(`unknown flag ${value} for ${command}. Run lockstep help ${command}.\n`);
      process.exit(2);
    }
  }
}

export function positionals(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (!value) continue;
    if (VALUE_FLAGS.has(value)) {
      i += 1;
      continue;
    }
    if (value.startsWith("-")) continue;
    out.push(value);
  }
  return out;
}

export function parseHeaders(argv: string[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const raw of argsAll("--header", argv)) {
    const split = raw.indexOf(":");
    if (split === -1) continue;
    headers[raw.slice(0, split).trim().toLowerCase()] = raw.slice(split + 1).trim();
  }
  return headers;
}
