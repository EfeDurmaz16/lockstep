/**
 * The mcp column: the example's printed tool call (examples/mcp/<page>.json, `{ id: { tool, arguments } }`) sent
 * as written to the kit's MCP server in tools mode. The wirekit MCP host makes the call: it starts the server with
 * the host's small environment plus the kit's own names, where connectStdio alone would hand the server the
 * whole environment of this process. Arguments other than `body` travel as path values, which the host sends as
 * top-level arguments by name; `body` is the body.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MCP_RESULT_TOKENS_UNDER_TEST } from "../../subjects/kit.js";
import { loadSpecFor } from "../../surface/manifest.js";
import type { ParityKit } from "../kit.js";
import { message } from "./driver.js";
import { credentialOf, type HostPlan } from "./language.js";

type McpCall = { tool: string; arguments: Record<string, unknown> };

export function mcpPlan(kit: ParityKit, credential: string): HostPlan {
  const base = loadSpecFor(kit.manifest, "mcp", kit.kitDir);
  const options = base.client?.options ?? {};
  const files = new Map<string, Record<string, McpCall> | string>();
  const callsIn = (path: string): Record<string, McpCall> | string => {
    let found = files.get(path);
    if (found === undefined) {
      const full = join(kit.kitDir, path);
      try {
        found = existsSync(full) ? (JSON.parse(readFileSync(full, "utf8")) as Record<string, McpCall>) : `${path} does not exist`;
      } catch (error) {
        found = `${path} is not JSON: ${message(error)}`;
      }
      files.set(path, found);
    }
    return found;
  };
  return {
    surface: "mcp",
    spec: {
      ...base,
      // Tools mode, since an example is one tool call; every destructive tool enabled (the server is a stand-in);
      // a result budget no answer reaches, so nothing is cut.
      client: { ...base.client, options: { ...options, args: ["--mode", "tools", "--allow-destructive", "*", "--max-result-tokens", String(MCP_RESULT_TOKENS_UNDER_TEST)] } },
      ...credentialOf(kit, "mcp", credential),
    },
    bind(example) {
      const file = example.entry.files.mcp!;
      const calls = callsIn(file.path);
      if (typeof calls === "string") return { refused: calls };
      const call = calls[file.tag];
      if (!call || typeof call.tool !== "string" || typeof call.arguments !== "object" || call.arguments === null) return { refused: `${file.path} has no call ${file.tag}` };
      const { body, ...rest } = call.arguments;
      return { binding: { kind: "mcp", mode: "tool", tool: call.tool }, args: { path: rest, query: {}, headers: {}, cookies: {}, ...(body !== undefined ? { body } : {}) } };
    },
  };
}
