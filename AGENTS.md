# Agent notes

Lockstep is a compiler plus a conformance harness.

- OpenAPI is input. `src/ir.ts` is the source of truth.
- Do not collapse Lockstep into an SDK generator, an audit consultancy, or a hosted control plane. Understand, generate, verify, and evolve are one loop.
- Do not add a language because it looks good on a landing page. TypeScript and Python execute. Go is generated output only. No new language until a customer requires one.
- MCP tools stay under 15. Group by job. Do not add MCP features unless a customer asks.
- Harbor is a reference environment, not a customer. Polar, Jikan, and Whop are external validation, not customers.
- Never write tokens into reports, traces, logs, or screenshots. Use `LOCKSTEP_TOKEN`.
- Customer audits compare published clients to HTTP. Do not default-compare generated replacements.
- No em dashes in product copy.
- No Cursor co-author trailers.
- Tests must call a real HTTP server for conformance. Do not mock the oracle.
- `lockstep.yaml` is the project file. After `lockstep init`, inspect, generate, check, propose, serve, diff, regenerate, and audit can omit paths that the file already names.
- Product command is `pnpm lockstep` after `pnpm build`. Do not tell a stranger to run `node dist/src/cli.js`. Default `lockstep` and `lockstep help` show the product loop. Lab commands stay behind `help --all`.
- Local loop: `inspect`, `generate`, `check`, `propose`, `serve`, `diff --observe`, `regenerate`. `diff` is predicted and exits 0. `diff --observe` is executed against the after-spec reference server. `diff --observe --base-url` probes live GET field removals and removed GETs (404 vs 200) and exits 1 only when a predicted removal is gone. `--scenarios` fills path params. It does not POST.
