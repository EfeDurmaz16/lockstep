#!/usr/bin/env node
import { PokeAPIClient } from "./sdk.js";

function print(value: unknown, jsonl: boolean, compact: boolean) {
  if (jsonl) {
    const rows = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { data?: unknown[]; items?: unknown[] }).data ?? (value as { items?: unknown[] }).items : undefined;
    if (Array.isArray(rows)) {
      for (const item of rows) process.stdout.write(JSON.stringify(item) + "\n");
      return;
    }
  }
  process.stdout.write(JSON.stringify(value, null, compact ? undefined : 2) + "\n");
}

function parseArgs(argv: string[]) {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json" || arg === "--jsonl" || arg === "--help" || arg === "-h") continue;
    if (arg?.startsWith("--")) {
      flags[arg.slice(2)] = argv[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (arg) rest.push(arg);
  }
  return { flags, rest, json: argv.includes("--json"), jsonl: argv.includes("--jsonl"), help: argv.includes("--help") || argv.includes("-h") };
}

const RESOURCE_HELP: Record<string, string> = {
  "pokemon": "pokemon\n\n  list --limit <limit> --offset <offset>\n  get --id <id>\n\nExamples\n  pokemon list --json\n  pokemon get --id ID --json"
};
const ROOT_HELP = "PokeAPI CLI\n\nUsage\n  <resource> <command> [flags] [--json|--jsonl]\n  <resource> --help\n  completion <bash|zsh|fish|powershell>\n\nEnv\n  LOCKSTEP_BASE_URL  LOCKSTEP_TOKEN\n\nExit\n  0 ok\n  1 API error\n  2 usage\n\nResources\n  pokemon          list, get";
const COMPLETION: Record<string, string[]> = {"pokemon":["list","get"]};
const BIN = "pokeapi";

function writeCompletion(shell: string) {
  const resources = Object.keys(COMPLETION);
  const resourceWords = resources.join(" ");
  if (shell === "bash") {
    const cases = resources.map((name) => `      ${name}) COMPREPLY=($(compgen -W "${(COMPLETION[name] ?? []).join(" ")}" -- "$cur"));;`).join("\n");
    process.stdout.write(`_${BIN}() {
  local cur prev
  cur=\${COMP_WORDS[COMP_CWORD]}
  prev=\${COMP_WORDS[COMP_CWORD-1]}
  if [ \$COMP_CWORD -eq 1 ]; then
    COMPREPLY=($(compgen -W "${resourceWords} completion" -- "$cur"))
  elif [ \$COMP_CWORD -eq 2 ]; then
    case "$prev" in
${cases}
    esac
  fi
}
complete -F _${BIN} ${BIN}
`);
    return;
  }
  if (shell === "zsh") {
    const cases = resources.map((name) => `        ${name}) _values verb ${(COMPLETION[name] ?? []).join(" ")} ;;`).join("\n");
    process.stdout.write(`#compdef ${BIN}
_${BIN}() {
  _arguments '1:resource:(${resourceWords})' '2:verb:->verbs'
  case $state in
    verbs)
      case $words[2] in
${cases}
      esac
      ;;
  esac
}
`);
    return;
  }
  if (shell === "fish") {
    const lines = [`complete -c ${BIN} -n "__fish_use_subcommand" -a "${resourceWords}"`];
    for (const name of resources) {
      lines.push(`complete -c ${BIN} -n "__fish_seen_subcommand_from ${name}" -a "${(COMPLETION[name] ?? []).join(" ")}"`);
    }
    process.stdout.write(lines.join("\n") + "\n");
    return;
  }
  if (shell === "powershell") {
    process.stdout.write(`Register-ArgumentCompleter -Native -CommandName ${BIN} -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  @('${resources.join("', '")}') | Where-Object { $_ -like "$wordToComplete*" }
}
`);
    return;
  }
  process.stderr.write("usage: completion <bash|zsh|fish|powershell>\n");
  process.exit(2);
}

async function main() {
  const { flags, rest, json, jsonl, help } = parseArgs(process.argv.slice(2));
  const [resource, verb] = rest;
  if (resource === "completion") {
    writeCompletion(verb ?? "");
    return;
  }
  if (help && resource && RESOURCE_HELP[resource]) {
    process.stdout.write(RESOURCE_HELP[resource] + "\n");
    process.exit(0);
  }
  if (help || !resource) {
    process.stdout.write(ROOT_HELP + "\n");
    process.exit(help ? 0 : 2);
  }
  if (!verb) {
    process.stdout.write((RESOURCE_HELP[resource] ?? ROOT_HELP) + "\n");
    process.exit(2);
  }
  const client = new PokeAPIClient({
    baseUrl: process.env.LOCKSTEP_BASE_URL ?? "https://pokeapi.co/api/v2",
    token: flags.token || process.env.LOCKSTEP_TOKEN,
  });
    if (resource === "pokemon" && verb === "list") {
      const result = await client.listPokemon(Object.fromEntries(["limit","offset"].map((name) => [name, flags[name]]).filter(([, value]) => value !== undefined && value !== "")));
      print(result, jsonl, json);
      return;
    }
    if (resource === "pokemon" && verb === "get") {
      const result = await client.getPokemon(flags["id"]);
      print(result, jsonl, json);
      return;
    }
  process.stderr.write(`unknown command: ${resource} ${verb}\n`);
  process.exit(2);
}

main().catch((error) => {
  const err = error as { status?: number; message?: string };
  process.stderr.write(JSON.stringify({ error: err.message ?? String(error), status: err.status }) + "\n");
  process.exit(1);
});
