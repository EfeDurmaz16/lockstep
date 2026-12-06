// How one framework declares a tool or a command (design PR 9 section 3.3). Data in .ts modules, like
// PR 4's packs, matched on PR 4 ProgramFacts by decl/match.ts. The rule rows live in decl/mcp.ts and
// decl/cli.ts and the list DECL_RULES in decl/index.ts; this file holds the types only, so the rule
// modules import them without a cycle.
//
// Fields past the design's own (section 3.3) are optional and marked "added by A1": the design's fields say
// where a part sits in one call, one decorator or one literal; the added ones say how the frameworks that
// spread one declaration over several calls (mcp-go options, commander chains, cobra flags, click groups,
// oclif files) put it back together.
import type { LanguageId } from "../../lang.js";

/**
 * Where one part of a declaration is. `arg` counts from 0; a negative `arg` counts from the end (-1 is the last
 * argument). `key` alone is a key of the first object argument that holds it, or a keyword argument; with `arg`
 * it is a key of that argument. `fn` is the decorated function itself (its name, or the function as handler).
 */
export interface DeclPart {
  arg?: number;
  key?: string;
  fn?: true;
  /** Added by A1. RegExp source for the last name of an option call among the arguments (mcp-go WithDescription("x")); the part is its first argument. */
  option?: string;
}

export interface DeclRule {
  /** "mcp-ts-sdk-tool", "fastmcp-decorator", "cobra-command" */
  id: string;
  kind: "tool" | "command";
  languages: LanguageId[];
  /** A call whose callee's last name matches (server.tool, registerTool, NewTool, command). RegExp source. */
  call?: string;
  /** A decorator or attribute on a function (@mcp.tool, @click.command). RegExp source over the decorator's dotted name. */
  annotation?: string;
  /** A struct or object literal of this type or with these keys (cobra.Command{Use:...}; Stainless tool file export). */
  literal?: {
    type?: string;
    requireKeys: string[];
    /** Added by A1. A key whose list holds the child commands (urfave/cli Subcommands, Commands). */
    childrenKey?: string;
    /** Added by A1. RegExp source over a literal type that only roots a tree and is no entry (urfave/cli v2 cli.App). */
    rootType?: string;
  };
  /** Where each part is: an argument index, a key of an object argument, or the decorated function's own name. */
  name: DeclPart;
  description?: DeclPart;
  hints?: DeclPart;
  /** Added by A1: `export`, a function the declaring file exports under this name (Stainless `export const handler`). */
  handler?: DeclPart & { export?: string };
  inputs?: DeclPart;
  /** cobra: parent.AddCommand(child); commander: .command() chains. How the command path is built. */
  parent?: "add-command" | "chain" | "decorator-group" | "class-file-path";

  /**
   * Added by A1. The MCP TypeScript SDK's server.tool(name, description?, schema?, annotations?, handler): parts are
   * told apart by their value (a string after the name is the description, an object with hint keys the hints,
   * another object the input schema, the last argument the handler) instead of by position.
   */
  overloaded?: true;
  /** Added by A1. A call that binds a declaration made elsewhere to its handler (mcp-go s.AddTool(tool, handler)). */
  register?: { call: string; decl: number; handler: number };
  /** Added by A1. Option calls that declare one input each (mcp-go WithString("id", Required())), and the call that marks one required. */
  inputOptions?: { call: string; required: string };
  /** Added by A1. Option calls that set one hint each: the first capture group names it (WithReadOnlyHintAnnotation(true)). */
  hintOption?: string;
  /** Added by A1. A text the first word is cut from: cobra's Use "create [title]" names the command "create". */
  firstWord?: true;
  /** Added by A1. Python names a command after its function with "_" written "-" (click 7, typer). */
  dashName?: true;
  /** Added by A1. Flags declared by calls on the command (cobra cmd.Flags().String("x"), MarkFlagRequired("x")). */
  flags?: { call: string; receiver: string; required: string };
  /** Added by A1. Inputs as literals in a list under this key (urfave/cli Flags: []cli.Flag{&cli.StringFlag{Name, Required}}). */
  flagList?: { key: string; nameKey: string; requiredKey: string };
  /** Added by A1. parent "chain" (commander): the method names of a chain, RegExp sources. */
  chain?: { ctor: string; command: string; description: string; option: string; requiredOption: string; addOption: string; optionCtor: string; mandatory: string; argument: string; action: string; add: string; name: string };
  /** Added by A1. parent "decorator-group" (click, typer). */
  group?: {
    /** The decorator's receiver for a command with no group (click.command). RegExp source. */
    root?: string;
    /** The last name of the decorator that makes a function a group (click.group). RegExp source. */
    groupAnnotation?: string;
    /** A constructor whose result is a group object (typer.Typer()). RegExp source over the last name. */
    ctor?: string;
    /** A call that hangs a group or a command under another (app.add_typer(sub, name="x"), cli.add_command(fn)). */
    add?: string;
    /** Decorators on the same function that declare inputs (click.option, click.argument); else the function's parameters. */
    inputAnnotation?: string;
  };
  /** Added by A1. parent "class-file-path" (oclif): a class in a commands folder; the path under the folder names it. */
  classFile?: { dir: string; base: string; run: string; descriptionKey: string; flagKeys: string[] };
}
