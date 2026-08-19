# Customer.io

Checked: 2026-08-20 via HTTP.

## Docs URL

- https://docs.customer.io (200)
- APIs: https://docs.customer.io/integrations/api/customerio-apis/ (200)
- AI / specs: https://docs.customer.io/ai/use-docs-with-ai/ (200)

## OpenAPI URL

All 200 `application/json`. Parsed full files. All are `openapi` 3.1.0:

| File | Title | Paths | Bytes |
| --- | --- | --- | --- |
| https://docs.customer.io/files/pipelines.json | Pipelines API | 7 | 1.3 MB |
| https://docs.customer.io/files/journeys-track.json | Customer.io Track API | 17 | 1.9 MB |
| https://docs.customer.io/files/journeys-app.json | Customer.io App API | 122 | 10.5 MB |
| https://docs.customer.io/files/journeys-webhooks.json | Reporting webhooks | 2 | 7.7 MB |

Linked from https://docs.customer.io/ai/use-docs-with-ai/.

## Official SDKs / CLI / MCP

- SDK: yes. Official GitHub org https://github.com/customerio (200). Verified repos: https://github.com/customerio/customerio-node (200), https://github.com/customerio/customerio-python (200). Org also lists Ruby, Go, iOS, Android, Flutter, React Native, CDP JS.
- CLI: yes. https://docs.customer.io/ai/cli/get-started/ (200). Package: `@customerio/cli`. Command: `cio`.
- MCP: yes. https://docs.customer.io/ai/mcp/ (200). US: `https://mcp.customer.io/mcp`. EU: `https://mcp-eu.customer.io/mcp`.

## Inconsistency

Docs vs spec version.

https://docs.customer.io/ai/use-docs-with-ai/ says: "our APIs are documented using the OpenAPI 3.0 standard."

The four downloaded files are `openapi` 3.1.0.

## Lockstep parse → generate today

Yes. Official OpenAPI 3.1 JSON returned 200. Lockstep ingest is OpenAPI 3. App spec is 10.5 MB. Not executed in this pass.
