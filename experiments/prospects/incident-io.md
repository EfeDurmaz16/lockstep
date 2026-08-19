# incident.io

Checked: 2026-08-20 via HTTP. Extra check, not in the core 10.

## Docs URL

- https://docs.incident.io (200)
- API intro: https://docs.incident.io/api-reference/introduction (200)
- OpenAPI endpoint docs: https://docs.incident.io/api-reference/utilities-v1/show-openapi-v3-spec (200)

## OpenAPI URL

- https://api.incident.io/v1/openapiV3.json (200)
- Parsed full file: `openapi` 3.0.3, `info.title` incident.io, `info.version` 1.0.0, 124 paths, 4.0 MB
- Docs: "Download the full OpenAPI 3.0 spec to generate clients or feed to your tools."

## Official SDKs / CLI / MCP

- REST SDK: none found on official docs. Intro points at the OpenAPI download and the CLI.
- CLI: yes. `inc`. https://docs.incident.io/integrations/cli (200). Source: https://github.com/incident-io/inc (200).
- MCP: yes. https://docs.incident.io/ai/remote-mcp (200). Hosted URL: `https://mcp.incident.io/mcp`.

## Inconsistency

none verified.

Docs say OpenAPI 3.0. Downloaded file is 3.0.3.

## Lockstep parse → generate today

Yes. Official OpenAPI 3.0.3 JSON returned 200. Lockstep ingest is OpenAPI 3. Spec is 4.0 MB. Not executed in this pass.
