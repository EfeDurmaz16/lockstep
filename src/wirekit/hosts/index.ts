/**
 * Which host program to spawn for a target. TypeScript, CLI and MCP hosts are compiled
 * Node entries in dist; Python is a source string run through uv; Go is a program built
 * once per kit module. `spec.hostCommand` overrides all of them (an exemplar's own host).
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WirekitError } from "../protocol.js";
import type { LoadSpec, WorkerTarget } from "../worker.js";
import { goHost } from "./go.js";
import { pythonHost } from "./python.js";

export interface HostProgram {
  command: string;
  args: string[];
  cwd?: string;
  /** The start environment this host wants when the caller gives none (Python: isolatedPythonEnv). */
  env?: NodeJS.ProcessEnv;
  prepare?: () => Promise<void>;
  dispose?: () => Promise<void>;
}

export interface HostOptions {
  /** Where a built Go host is kept and reused by content hash. */
  cacheDir?: string;
}

/**
 * The directory of the compiled Node host entries. From dist that is this directory; from
 * source (vitest runs the .ts files) it is the same path under dist, which `pnpm build` writes.
 */
export function compiledHostsDir(): string {
  const file = fileURLToPath(import.meta.url);
  const here = dirname(file);
  return file.endsWith(".js") ? here : resolve(here, "../../../dist/src/wirekit/hosts");
}

function nodeHost(name: "ts" | "cli" | "mcp", scratch: string): HostProgram {
  const entry = resolve(compiledHostsDir(), `${name}.js`);
  if (!existsSync(entry)) {
    throw new WirekitError("start-failed", `wirekit ${name} host is not built at ${entry}; run pnpm build`);
  }
  return { command: process.execPath, args: [entry, "--scratch", scratch], cwd: scratch };
}

export async function hostFor(target: WorkerTarget, spec: LoadSpec, scratch: string, options: HostOptions = {}): Promise<HostProgram> {
  if (spec.hostCommand) return { command: spec.hostCommand.command, args: spec.hostCommand.args, cwd: spec.hostCommand.cwd ?? scratch };
  switch (target) {
    case "ts":
      return nodeHost("ts", scratch);
    case "python":
    case "python-async":
      return pythonHost(spec, scratch);
    case "go":
      return goHost(spec, scratch, options.cacheDir);
    case "cli":
      return nodeHost("cli", scratch);
    case "mcp":
      return nodeHost("mcp", scratch);
    default:
      throw new WirekitError("start-failed", `no wirekit host for target ${String(target)}`);
  }
}
