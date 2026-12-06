/**
 * The lines `generate` prints about the kit's agent surfaces that are not one renderer's: which writes run with no
 * consent, and which lockstep.yaml `mcp:` keys no longer change the kit. Both read the client model, never the graph.
 */
import type { ClientModel } from "../client/model.js";
import type { McpServerConfig } from "../mcp-server-config.js";

/** How many operations a notice names before it counts the rest. */
const SHOWN = 15;

/**
 * The writes the CLI and the MCP server send with no consent: their class is `write`, from the words and the spec
 * text, and nothing in lockstep.yaml said otherwise. A priced create or a call that loses data in words the planner
 * does not read is one of them, so the owner is told to class it.
 */
export function ungatedWriteNotice(model: ClientModel): string | undefined {
  const ungated = [...model.operations.values()].filter((op) => op.safety.class === "write" && op.safety.reason !== "config").map((op) => op.key);
  if (!ungated.length) return undefined;
  const shown = ungated.slice(0, SHOWN).join(", ");
  const rest = ungated.length > SHOWN ? `, and ${ungated.length - SHOWN} more (agent/table lists every class)` : "";
  return `safety: ${ungated.length} write${ungated.length === 1 ? " is" : "s are"} sent with no --yes and no approval, because nothing in ${ungated.length === 1 ? "its" : "their"} name or spec text says ${ungated.length === 1 ? "it moves money or destroys" : "they move money or destroy"} something: ${shown}${rest}. Set any that can lose data, money or service under safety: in lockstep.yaml (destructive or money), or list it under mcp.destructive.`;
}

/** lockstep.yaml `mcp:` keys the contract MCP server does not read, each with what replaced it. */
export function retiredMcpKeyNotices(config: McpServerConfig | undefined): string[] {
  const notices: string[] = [];
  if (config?.groups !== undefined) {
    notices.push("mcp.groups is not read: the MCP server lists one tool per operation, or four search tools over a large API, and toolsets follow the resource tree (--toolsets at start). Remove the key.");
  }
  if (config?.searchThreshold !== undefined) {
    notices.push("mcp.searchThreshold is not read: the token budget of tools/list picks tools or search mode. Set mcp.mode to tools or search to choose one, and remove the key.");
  }
  return notices;
}

/** How an operation's class is decided, and what that leaves ungated: the same words on CLI.md and MCP.md. */
export const SAFETY_CLASS_TEXT = "An operation is classed as moving money or deleting from the words of its name and its spec text (a refund, a delete, \"destroying all data\", \"increases the price\"), or because `safety:` or `mcp.destructive` in lockstep.yaml says so. Every other write is sent with no approval, even one that creates something billed: `lockstep generate` lists them, and the owner classes any that can lose data, money or service.";
