// How one framework declares a tool or a command (design PR 9 section 3.3). Data in .ts modules, like
// PR 4's packs, matched on PR 4 ProgramFacts. The rule rows live in decl/mcp.ts and decl/cli.ts and the
// list DECL_RULES in decl/index.ts, all written by stage A1; this file holds the type only, so the rule
// modules import it without a cycle.
import type { LanguageId } from "../../lang.js";

export interface DeclRule {
  /** "mcp-ts-sdk-tool", "fastmcp-decorator", "cobra-command" */
  id: string;
  kind: "tool" | "command";
  languages: LanguageId[];
  /** A call whose callee's last name matches (server.tool, registerTool, NewTool, command). RegExp source. */
  call?: string;
  /** A decorator or attribute on a function (@mcp.tool, @click.command). RegExp source. */
  annotation?: string;
  /** A struct or object literal of this type or with these keys (cobra.Command{Use:...}; Stainless tool file export). */
  literal?: { type?: string; requireKeys: string[] };
  /** Where each part is: an argument index, a key of an object argument, or the decorated function's own name. */
  name: { arg?: number; key?: string; fn?: true };
  description?: { arg?: number; key?: string };
  hints?: { arg?: number; key?: string };
  handler?: { arg?: number; key?: string; fn?: true };
  inputs?: { arg?: number; key?: string };
  /** cobra: parent.AddCommand(child); commander: .command() chains. How the command path is built. */
  parent?: "add-command" | "chain" | "decorator-group" | "class-file-path";
}
