// Every DeclRule, MCP first. decl/match.ts applies them to PR 4 ProgramFacts.
import { CLI_RULES } from "./cli.js";
import { MCP_RULES } from "./mcp.js";
import type { DeclRule } from "./types.js";

export type { DeclPart, DeclRule } from "./types.js";
export { CLI_RULES } from "./cli.js";
export { MCP_RULES } from "./mcp.js";

export const DECL_RULES: readonly DeclRule[] = [...MCP_RULES, ...CLI_RULES];
