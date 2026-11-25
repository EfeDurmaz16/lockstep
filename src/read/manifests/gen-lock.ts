/**
 * Generator lock files that name the spec an SDK was built from. Each format was read on 2026-11-18:
 *   .speakeasy/gen.lock (mistralai/client-python): management.docChecksum, docVersion, speakeasyVersion
 *   .speakeasy/workflow.lock (same repo): targets.<name>.sourceRevisionDigest, one per target
 *   .codegen.json (box/box-typescript-sdk-gen): { "engineHash": "cc4f3ee", "specHash": "ae77fe0", "version": "1.19.1" }
 *   kiota-lock.json (digitalocean/dots): descriptionHash, descriptionLocation, kiotaVersion
 */
import type { RepoView } from "../../org/repo-view.js";
import { recordOf, stringOf } from "../../org/types.js";
import { baseName, inForeignDir, lineAt, readCapped, yamlKeyLines, type Manifest, type ManifestReader } from "./types.js";

const MAX_BYTES = 2 * 1024 * 1024;

function lockKind(path: string): "gen.lock" | "workflow.lock" | ".codegen.json" | "kiota-lock.json" | undefined {
  const base = baseName(path);
  if ((base === "gen.lock" || base === "workflow.lock") && path.split("/").slice(-2, -1)[0] === ".speakeasy") return base;
  if (base === ".codegen.json" || base === "kiota-lock.json") return base;
  return undefined;
}

/** The line a JSON key is written on: the first `"key":` in the text. */
function jsonKeyLine(text: string, key: string): number | undefined {
  const at = text.indexOf(`"${key}"`);
  return at === -1 ? undefined : lineAt(text, at);
}

function readSpeakeasyGenLock(text: string, manifest: Manifest): void {
  const keys = yamlKeyLines(text);
  const set = (field: "specHash" | "specVersion" | "generatorVersion", key: string): void => {
    const hit = keys.get(key);
    if (!hit) return;
    manifest[field] = hit.value;
    manifest.at[field] = hit.line;
  };
  set("specHash", "docChecksum");
  set("specVersion", "docVersion");
  set("generatorVersion", "speakeasyVersion");
}

/** workflow.lock: the source digest of the one target. With several targets (an Azure and a GCP build of one SDK), none is chosen. */
function readSpeakeasyWorkflowLock(text: string, manifest: Manifest): void {
  const lines = text.split(/\r?\n/);
  const targetsAt = lines.findIndex((line) => /^targets:\s*$/.test(line));
  const version = /^speakeasyVersion:\s*(\S+)/m.exec(text);
  if (version) {
    manifest.generatorVersion = version[1]!.replace(/^["']|["']$/g, "");
    manifest.at.generatorVersion = lineAt(text, version.index);
  }
  if (targetsAt < 0) return;
  const digests: Array<{ value: string; line: number }> = [];
  let targets = 0;
  for (let i = targetsAt + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\S/.test(line)) break;
    if (/^\s{2,4}[A-Za-z0-9_.-]+:\s*$/.test(line) && !/^\s{5,}/.test(line)) targets += 1;
    const digest = /^\s+sourceRevisionDigest:\s*(\S+)/.exec(line);
    if (digest) digests.push({ value: digest[1]!, line: i + 1 });
  }
  if (targets === 1 && digests.length === 1) {
    manifest.specHash = digests[0]!.value;
    manifest.at.specHash = digests[0]!.line;
  }
}

function readJsonLock(text: string, manifest: Manifest, fields: Array<[keyof Manifest & ("specHash" | "specUrl" | "generatorVersion"), string]>): boolean {
  let body: Record<string, unknown>;
  try {
    body = recordOf(JSON.parse(text));
  } catch {
    return false;
  }
  for (const [field, key] of fields) {
    const value = stringOf(body[key]);
    if (!value) continue;
    manifest[field] = value;
    const line = jsonKeyLine(text, key);
    if (line !== undefined) manifest.at[field] = line;
  }
  return true;
}

export const genLockReader: ManifestReader = {
  kind: "gen-lock",
  applies(_generator, entries) {
    return entries.filter((entry) => entry.type === "blob" && lockKind(entry.path) !== undefined && !inForeignDir(entry.path)).map((entry) => entry.path);
  },
  async read(view: RepoView, path: string): Promise<Manifest | undefined> {
    const kind = lockKind(path);
    if (!kind) return undefined;
    const text = await readCapped(view, path, MAX_BYTES);
    if (text === undefined) return undefined;
    const manifest: Manifest = { kind: "gen-lock", file: path, link: view.link(path), at: {} };
    switch (kind) {
      case "gen.lock":
        readSpeakeasyGenLock(text, manifest);
        break;
      case "workflow.lock":
        readSpeakeasyWorkflowLock(text, manifest);
        break;
      case ".codegen.json":
        if (!readJsonLock(text, manifest, [["specHash", "specHash"], ["generatorVersion", "engineHash"]])) throw new Error(`${path} is not valid JSON`);
        break;
      case "kiota-lock.json":
        if (!readJsonLock(text, manifest, [["specHash", "descriptionHash"], ["specUrl", "descriptionLocation"], ["generatorVersion", "kiotaVersion"]])) throw new Error(`${path} is not valid JSON`);
        break;
    }
    return manifest.specHash || manifest.specVersion || manifest.specUrl || manifest.generatorVersion ? manifest : undefined;
  },
};
