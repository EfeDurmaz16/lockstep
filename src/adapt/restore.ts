// `lockstep adapt --restore`: reinstall the SDK versions lockstep.yaml records into the
// git-ignored .lockstep/sdks folders, without reading or remapping anything.
//
// The adapters and the registry are committed; the installs are not. On a fresh checkout (CI) the
// adapter's import would fail, and re-running `lockstep adapt` would install whatever is latest,
// not the version that was reviewed. --restore installs exactly the recorded version and fails
// when the registry hands back another one.
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { installedPackageVersion, installPublished } from "../adapt.js";
import { installSpec, type Installer } from "./command.js";
import { prepareSandbox, sealSandbox } from "./sandbox.js";
import type { AdaptLanguage } from "./types.js";

export interface RestoreRow {
  id: string;
  package: string;
  version: string;
  language: AdaptLanguage;
  dir: string;
}

export interface RestoreResult {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
  restored: RestoreRow[];
}

interface ConfigClient {
  id?: string;
  language?: string;
  package?: string;
  version?: string;
  source?: { ecosystem?: string; install?: string };
}

function inside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

export function runRestore(args: { configPath: string; install?: Installer }): RestoreResult {
  if (!existsSync(args.configPath)) {
    return { exitCode: 2, stdout: "", stderr: `adapt --restore: ${args.configPath} not found. Run it where lockstep.yaml is, or pass --config.\n`, restored: [] };
  }
  const configDir = dirname(resolve(args.configPath));
  const clients = ((parseYaml(readFileSync(args.configPath, "utf8")) as { clients?: ConfigClient[] } | null)?.clients ?? []).filter((client) => client.source?.install);
  if (!clients.length) {
    return { exitCode: 2, stdout: "", stderr: "adapt --restore: no client in lockstep.yaml was installed by lockstep adapt from npm or PyPI, so there is nothing to restore.\n", restored: [] };
  }
  const install = args.install ?? installPublished;
  const owned = join(configDir, ".lockstep", "sdks");
  const out: string[] = [];
  const errors: string[] = [];
  const restored: RestoreRow[] = [];
  for (const client of clients) {
    const id = client.id ?? client.package ?? "client";
    const language: AdaptLanguage | undefined = client.language === "ts" || client.language === "py" ? client.language : undefined;
    const ecosystem = client.source?.ecosystem;
    if (!client.package || !client.version || !language || (ecosystem !== "npm" && ecosystem !== "pypi")) {
      errors.push(`${id}: needs package, an exact version, language ts or py, and source.ecosystem npm or pypi to restore`);
      continue;
    }
    const dir = resolve(configDir, client.source!.install!);
    try {
      // lockstep's own folder is cleared; any other folder (an earlier --sandbox) only by its marker.
      const ours = inside(owned, dir);
      prepareSandbox(dir, ours);
      try {
        install(installSpec(client.package, language, client.version), language, dir);
      } finally {
        if (!ours) sealSandbox(dir);
      }
      const got = installedPackageVersion(dir, client.package, language);
      if (got !== client.version) throw new Error(`the registry installed ${got ?? "an unreadable version"}, lockstep.yaml records ${client.version}`);
      restored.push({ id, package: client.package, version: client.version, language, dir });
      out.push(`restored ${client.package} ${client.version} (${ecosystem}) into ${relative(configDir, dir) || "."}`);
    } catch (error) {
      errors.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    exitCode: errors.length ? (restored.length ? 1 : 2) : 0,
    stdout: out.length ? `${out.join("\n")}\n` : "",
    stderr: errors.length ? `${errors.map((line) => `adapt --restore: ${line}`).join("\n")}\n` : "",
    restored,
  };
}
