# Teller

Checked: 2026-08-20 via HTTP.

## Docs URL

- https://teller.io/docs (200)
- API reference: https://teller.io/docs/api (200)
- SDKs: https://teller.io/docs/guides/sdks (200)

## OpenAPI URL

none found.

Probed:

- https://api.teller.io/openapi.json (404 JSON: `The requested resource does not exist`)
- https://teller.io/openapi.json (404)
- https://teller.io/docs/openapi.json (404)

No official spec URL on the API docs page.

## Official SDKs / CLI / MCP

- SDK: yes. https://teller.io/docs/guides/sdks (200) says first-party libraries. GitHub links on that page:
  - https://github.com/tellerhq/teller-php
  - https://github.com/tellerhq/teller-ruby
  - https://github.com/tellerhq/teller-node
  - https://github.com/tellerhq/teller-python
  - https://github.com/tellerhq/teller-go
  - https://github.com/tellerhq/teller-elixir
  - https://github.com/tellerhq/teller-ruby also 200 when fetched directly
- Org: https://github.com/tellerhq (200)
- CLI: none found.
- MCP: none found on official docs.

## Inconsistency

none verified.

REST docs exist. Official OpenAPI was not found.

## Lockstep parse → generate today

No. No official OpenAPI document returned 200.
