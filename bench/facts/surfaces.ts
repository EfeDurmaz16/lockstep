// Cross-surface facts read through the hosts or the emitted constants.
//   base-url.env   one base URL env name on every surface (the constant each emitter wrote, the
//                  mcp module, README and AGENTS.md).
//   user-agent     every surface that sends a User-Agent names the same package version (behavior:
//                  the get or list role through each host, the header read off the wire).
//   operation.set  every surface can call the same number of the API's operations (behavior: each
//                  host loads every binding of the manifest and reports what it cannot find).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { header } from "../../src/wirekit/index.js";
import type { WorkerTarget } from "../../src/wirekit/index.js";
import type { OwnedRunContext } from "../core/context.js";
import type { RunContext } from "../core/criterion.js";
import type { Fact, FactReading, FactSource } from "../core/fact.js";

const SURFACES: Array<{ source: FactSource; target: WorkerTarget; manifest: "ts" | "python" | "go" | "cli" | "mcp" }> = [
  { source: "ts", target: "ts", manifest: "ts" },
  { source: "python", target: "python", manifest: "python" },
  { source: "go", target: "go", manifest: "go" },
  { source: "cli", target: "cli", manifest: "cli" },
  { source: "mcp", target: "mcp", manifest: "mcp" },
];
/** An env-style base URL name; DEFAULT_BASE_URL is a code constant, not an env name. */
const BASE_URL_NAME = /\b(?!DEFAULT_)[A-Z][A-Z0-9_]*_BASE_URL\b/g;

function textOf(root: string, file: string): string | undefined {
  const path = join(root, file);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export const baseUrlEnv: Fact = {
  id: "base-url.env",
  describe: "one base URL env name on every surface: TypeScript, Python, Go, the CLI, the MCP server, the mcp module, README and AGENTS.md",
  async read(ctx) {
    const readings: FactReading[] = [];
    const env = ctx.subject.manifest?.env ?? {};
    for (const { source, manifest } of SURFACES) {
      const name = env[manifest]?.baseUrl;
      readings.push(name ? { source, value: name, how: "file", detail: "the constant the emitter wrote" } : { source, unreadable: ctx.subject.manifest?.packages[manifest] ? "no base URL env constant found" : "the kit has no such surface", how: "file" });
    }
    for (const [source, file] of [["mcp-module", "mcp.ts"], ["readme", "README.md"], ["agents-md", "AGENTS.md"]] as const) {
      const text = textOf(ctx.subject.root, file);
      const name = text?.match(BASE_URL_NAME)?.[0];
      readings.push(text === undefined ? { source, unreadable: `${file} is not in the kit`, how: "file" } : name ? { source, value: name, how: "file" } : { source, unreadable: `${file} names no base URL env`, how: "file" });
    }
    return readings;
  },
};

/** The first x.y.z token of a User-Agent: the package version, before any runtime version. */
export function uaVersion(value: string): string | undefined {
  return /(?:^|[\s/(])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(value)?.[1];
}

async function userAgentOf(ctx: RunContext, target: WorkerTarget, source: FactSource): Promise<FactReading> {
  if (!ctx.has(target)) return { source, unreadable: "the kit has no such surface", how: "behavior" };
  const role = ctx.role("get") ?? ctx.role("list");
  if (!role) return { source, unreadable: "no get or list role to call", how: "behavior" };
  let worker;
  try {
    worker = await ctx.worker(target);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { source, unreadable: /toolchain-missing/.test(message) ? message : `host did not start: ${message.split("\n")[0]}`, how: "behavior" };
  }
  let result;
  try {
    result = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
  } catch (error) {
    // The host refused the call (no binding of this surface resolved for the role's operation).
    return { source, unreadable: `the host could not make the call: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`, how: "behavior" };
  }
  const first = result.wire[0];
  if (!first) return { source, unreadable: `the call sent no request (${result.outcome.kind})`, how: "behavior" };
  const ua = header(first.request, "user-agent");
  if (!ua) return { source, value: "(no user-agent)", how: "behavior" };
  return { source, value: uaVersion(ua) ?? "(no version)", how: "behavior", detail: ua.slice(0, 120) };
}

export const userAgent: Fact = {
  id: "user-agent",
  describe: "every surface sends a User-Agent that names the package version, the same on every surface",
  async read(ctx) {
    const readings: FactReading[] = [];
    for (const { source, target } of SURFACES) readings.push(await userAgentOf(ctx, target, source));
    const pkg = textOf(ctx.subject.root, "package.json");
    const version = pkg ? (JSON.parse(pkg) as { version?: string }).version : undefined;
    readings.push(version ? { source: "package.json", value: version, how: "file" } : { source: "package.json", unreadable: "no package.json version", how: "file" });
    return readings;
  },
};

export const operationSet: Fact = {
  id: "operation.set",
  describe: "every surface can call the same operations: each host loads every binding the manifest lists, and the API's operation count is the bar",
  async read(ctx) {
    const manifest = ctx.subject.manifest;
    if (!manifest) return [{ source: "ts", unreadable: "the kit has no surface manifest", how: "behavior" }];
    const total = manifest.operations.length;
    const owned = ctx as OwnedRunContext;
    const readings: FactReading[] = [];
    for (const { source, target } of SURFACES) {
      if (!ctx.has(target)) {
        readings.push({ source, unreadable: "the kit has no such surface", how: "behavior" });
        continue;
      }
      const spec = owned.loadSpec(target);
      const bound = Object.keys(spec.bindings).length;
      let loaded;
      try {
        const worker = await ctx.worker(target);
        loaded = await worker.load(spec);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        readings.push({ source, unreadable: /toolchain-missing/.test(message) ? message : `host did not load: ${message.split("\n")[0]}`, how: "behavior" });
        continue;
      }
      const callable = bound - loaded.missing.length;
      if (bound > 0 && callable === 0) {
        // Not one binding of this surface resolved: the bindings do not fit this server (an MCP server
        // whose operations sit behind meta tools, for example), which says more about the instrument
        // than about the surface. Not counted as a reading.
        readings.push({ source, unreadable: `none of ${bound} bindings resolved on this host (first missing: ${loaded.missing.slice(0, 2).join(", ")})`, how: "behavior" });
        continue;
      }
      readings.push({ source, value: `${callable} of ${total}`, how: "behavior", detail: loaded.missing.length ? `missing: ${loaded.missing.slice(0, 5).join(", ")}` : `${bound} bindings loaded` });
    }
    return readings;
  },
};
