# kit-mcp-auth fixtures

`server.schema.2025-12-11.json` is the MCP registry's server.json schema, copied byte for byte from
https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json (fetched 2026-12-05,
sha256 3fba09590c99f61735d234822279f4223fab9e300c0a81e81c91ab62a4114de0). `src/surfaces/mcp/install.ts`
writes `$schema` with the same URL, and `test/surfaces-install.test.ts` validates every generated
server.json against this copy and checks its digest, so a schema change is a deliberate edit here.
