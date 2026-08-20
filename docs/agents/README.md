# Agent usage

Read `AGENTS.md` at the repo root first.

Useful commands:

```bash
pnpm test
pnpm build
pnpm lockstep help
pnpm lockstep inspect
pnpm lockstep generate
pnpm lockstep check
pnpm demo:lies
```

CLI for generated products should expose `--json` and `--jsonl`. Prefer those over human tables.

Do not invent OpenAPI fields. If a required path parameter is missing, stop.
