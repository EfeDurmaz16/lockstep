# Agent notes

Lockstep is a compiler plus a conformance harness.

- OpenAPI is input. `src/ir.ts` is the source of truth.
- Do not add a language because it looks good on a landing page. Languages are frozen until a real customer requires one.
- MCP tools stay under 15. Group by job. Do not add MCP features unless a customer asks.
- Harbor is a reference environment, not a customer.
- Never write tokens into reports, traces, logs, or screenshots. Use `LOCKSTEP_TOKEN`.
- Customer audits compare published clients to HTTP. Do not default-compare generated replacements.
- No em dashes in product copy.
- No Cursor co-author trailers.
- Tests must call a real HTTP server for conformance. Do not mock the oracle.
- Local loop: `inspect`, `generate`, `check`, `propose`, `serve`, `diff --observe`, `regenerate`. `diff` is predicted. `diff --observe` is executed.
