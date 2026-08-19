# Agent usage

Read `AGENTS.md` at the repo root first.

Useful commands:

```bash
pnpm test
pnpm build
node dist/src/cli.js stats examples/widget/openapi.yaml
node dist/src/cli.js generate examples/widget/openapi.yaml --out generated/widget
pnpm demo:lies
```

CLI for generated products should expose `--json` and `--jsonl`. Prefer those over human tables.

Do not invent OpenAPI fields. If a required path parameter is missing, stop.
