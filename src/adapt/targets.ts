// What `adapt` was asked to read, worked out from its arguments alone. Kept apart from command.ts, which
// loads the mapper, the emitters and the installers: the command module starts the read of a --from-dir
// folder from here, in the reader's worker, before it loads any of that and before it loads the spec.
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { ReadResult } from "../read/index.js";
import { readSdkIsolated } from "../read/isolate.js";
import { ADAPT_LANGUAGES, type AdaptEcosystem, type AdaptLanguage } from "./types.js";

export class AdaptUsageError extends Error {}


export interface AdaptTarget {
  language: AdaptLanguage;
  ecosystem: AdaptEcosystem;
  /** Package name for npm and PyPI, a label for a local folder. */
  package: string;
  /** Local folder or file to read instead of installing. */
  fromDir?: string;
  /** Came from a bare name that asks both registries: missing from one of them is not an error. */
  bare?: boolean;
  /** An exact version to install: resend@6.38.1, pypi:resend==2.51.0. */
  version?: string;
}

const LANGUAGES: Record<string, AdaptLanguage> = { ts: "ts", typescript: "ts", js: "ts", javascript: "ts", py: "py", python: "py" };

export function parseAdaptLanguage(flag: string | undefined): AdaptLanguage | undefined {
  if (flag === undefined) return undefined;
  const language = LANGUAGES[flag.toLowerCase()];
  if (!language) throw new AdaptUsageError(`--language ${flag}: adapt reads ts, js and py SDKs. Go, Ruby, PHP and Java SDKs can be compared with lockstep fleet.`);
  return language;
}

export function detectLocalLanguage(dir: string): AdaptLanguage | undefined {
  const absolute = resolve(dir);
  if (statSync(absolute).isFile()) return /\.py$/.test(absolute) ? "py" : /\.[cm]?[jt]sx?$/.test(absolute) ? "ts" : undefined;
  if (existsSync(join(absolute, "package.json"))) return "ts";
  if (["pyproject.toml", "setup.py", "setup.cfg", "__init__.py"].some((name) => existsSync(join(absolute, name)))) return "py";
  const names = readdirSync(absolute);
  if (names.some((name) => name.endsWith(".py"))) return "py";
  if (names.some((name) => /\.[cm]?[jt]s$/.test(name))) return "ts";
  return undefined;
}

/** The one target --from-dir names: the folder as it is, in the language given or found in it. */
export function localTarget(positionals: string[], options: { language?: AdaptLanguage; fromDir: string }): AdaptTarget {
  const language = options.language ?? detectLocalLanguage(options.fromDir);
  if (!language) throw new AdaptUsageError(`${options.fromDir}: no TypeScript, JavaScript or Python source found. Pass --language.`);
  return { language, ecosystem: "local", package: positionals[0] ?? basename(resolve(options.fromDir)), fromDir: options.fromDir };
}

/** Reads of --from-dir targets that were started early, by readKey. */
export type EarlyReads = ReadonlyMap<string, Promise<ReadResult>>;

export function readKey(target: AdaptTarget, dir: string): string {
  return `${target.language}\0${target.package}\0${dir}`;
}

/** The one read adapt makes of a target's folder. */
export function readTarget(target: AdaptTarget, dir: string): Promise<ReadResult> {
  return readSdkIsolated(dir, { label: target.package, kind: "sdk", languages: target.language === "ts" ? ["ts", "js"] : [ADAPT_LANGUAGES[target.language]] });
}

/**
 * Start reading the --from-dir folder now. Arguments adapt will refuse start nothing: the refusal comes from
 * where it always did. The read is the one locate() would make, and locate() takes it by its key.
 */
export function startReads(positionals: string[], language: string | undefined, fromDir: string): EarlyReads {
  const reads = new Map<string, Promise<ReadResult>>();
  try {
    const target = localTarget(positionals, { ...(parseAdaptLanguage(language) ? { language: parseAdaptLanguage(language)! } : {}), fromDir });
    const dir = resolve(fromDir);
    reads.set(readKey(target, dir), readTarget(target, dir));
  } catch {
    reads.clear();
  }
  return reads;
}
