/**
 * The contract CLI's command table as the kit ships it (cli-surface.json), for tests that check what the CLI offers.
 * It replaced reading the SPEC literal out of the legacy cli.ts (readCliSpec) at stage x1-switch-cut.
 */
export interface SurfaceFlag {
  /** "<in>:<wire>", as the kit table names the input. */
  field: string;
  flag: string;
  type: string;
  required: boolean;
  repeat: boolean;
  enum?: string[];
}

export interface SurfaceCommand {
  /** The OperationKey: "GET /v1/orders". */
  key: string;
  path: string[];
  aliases: string[][];
  positionals: Array<{ field: string; name: string }>;
  flags: SurfaceFlag[];
  output: string;
  safety: string;
  paged: boolean;
  deprecated: boolean;
  examples?: string[];
}

export interface CliSurface {
  bin: string;
  commands: SurfaceCommand[];
  env: Array<{ name: string; purpose: string }>;
}

export function cliSurface(files: Readonly<Record<string, string>>): CliSurface {
  const text = files["cli-surface.json"];
  if (text === undefined) throw new Error("the kit has no cli-surface.json");
  return JSON.parse(text) as CliSurface;
}

/** The command at a space-separated path ("orders list"), or undefined. */
export function commandAt(surface: CliSurface, path: string): SurfaceCommand | undefined {
  return surface.commands.find((command) => command.path.join(" ") === path);
}

/** One operation of the kit table (agent/table/*.json), the fields the CLI and the MCP server read. */
export interface TableRow {
  key: string;
  operationId?: string;
  cli: { path: string[]; aliases?: string[][] };
  mcp: { tool: string; toolset: string; aliases?: string[] };
  safety: { class: string };
}

/** Every operation of the kit table, in table order. The MCP server lists its tools from these rows. */
export function tableRows(files: Readonly<Record<string, string>>): TableRow[] {
  return Object.entries(files)
    .filter(([path]) => path.startsWith("agent/table/") && path.endsWith(".json") && path !== "agent/table/index.json")
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, text]) => (JSON.parse(text) as { operations: TableRow[] }).operations);
}
