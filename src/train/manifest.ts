/**
 * The release train's target list (design-pr8 2.10): which repositories follow one API spec, and how each one is
 * kept up to date. One file, `.lockstep/train.yml`:
 *
 *   schema: lockstep.train/v1
 *   spec: openapi.yaml
 *   targets:
 *     - id: acme-node
 *       kind: sdk
 *       language: ts
 *       repo: acme/acme-node
 *       ownership: generated-with-custom   # generated | generated-with-custom | handwritten
 *       versionPolicy: independent         # kit | independent
 *
 * A legacy `.lockstep/fleet.yml` (the old sync's file) is read too and mapped to targets, with a printed notice.
 * The map: a generated SDK becomes an sdk target whose ownership is `generated` and whose version follows its own
 * release state; a hand-written SDK becomes a `handwritten` target in its language. Its old `branch:` key is kept,
 * so a branch outside lockstep/ is refused by the train instead of being silently renamed.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseRepo } from "../github/client.js";
import { LANGUAGES, type LanguageId } from "../lang.js";
import { globRegex } from "../read/files.js";
import { parseYaml } from "../source/yaml.js";

export const TRAIN_FILES = [".lockstep/train.yml", ".lockstep/train.yaml"] as const;
/** The old sync's file names, read with a notice. */
export const LEGACY_FLEET_FILES = [".lockstep/fleet.yml", ".lockstep/fleet.yaml", "lockstep.fleet.yml", "lockstep.fleet.yaml"] as const;
export const TRAIN_SCHEMA = "lockstep.train/v1";

export type TargetKind = "sdk" | "cli" | "mcp" | "docs";
export type Ownership = "generated" | "generated-with-custom" | "handwritten";
export type VersionPolicy = "kit" | "independent";

export interface TrainTarget {
  /** Stable id; the branch is "lockstep/<id>". It is also part of the hidden markers, so renaming it orphans the open pull request. */
  id: string;
  kind: TargetKind;
  /** A LanguageId (src/lang.ts). Required for a hand-written SDK; for a generated SDK it picks the package whose decision is the target's. */
  language?: LanguageId;
  /** "owner/name". */
  repo: string;
  /** Folder of the kit (or of the hand-written package) inside the repository. "" is the root. */
  path: string;
  /** Base branch. Default: the repository's default branch. */
  base?: string;
  ownership: Ownership;
  /** kit: the kit's version. independent: the target's own release state, bumped by its own package decision. */
  versionPolicy: VersionPolicy;
  /** Globs of kit paths this target takes. Default: every file. */
  include?: readonly string[];
  draft?: boolean;
  /** Labels on the pull request or the issue. The first one also finds the issue again. */
  labels?: readonly string[];
  /** A local checkout of a hand-written SDK, read for the file and line of each affected call. Absolute. */
  checkout?: string;
  /** Legacy fleet files only: the branch they named. The train refuses any branch outside lockstep/. */
  branch?: string;
}

export interface TrainManifest {
  schema: typeof TRAIN_SCHEMA;
  /** The spec the train follows, absolute. Absent: the spec the command is given. */
  spec?: string;
  targets: TrainTarget[];
  /** Where it was read from, absolute. */
  path: string;
  /** Set when a legacy fleet file was read. */
  legacy?: { notice: string };
}

const ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const KINDS: readonly TargetKind[] = ["sdk", "cli", "mcp", "docs"];
const OWNERSHIPS: readonly Ownership[] = ["generated", "generated-with-custom", "handwritten"];
const POLICIES: readonly VersionPolicy[] = ["kit", "independent"];
const LANGUAGE_ALIASES: Readonly<Record<string, LanguageId>> = { typescript: "ts", node: "ts", javascript: "js", py: "python", golang: "go" };

function record(value: unknown, where: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where} must be a mapping`);
  return value as Record<string, unknown>;
}

function only(rec: Record<string, unknown>, keys: readonly string[], where: string): void {
  for (const key of Object.keys(rec)) {
    if (!keys.includes(key)) throw new Error(`${where}: unknown key "${key}". Known keys: ${keys.join(", ")}.`);
  }
}

function text(rec: Record<string, unknown>, key: string, where: string): string | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`${where}.${key} must be a non-empty string`);
  return value.trim();
}

function list(rec: Record<string, unknown>, key: string, where: string): string[] | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) throw new Error(`${where}.${key} must be a list of strings`);
  return (value as string[]).map((item) => item.trim());
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T, where: string): T {
  if (value === undefined) return fallback;
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`${where} must be ${allowed.join(", ")} (got "${value}")`);
  return value as T;
}

function language(raw: string | undefined, where: string): LanguageId | undefined {
  if (raw === undefined) return undefined;
  const lower = raw.toLowerCase();
  const id = LANGUAGE_ALIASES[lower] ?? lower;
  const known = LANGUAGES.find((row) => row.id === id);
  if (!known) throw new Error(`${where}.language must be one of ${LANGUAGES.map((row) => row.id).join(", ")} (got "${raw}")`);
  return known.id;
}

/** A folder inside a repository: relative, no "..", no leading slash. "" is the root. */
function folder(raw: string | undefined, where: string): string {
  const cleaned = (raw ?? ".").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (cleaned === "." || cleaned === "") return "";
  if (cleaned.startsWith("/") || cleaned.split("/").some((part) => part === ".." || part === "" || part === ".")) {
    throw new Error(`${where}.path must be a folder inside the repository, without ".."`);
  }
  return cleaned;
}

function checkId(id: string | undefined, where: string, seen: Set<string>): string {
  if (!id || !ID.test(id)) throw new Error(`${where}.id must be lower-case letters, digits, ".", "_" or "-" (got ${JSON.stringify(id)})`);
  if (seen.has(id)) throw new Error(`${where}.id "${id}" is used twice`);
  seen.add(id);
  return id;
}

function checkRepo(value: string | undefined, where: string): string {
  if (!value) throw new Error(`${where}.repo is required, as owner/name`);
  const repo = parseRepo(value);
  return `${repo.owner}/${repo.repo}`;
}

/** The repository a file under `.lockstep/` describes is the one a level up. */
function baseDirOf(path: string): string {
  const dir = dirname(resolve(path));
  return dir.endsWith("/.lockstep") || dir.endsWith("\\.lockstep") ? dirname(dir) : dir;
}

export function parseTrain(source: string, path: string): TrainManifest {
  const root = record(parseYaml(source) ?? {}, "train file");
  only(root, ["schema", "spec", "targets"], "train file");
  if (root.schema !== TRAIN_SCHEMA) throw new Error(`train file: schema must be ${TRAIN_SCHEMA}`);
  const baseDir = baseDirOf(path);
  const rows = root.targets;
  if (!Array.isArray(rows) || !rows.length) throw new Error("train file needs a non-empty targets list");
  const seen = new Set<string>();
  const targets = rows.map((raw, index): TrainTarget => {
    const where = `targets[${index}]`;
    const rec = record(raw, where);
    only(rec, ["id", "kind", "language", "repo", "path", "base", "ownership", "versionPolicy", "include", "draft", "labels", "checkout"], where);
    const id = checkId(text(rec, "id", where), where, seen);
    const kind = oneOf(text(rec, "kind", where), KINDS, "sdk", `${where}.kind`);
    const ownership = oneOf(text(rec, "ownership", where), OWNERSHIPS, "generated", `${where}.ownership`);
    const lang = language(text(rec, "language", where), where);
    if (ownership === "handwritten" && !lang) throw new Error(`${where}: a handwritten target needs language`);
    if (ownership === "handwritten" && kind !== "sdk") throw new Error(`${where}: only an sdk target can be handwritten`);
    const base = text(rec, "base", where);
    const include = list(rec, "include", where);
    const labels = list(rec, "labels", where);
    const checkout = text(rec, "checkout", where);
    if (rec.draft !== undefined && typeof rec.draft !== "boolean") throw new Error(`${where}.draft must be true or false`);
    return {
      id,
      kind,
      ...(lang ? { language: lang } : {}),
      repo: checkRepo(text(rec, "repo", where), where),
      path: folder(text(rec, "path", where), where),
      ...(base ? { base } : {}),
      ownership,
      versionPolicy: oneOf(text(rec, "versionPolicy", where), POLICIES, "kit", `${where}.versionPolicy`),
      ...(include ? { include } : {}),
      ...(rec.draft === true ? { draft: true } : {}),
      ...(labels ? { labels } : {}),
      ...(checkout ? { checkout: resolve(baseDir, checkout) } : {}),
    };
  });
  const spec = text(root, "spec", "train file");
  return { schema: TRAIN_SCHEMA, ...(spec ? { spec: resolve(baseDir, spec) } : {}), targets, path: resolve(path) };
}

/** The old sync's fleet file, mapped to train targets. */
export function parseLegacyFleet(source: string, path: string): TrainManifest {
  const root = record(parseYaml(source) ?? {}, "fleet file");
  only(root, ["sdks", "docs"], "fleet file");
  const baseDir = baseDirOf(path);
  const rows = root.sdks;
  if (!Array.isArray(rows) || !rows.length) throw new Error("fleet file needs a non-empty sdks list");
  const seen = new Set<string>();
  const notes: string[] = [];
  const targets = rows.map((raw, index): TrainTarget => {
    const where = `sdks[${index}]`;
    const rec = record(raw, where);
    const id = checkId(text(rec, "id", where), where, seen);
    const repo = checkRepo(text(rec, "repo", where), where);
    const kind = text(rec, "kind", where) ?? "generated";
    if (kind === "generated") {
      only(rec, ["id", "repo", "kind", "label", "base", "path", "include", "branch", "allowWorkflows", "draft"], where);
      if (rec.allowWorkflows === true) notes.push(`${id}: allowWorkflows is not read; the train never writes under .github/workflows`);
      const base = text(rec, "base", where);
      const include = list(rec, "include", where);
      const branch = text(rec, "branch", where);
      return {
        id,
        kind: "sdk",
        repo,
        path: folder(text(rec, "path", where), where),
        ...(base ? { base } : {}),
        ownership: "generated",
        versionPolicy: "independent",
        ...(include ? { include } : {}),
        ...(rec.draft === true ? { draft: true } : {}),
        ...(branch ? { branch } : {}),
      };
    }
    if (kind === "handwritten") {
      only(rec, ["id", "repo", "kind", "label", "language", "checkout", "labels"], where);
      const lang = language(text(rec, "language", where), where);
      if (!lang) throw new Error(`${where}.language must be typescript, python or go`);
      const checkout = text(rec, "checkout", where);
      return {
        id,
        kind: "sdk",
        language: lang,
        repo,
        path: "",
        ownership: "handwritten",
        versionPolicy: "independent",
        labels: list(rec, "labels", where) ?? ["lockstep"],
        ...(checkout ? { checkout: resolve(baseDir, checkout) } : {}),
      };
    }
    throw new Error(`${where}.kind must be generated or handwritten`);
  });
  if (root.docs !== undefined) notes.push("docs is not read; the docs example scan is gone");
  const notice = [`${path} is the old fleet file; the train reads it as ${targets.length} target${targets.length === 1 ? "" : "s"}. Move it to ${TRAIN_FILES[0]} (schema ${TRAIN_SCHEMA}).`, ...notes].join(" ");
  return { schema: TRAIN_SCHEMA, targets, path: resolve(path), legacy: { notice } };
}

/** Reads train.yml, or a legacy fleet file (with its notice). An explicit path may be either: the schema key tells them apart. */
export function loadTrain(cwd: string, explicit?: string): TrainManifest | undefined {
  const path = explicit
    ? resolve(cwd, explicit)
    : [...TRAIN_FILES, ...LEGACY_FLEET_FILES].map((name) => join(cwd, name)).find((candidate) => existsSync(candidate));
  if (!path) return undefined;
  if (!existsSync(path)) throw new Error(`train file ${path} not found`);
  const source = readFileSync(path, "utf8");
  const schema = record(parseYaml(source) ?? {}, "train file").schema;
  return schema === TRAIN_SCHEMA ? parseTrain(source, path) : parseLegacyFleet(source, path);
}

/** Whether a kit path is one the target takes. */
export function includes(target: TrainTarget, kitPath: string): boolean {
  return !target.include?.length || globRegex(target.include).test(kitPath);
}

/** The repository path of a kit path. */
export function repoPathOf(target: TrainTarget, kitPath: string): string {
  return target.path ? `${target.path}/${kitPath}` : kitPath;
}
