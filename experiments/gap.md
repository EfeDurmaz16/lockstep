# Gap analysis (verified 2026-08-20)

Ran `pnpm test`, `pnpm build`, `pnpm demo:lies`. 8 tests pass. Demo still prints the email lie.

## Real

- OpenAPI 3 parse into IR (Widget, PayPal, Adyen).
- Generate TS/Python SDK, CLI source, MCP tool list, docs, one skill per resource.
- Widget HTTP server. Harness compares HTTP, TS, Python.
- One injected Python deserializer lie. Detected. Cause is field-level.
- Website builds. Analyzer calls `parseOpenApi` + `generateSurfaces` in the browser.
- GTM files and a 462-company list exist. Emails were not invented.

## Not real (report is honest here, but easy to over-read)

- Corpus is 3 specs, not 30. Manifest still lists GitHub/Cloudflare as URLs only.
- Generated SDKs are thin `fetch` / `urllib` wrappers. Not Stripe-grade clients.
- CLI and MCP are generated files. No CLI process tests. No MCP protocol session.
- No Go or Rust output.
- No live third-party HTTP. No sandbox credentials.
- No mutation lab beyond one hardcoded `email = None`.
- No agent bakeoff.
- Website is one page. It does not show a real multi-API report.
- Prospects are docs-URL scored, not inspected for OpenAPI or SDK drift.
- $5k / $22k / $42k are analogues, not measured delivery.

## What would change a buyer's mind

A folder of 30 real specs with parse → generate → compile results, plus a drift lab that catches more than one toy lie, plus one public-API HTTP check that is not Widget.
