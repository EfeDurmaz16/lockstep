const PRODUCT = `lockstep <command>

Understand an API, generate surfaces, verify clients against HTTP, then name what a spec change breaks.

Loop
  inspect <openapi>                         read the model
  generate <openapi> --out <dir>            SDK, CLI, MCP, docs, skills
  check <openapi>                           generated clients vs local HTTP
  propose <openapi> [--out scenarios.yaml]  high-signal scenarios
  serve <openapi> [--port N]                reference server from the model
  diff <old> <new> [--observe] [--base-url url] [--scenarios file]
  regenerate <old> <new>                    which generated files change
  audit --config lockstep.yaml              published clients vs live HTTP
  run <openapi-or-url>                      generate into lockstep-out

Also
  analyze <openapi> [--out ir.json]
  init [--out lockstep.yaml]
  demo-harbor
  demo-evolve

Help
  lockstep help [command]
  lockstep help --all
`;

const LAB = `
Lab
  ingest <openapi> --out ir.json
  stats <openapi-or-ir>
  campaign [--sanitize] [--limit N]
  drift
  live
  bakeoff
  demo-lies
  corpus-stats <manifest.json>
  polar-read [--matrix] [--limit N] [--json]
  polar-compare [--limit N] [--json] [--python]
`;

const COMMANDS: Record<string, string> = {
  inspect: `lockstep inspect <openapi>

Print resources, operations, and auth from the OpenAPI file.
`,
  generate: `lockstep generate <openapi> --out <dir> [--python-lie] [--no-sanitize]

Write TypeScript, Python, Go, CLI, MCP, docs, and skills.
Sanitize operation ids by default.
`,
  check: `lockstep check <openapi> [--limit N]
lockstep check --ir ir.json --base-url <url> --gen <dir>

First form generates surfaces, starts a reference server, and compares
generated TypeScript and Python to HTTP.

That is not a published-client audit. Use audit for that.
`,
  propose: `lockstep propose <openapi> [--out scenarios.yaml] [--limit N]

Pick scenarios that cover auth, lifecycle, pagination, and schema diversity.
Replace TODO_* values before running them on a shared sandbox.
`,
  serve: `lockstep serve <openapi> [--port N]

Host a reference API from the model. Token is printed as LOCKSTEP_TOKEN.
`,
  diff: `lockstep diff <old-openapi> <new-openapi> [--scenarios file] [--observe] [--base-url url] [--header k:v] [--token] [--json]

Predicted impact by default.
--observe probes the after-spec reference server.
--observe --base-url GETs live hosts. It does not POST.
It does not send LOCKSTEP_TOKEN unless --token is set.
`,
  regenerate: `lockstep regenerate <old-openapi> <new-openapi>

Show which generated files and symbols change.
`,
  audit: `lockstep audit --config <lockstep.yaml|audit.json> [--base-url url] [--out dir]

Compare published clients to live HTTP. Generated replacements stay off
unless includeGenerated is true.
`,
  run: `lockstep run <openapi-or-url>

Fetch or read a spec and write generated surfaces to lockstep-out.
`,
  analyze: `lockstep analyze <openapi> [--out ir.json]

Print operation, resource, schema, and auth counts.
`,
  init: `lockstep init [--out lockstep.yaml]

Write a customer audit config template.
`,
  "demo-harbor": `lockstep demo-harbor

Harbor reference demo. Not a customer.
Published Python 0.1.0 fails. The patched client passes.
`,
  "demo-evolve": `lockstep demo-evolve

Harbor 2026-08 vs 2026-09 predicted and observed impact.
`,
};

export function formatHelp(topic?: string, all = false): string {
  if (topic && topic !== "--all") {
    return COMMANDS[topic] ?? `unknown command ${topic}\n\n${PRODUCT}`;
  }
  return all ? `${PRODUCT}${LAB}` : PRODUCT;
}
