# Polar official adapter

Official Polar clients are not `client.run(operation)`.

Inspected from `@polar-sh/sdk@next` 1.0.0-alpha.17, `createPolar` in `@polar-sh/sdk/2026-04`.

| Lockstep operation | Official call | Style |
| --- | --- | --- |
| `organizations:list` | `polar.organizations.list({ limit, page, slug })` | query object |
| `organizations:get` | `polar.organizations.get(id)` | positional id |
| `webhooks:list_webhook_endpoints` | `polar.webhooks.listWebhookEndpoints({ limit, page })` | query object |
| `webhooks:get_webhook_endpoint` | `polar.webhooks.getWebhookEndpoint(id)` | positional id |
| `checkout-links:list` | `polar.checkoutLinks.list(...)` | camelCase resource |
| `license_keys:list` | `polar.licenseKeys.list(...)` | camelCase resource |
| `custom-fields:list` | `polar.customFields.list(...)` | camelCase resource |
| `event-types:list` | `polar.eventTypes.list(...)` | camelCase resource |

Rule used for the table:

1. `operationId` `resource:tail` → `polar[camel(resource)][camel(tail)]` except `list`/`get` keep those names.
2. Lists take the query object.
3. Gets take the path id as the first argument.

That is deterministic from the installed TypeScript types. It is not an LLM guess.

Python `polar-sdk==1.0.0a17` uses the same resources with snake_case (`checkout_links`, `list_webhook_endpoints`). `src/polar-python.ts` is that map. `refunds.get` does not exist on the Python client.

`src/polar-official.ts` is the versioned TypeScript map. `experiments/polar/clients/official-ts/sdk.ts` is the harness-shaped wrapper. Environment is always sandbox. Production is refused.
