// How hand-built CLIs declare their commands (design PR 9 section 4.7). Data only; decl/match.ts reads it.
// The commander rows carry the logic of v1 docs-check cli-source.ts (indexCommanderCli) over ProgramFacts instead
// of a TypeScript syntax tree; cli-source.ts is deleted (stage F2).
import type { DeclRule } from "./types.js";

const TS = ["ts", "js"] as const;

export const CLI_RULES: readonly DeclRule[] = [
  // spf13/cobra: &cobra.Command{Use: "create [title]", Short, RunE}, hung under its parent by parent.AddCommand(child);
  // flags by cmd.Flags().String("x", ...), required by cmd.MarkFlagRequired("x").
  {
    id: "cobra-command",
    kind: "command",
    languages: ["go"],
    literal: { type: "^(?:cobra\\.)?Command$", requireKeys: ["Use"] },
    name: { key: "Use" },
    firstWord: true,
    description: { key: "Short" },
    handler: { key: "^(RunE|Run)$" },
    parent: "add-command",
    flags: { call: "^(String|Bool|Int|Int64|Int32|Uint|Float64|Duration|StringSlice|StringArray|IntSlice|StringToString)(Var)?P?$", receiver: "^(Flags|PersistentFlags|LocalFlags)$", required: "^MarkFlagRequired$" },
  },
  // urfave/cli v2 and v3: &cli.Command{Name, Usage, Action, Flags} nested under Subcommands (v2) or Commands (v3) of a
  // cli.App (v2) or a root cli.Command (v3). A list item written as a bare { ... } has no type, so the keys decide.
  {
    id: "urfave-cli-command",
    kind: "command",
    languages: ["go"],
    literal: { type: "^(?:cli\\.)?(Command|App)$", requireKeys: ["Name"], childrenKey: "^(Subcommands|Commands)$", rootType: "^(?:cli\\.)?App$" },
    name: { key: "Name" },
    description: { key: "Usage" },
    handler: { key: "Action" },
    flagList: { key: "Flags", nameKey: "Name", requiredKey: "Required" },
  },
  // tj/commander.js: program.command("create <title>").description(...).option(...).action(handler), new Command("x"),
  // program.addCommand(x). The chain builds the path (cli-source.ts applyChain).
  {
    id: "commander-command",
    kind: "command",
    languages: [...TS],
    call: "^command$",
    name: { arg: 0 },
    firstWord: true,
    parent: "chain",
    chain: {
      ctor: "^Command$",
      command: "^command$",
      description: "^(description|summary)$",
      option: "^(option|requiredOption)$",
      requiredOption: "^requiredOption$",
      // .addOption(new Option("--region <region>", "...").choices([...]).makeOptionMandatory()) (resend-cli)
      addOption: "^addOption$",
      optionCtor: "^Option$",
      mandatory: "^makeOptionMandatory$",
      argument: "^(argument|arguments)$",
      action: "^action$",
      add: "^addCommand$",
      name: "^name$",
    },
  },
  // oclif: `export default class IssueCreate extends Command { static description; static flags; async run() }` in
  // src/commands/issue/create.ts is the command "issue create"; index.ts names its folder.
  {
    id: "oclif-command",
    kind: "command",
    languages: [...TS],
    name: { fn: true },
    parent: "class-file-path",
    classFile: { dir: "commands", base: "Command$", run: "run", descriptionKey: "description", flagKeys: ["flags", "args"] },
  },
  // pallets/click: @click.command(), @click.group(), @group.command("name"), cli.add_command(fn); inputs from
  // @click.option and @click.argument.
  {
    id: "click-command",
    kind: "command",
    languages: ["python"],
    annotation: "^(?:[A-Za-z_]\\w*\\.)*command$",
    name: { arg: 0, key: "name", fn: true },
    dashName: true,
    handler: { fn: true },
    parent: "decorator-group",
    group: { root: "^click$", groupAnnotation: "^group$", add: "^add_command$", inputAnnotation: "^(?:click\\.)?(option|argument)$" },
  },
  // fastapi/typer: app = typer.Typer(); @app.command(), @app.command("name"), app.add_typer(sub, name="x"); inputs are
  // the function's parameters.
  {
    id: "typer-command",
    kind: "command",
    languages: ["python"],
    annotation: "^[A-Za-z_]\\w*\\.command$",
    name: { arg: 0, key: "name", fn: true },
    dashName: true,
    handler: { fn: true },
    inputs: { fn: true },
    parent: "decorator-group",
    group: { ctor: "^Typer$", add: "^add_typer$" },
  },
];
