import { existsSync, readFileSync } from "node:fs";
import type { GeneratedLanguageWord } from "../client/targets/registry.js";
import { dirname, join, resolve } from "node:path";
import { parseYaml } from "../source/yaml.js";
import { parseRepo, type RepoRef } from "./client.js";

/**
 * The fleet file lists the SDK repositories that follow one API spec.
 *
 *   # .lockstep/fleet.yml
 *   sdks:
 *     - id: node
 *       repo: acme/acme-node
 *       kind: generated          # Lockstep regenerates it and opens a fix pull request
 *       path: .                  # where the kit lives inside that repository
 *     - id: python
 *       repo: acme/acme-python
 *       kind: handwritten        # Lockstep cannot regenerate it; it opens one issue
 *       language: python
 *       checkout: ../acme-python # a local checkout to scan for file and line
 *   docs:
 *     - docs                     # folders of Markdown to scan for affected examples
 */

export type SdkLanguage = GeneratedLanguageWord;

interface TargetBase {
  /** Short stable name. It is part of the branch name and of the hidden markers, so renaming it orphans the old pull request. */
  id: string;
  repo: RepoRef;
  label: string;
}

export interface GeneratedTarget extends TargetBase {
  kind: "generated";
  /** Branch the fix pull request targets. Default: the repository's default branch. */
  base?: string;
  /** Folder inside the SDK repository that holds the kit. "" is the root. */
  path: string;
  /** Kit files to sync, as globs. Default: every generated file. */
  include?: string[];
  /** Branch the bot owns. Default: lockstep/sync-<id>. */
  branch: string;
  /** Allow writing under .github/workflows. Needs a token with the workflows permission. */
  allowWorkflows: boolean;
  draft: boolean;
}

export interface HandwrittenTarget extends TargetBase {
  kind: "handwritten";
  language: SdkLanguage;
  /** Local checkout of the SDK, scanned for where each operation is implemented. */
  checkout?: string;
  /** Labels put on the issue. The first one is also how the issue is found again. */
  labels: string[];
}

export type FleetTarget = GeneratedTarget | HandwrittenTarget;

export interface FleetConfig {
  path: string;
  targets: FleetTarget[];
  /** Absolute folders of the customer's own docs. */
  docs: string[];
}

export const FLEET_FILES = [".lockstep/fleet.yml", ".lockstep/fleet.yaml", "lockstep.fleet.yml", "lockstep.fleet.yaml"];

const ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const BRANCH = /^(?!\/)(?!.*(?:\.\.|\/\/|@\{|\\|\s|[~^:?*\[]))[A-Za-z0-9._\/-]{1,200}(?<![./])$/;
const LANGUAGES: Record<string, SdkLanguage> = { typescript: "typescript", ts: "typescript", javascript: "typescript", js: "typescript", node: "typescript", python: "python", py: "python", go: "go", golang: "go" };

function record(value: unknown, where: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where} must be a mapping`);
  return value as Record<string, unknown>;
}

function only(rec: Record<string, unknown>, keys: string[], where: string): void {
  for (const key of Object.keys(rec)) {
    if (!keys.includes(key)) throw new Error(`${where}: unknown key "${key}". Known keys: ${keys.join(", ")}.`);
  }
}

function optionalString(rec: Record<string, unknown>, key: string, where: string): string | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`${where}.${key} must be a non-empty string`);
  return value.trim();
}

function stringList(rec: Record<string, unknown>, key: string, where: string): string[] | undefined {
  const value = rec[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) throw new Error(`${where}.${key} must be a list of strings`);
  return (value as string[]).map((item) => item.trim());
}

/** A kit folder inside a repository: relative, no "..", no leading slash. "" is the root. */
function kitFolder(raw: string | undefined, where: string): string {
  const cleaned = (raw ?? ".").replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (cleaned === "." || cleaned === "") return "";
  if (cleaned.startsWith("/") || cleaned.split("/").some((part) => part === ".." || part === "" || part === ".")) {
    throw new Error(`${where}.path must be a folder inside the repository, without ".."`);
  }
  return cleaned;
}

export function parseFleet(text: string, path: string): FleetConfig {
  const root = record(parseYaml(text) ?? {}, "fleet file");
  only(root, ["sdks", "docs"], "fleet file");
  const dir = dirname(resolve(path));
  // A fleet file under .lockstep/ describes the repository one level up.
  const baseDir = dir.endsWith("/.lockstep") || dir.endsWith("\\.lockstep") ? dirname(dir) : dir;
  const rows = root.sdks;
  if (!Array.isArray(rows) || !rows.length) throw new Error("fleet file needs a non-empty sdks list");
  const seen = new Set<string>();
  const targets = rows.map((raw, index): FleetTarget => {
    const where = `sdks[${index}]`;
    const rec = record(raw, where);
    const id = optionalString(rec, "id", where);
    if (!id || !ID.test(id)) throw new Error(`${where}.id must be lower-case letters, digits, ".", "_" or "-" (got ${JSON.stringify(rec.id)})`);
    if (seen.has(id)) throw new Error(`${where}.id "${id}" is used twice`);
    seen.add(id);
    const repoText = optionalString(rec, "repo", where);
    if (!repoText) throw new Error(`${where}.repo is required, as owner/name`);
    const repo = parseRepo(repoText);
    const kind = optionalString(rec, "kind", where) ?? "generated";
    const label = optionalString(rec, "label", where) ?? `${repo.owner}/${repo.repo}`;
    if (kind === "generated") {
      only(rec, ["id", "repo", "kind", "label", "base", "path", "include", "branch", "allowWorkflows", "draft"], where);
      const branch = optionalString(rec, "branch", where) ?? `lockstep/sync-${id}`;
      if (!BRANCH.test(branch)) throw new Error(`${where}.branch "${branch}" is not a valid branch name`);
      const base = optionalString(rec, "base", where);
      if (base && !BRANCH.test(base)) throw new Error(`${where}.base "${base}" is not a valid branch name`);
      if (base === branch) throw new Error(`${where}: branch and base are the same branch`);
      const include = stringList(rec, "include", where);
      return {
        id,
        repo,
        label,
        kind: "generated",
        ...(base ? { base } : {}),
        path: kitFolder(optionalString(rec, "path", where), where),
        ...(include ? { include } : {}),
        branch,
        allowWorkflows: rec.allowWorkflows === true,
        draft: rec.draft === true,
      };
    }
    if (kind === "handwritten") {
      only(rec, ["id", "repo", "kind", "label", "language", "checkout", "labels"], where);
      const language = LANGUAGES[(optionalString(rec, "language", where) ?? "").toLowerCase()];
      if (!language) throw new Error(`${where}.language must be typescript, python or go`);
      const checkout = optionalString(rec, "checkout", where);
      return {
        id,
        repo,
        label,
        kind: "handwritten",
        language,
        ...(checkout ? { checkout: resolve(baseDir, checkout) } : {}),
        labels: stringList(rec, "labels", where) ?? ["lockstep"],
      };
    }
    throw new Error(`${where}.kind must be generated or handwritten`);
  });
  const docs = (stringList(root, "docs", "fleet file") ?? []).map((folder) => resolve(baseDir, folder));
  return { path: resolve(path), targets, docs };
}

/** Find and load the fleet file: an explicit path, or the first known name under `cwd`. */
export function loadFleet(cwd: string, explicit?: string): FleetConfig | undefined {
  const path = explicit ? resolve(cwd, explicit) : FLEET_FILES.map((name) => join(cwd, name)).find((candidate) => existsSync(candidate));
  if (!path) return undefined;
  if (!existsSync(path)) throw new Error(`fleet file ${path} not found`);
  return parseFleet(readFileSync(path, "utf8"), path);
}

/** Match a path against a small glob: `*` stays in one folder, `**` crosses folders. */
export function globMatch(pattern: string, path: string): boolean {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\/?/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${source}$`).test(path);
}

export function included(target: GeneratedTarget, file: string): boolean {
  return !target.include || target.include.some((pattern) => globMatch(pattern, file));
}
