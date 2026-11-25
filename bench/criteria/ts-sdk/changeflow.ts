// The change flow of a kit's own generator, run on private copies of the kit (C2 follow-up): the
// kit's spec gets one response field of an operation removed in place (the owner edits the spec the
// kit carries), then the generator runs from the copy the way its docs and bench journey J03 say
// (`bump --base-spec <v1> --write` to approve a release, `generate` to rebuild, `publish ... --npm
// --previous-manifest` as the release dry run). Used by Te3 (the release gate) and D3 (the changelog
// after a change). The original kit is never written.
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parse, stringify } from "yaml";
import type { RunContext } from "../../core/criterion.js";
import { deref } from "../../core/spec.js";
import type { PythonToolchain } from "../../core/toolchain.js";
import { kitSpec, operationOf, type SpecDoc } from "../mcp/regen.js";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Remove one top-level property (not the id) from the success schema of opKey; returns its name. */
export function removeResponseField(doc: SpecDoc, opKey: string): string | undefined {
  const op = operationOf(doc, opKey);
  const responses = op && isObject(op.responses) ? op.responses : undefined;
  const code = responses ? Object.keys(responses).filter((key) => /^2\d\d$/.test(key)).sort()[0] : undefined;
  const response = code ? deref(doc, responses![code]) : undefined;
  const content = isObject(response) && isObject(response.content) ? response.content : {};
  const media = Object.entries(content).find(([type]) => /json/i.test(type))?.[1];
  const raw = isObject(media) ? media.schema : undefined;
  const schema = deref(doc, raw);
  if (!isObject(schema) || !isObject(schema.properties)) return undefined;
  const name = Object.keys(schema.properties).find((key) => key !== "id") ?? Object.keys(schema.properties)[0];
  if (!name) return undefined;
  delete schema.properties[name];
  if (Array.isArray(schema.required)) schema.required = schema.required.filter((entry) => entry !== name);
  return name;
}

export interface KitCopy {
  /** The copy (a whole kit folder). */
  dir: string;
  /** The unchanged spec text, written next to the copy (the v1 a release is compared with). */
  v1: string;
  /** The response field the edit removed. */
  removed?: string;
}

let seq = 0;

/**
 * A private copy of the subject kit whose own spec lost one response field of opKey (the edit is in
 * place, so `generate` with no arguments rebuilds from it). Release output, installs and bench's own
 * files are not copied.
 */
export function kitCopyWithoutField(ctx: Pick<RunContext, "subject" | "scratch">, label: string, opKey: string): KitCopy | { unknown: string } {
  const spec = kitSpec(ctx.subject.root);
  if (!spec) return { unknown: "the kit ships no copy of its spec" };
  seq += 1;
  const dir = join(ctx.scratch, `${label}-${seq}`, "kit");
  const root = ctx.subject.root;
  cpSync(root, dir, {
    recursive: true,
    filter: (source) => {
      const rel = relative(root, source).split("\\").join("/");
      return !/^(release|node_modules)(\/|$)|^\.bench-/.test(rel);
    },
  });
  const v1 = join(ctx.scratch, `${label}-${seq}`, `v1${spec.json ? ".json" : ".yaml"}`);
  writeFileSync(v1, spec.text);
  const doc = (spec.json ? JSON.parse(spec.text) : parse(spec.text)) as SpecDoc;
  const removed = removeResponseField(doc, opKey);
  if (!removed) return { unknown: `the response of ${opKey} has no field to remove` };
  const target = join(dir, relative(root, spec.path));
  writeFileSync(target, spec.json ? `${JSON.stringify(doc, null, 2)}\n` : stringify(doc));
  return { dir, v1, removed };
}

/** The env of a release dry run: the pinned Python release tools first on PATH, npm at a dead local registry with no retries. */
export function releaseEnv(ctx: Pick<RunContext, "scratch">, chain: PythonToolchain | { missing: string }): Record<string, string> {
  return {
    ...("missing" in chain ? {} : { PATH: chain.path() }),
    npm_config_registry: "http://127.0.0.1:9/",
    npm_config_fetch_retries: "0",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_cache: join(ctx.scratch, "npm-cache"),
    npm_config_logs_dir: join(ctx.scratch, "npm-logs"),
    npm_config_update_notifier: "false",
  };
}

/** The version a kit folder declares (package.json), or undefined. */
export function kitVersion(dir: string): string | undefined {
  const path = join(dir, "package.json");
  if (!existsSync(path)) return undefined;
  try {
    const version = (JSON.parse(readFileSync(path, "utf8")) as { version?: unknown }).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/** True when `to` is a breaking step from `from` under semver: a new major, or a new minor below 1.0. */
export function breakingStep(from: string | undefined, to: string | undefined): boolean {
  const parse3 = (version: string | undefined) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(version ?? "")?.slice(1, 4).map(Number);
  const a = parse3(from);
  const b = parse3(to);
  if (!a || !b) return false;
  if (b[0]! > a[0]!) return true;
  return a[0] === 0 && b[0] === 0 && b[1]! > a[1]!;
}

/** Text of the release notes a kit folder carries (CHANGELOG.md and MIGRATION.md). */
export function releaseNotes(dir: string): string {
  return ["CHANGELOG.md", "MIGRATION.md"]
    .map((name) => join(dir, name))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
}

/** A pattern that finds `name` as a whole word (a field name in release notes or gate output). */
export function wordPattern(name: string): RegExp {
  return new RegExp(`\\b${name.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&")}\\b`);
}
