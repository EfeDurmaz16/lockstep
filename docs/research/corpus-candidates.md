# OpenAPI corpus candidates

Fetched and parsed on 2026-08-20. Every URL below returned HTTP 200 and a real OpenAPI or Swagger document. Path and operation counts come from parsing the downloaded file. Operation count is the better "endpoint" number (path × HTTP method).

Dropped after they failed: Groq and Together official OpenAPI URLs (404), WooCommerce Store API openapi.yaml (404), LaunchDarkly `https://app.launchdarkly.com/api/v2/openapi.json` (403), Stripe `.../latest/spec3.json` (404; the live file is `latest/openapi.spec3.json`), old SendGrid `sendgrid/sendgrid-oai` paths (404; the repo moved to `twilio/sendgrid-oai` and is split into many small specs). DigitalOcean's public root YAML downloads but is a `$ref` tree, not a self-contained spec, so it is not listed here.

## Payments

### Stripe API (v1 + v2, GA)

- URL: https://raw.githubusercontent.com/stripe/openapi/master/latest/openapi.spec3.json
- Size: 4.5 MB. OpenAPI 3.0.0.
- Endpoints: 621 operations across 439 paths.
- Auth: HTTP Basic and HTTP Bearer.
- Stress: expandable fields, polymorphic objects, `starting_after` / `ending_before` cursors, v1 and v2 namespaces in one file, form encoding, binary payloads. No top-level `webhooks` object; events live as API resources.

### Plaid

- URL: https://raw.githubusercontent.com/plaid/plaid-openapi/master/2020-09-14.yml
- Size: 3.2 MB. OpenAPI 3.0.0.
- Endpoints: 402 operations across 359 paths.
- Auth: client id + secret in request bodies and headers (not a clean `securitySchemes` block).
- Stress: `oneOf` + `discriminator`, bank-specific variants, webhook payloads via extensions, mixed cursor and offset pagination.

### Square

- URL: https://raw.githubusercontent.com/square/connect-api-specification/master/api.json
- Size: 3.3 MB. OpenAPI 3.0.0.
- Endpoints: 334 operations across 255 paths.
- Auth: OAuth2 plus an `oauth2ClientSecret` API key.
- Stress: versioned Square-Version header, catalog and payments in one spec, webhook-shaped callbacks, some external `$ref`s.

### Adyen Checkout

- URL: https://raw.githubusercontent.com/Adyen/adyen-openapi/main/json/CheckoutService-v71.json
- Size: 936 KB. OpenAPI 3.1.0.
- Endpoints: 28 operations across 26 paths.
- Auth: API key or HTTP Basic.
- Stress: payment-method `oneOf` / `discriminator`, 3-D Secure flows, OpenAPI 3.1 extras. Small surface, dense schemas.

### PayPal Orders

- URL: https://raw.githubusercontent.com/paypal/paypal-rest-api-specifications/main/openapi/checkout_orders_v2.json
- Size: 971 KB. OpenAPI 3.0.4.
- Endpoints: 9 operations across 8 paths.
- Auth: OAuth2 client credentials.
- Stress: HATEOAS `_links`, heavy `oneOf` / `allOf`, callbacks. Good small fixture next to Stripe.

## Infra

### GitHub REST API

- URL: https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json
- Size: 12.9 MB. OpenAPI 3.0.3.
- Endpoints: 1,220 operations across 808 paths.
- Auth: none declared. The document has no `securitySchemes`. Callers send a token in `Authorization` plus `X-GitHub-Api-Version`.
- Stress: preview headers, Link-header pagination, webhook event schemas, `oneOf` / `anyOf`, form and binary uploads, missing formal auth (easy to generate a client that cannot log in).

### Cloudflare API

- URL: https://raw.githubusercontent.com/cloudflare/api-schemas/main/openapi.yaml
- Size: 17.6 MB. OpenAPI 3.0.3.
- Endpoints: about 3,338 operations across 2,076 paths.
- Auth: HTTP Bearer and API key.
- Stress: huge file, mixed cursor and page pagination, `oneOf` / `allOf` / `discriminator`, account vs zone scoping.

### Kubernetes API

- URL: https://raw.githubusercontent.com/kubernetes/kubernetes/master/api/openapi-spec/swagger.json
- Size: 4.5 MB. Swagger 2.0.
- Endpoints: 1,202 operations across 602 paths.
- Auth: bearer token modeled as `apiKey` (`BearerToken`).
- Stress: Swagger 2.0, watch/list verbs, CRD-shaped schemas, `int-or-string`, strategic-merge patches. Forces a 2.0 path in the generator.

### Vercel API

- URL: https://openapi.vercel.sh/
- Size: 10.4 MB. OpenAPI 3.0.3.
- Endpoints: 400 operations across 288 paths.
- Auth: HTTP Bearer and OAuth2.
- Stress: team/project scoping, webhook objects, streaming and binary, large generated-looking schemas.

### Docker Engine API

- URL: https://raw.githubusercontent.com/moby/moby/master/api/swagger.yaml
- Size: 472 KB. Swagger 2.0.
- Endpoints: 114 operations across 98 paths.
- Auth: none in the spec (unix socket or TLS in real use).
- Stress: hijacked streams, attach/exec, binary logs. Another 2.0 + streaming case, smaller than Kubernetes.

## Comms

### Twilio Programmable API (v2010)

- URL: https://raw.githubusercontent.com/twilio/twilio-oai/main/spec/json/twilio_api_v2010.json
- Size: 1.9 MB. OpenAPI 3.0.1.
- Endpoints: 197 operations across 121 paths.
- Auth: HTTP Basic (`accountSid:authToken`).
- Stress: `application/x-www-form-urlencoded` bodies, nested subresources, page tokens. Twilio's other products are separate specs.

### Slack Web API

- URL: https://raw.githubusercontent.com/slackapi/slack-api-specs/master/web-api/slack_web_openapi_v2.json
- Size: 1.2 MB. Swagger 2.0.
- Endpoints: 174 operations across 174 paths.
- Auth: OAuth2 (`slackAuth`).
- Stress: method-as-path (`/chat.postMessage`), form posts, scope lists, Swagger 2.0. Older than Slack's current docs but it still downloads.

### Discord HTTP API

- URL: https://raw.githubusercontent.com/discord/discord-api-spec/main/specs/openapi.json
- Size: 1.2 MB. OpenAPI 3.1.0.
- Endpoints: 242 operations across 150 paths.
- Auth: bot token API key and OAuth2.
- Stress: snowflake IDs, `oneOf` message components, bot vs bearer, OpenAPI 3.1, webhook routes.

### Zendesk Support

- URL: https://developer.zendesk.com/zendesk/oas.yaml
- Size: 1.7 MB. OpenAPI 3.0.3.
- Endpoints: 629 operations across 436 paths.
- Auth: HTTP Basic.
- Stress: incremental export cursors plus classic offset pages, ticket custom fields, attachments.

## Ecommerce

### Etsy Open API v3

- URL: https://www.etsy.com/openapi/generated/oas/3.0.0.json
- Size: 900 KB. OpenAPI 3.0.2.
- Endpoints: 105 operations across 76 paths.
- Auth: API key and OAuth2.
- Stress: shop-scoped paths, listing images (multipart), offset pagination. Official live URL, not a scrape.

Square (above) also covers catalog, orders, and inventory if you want a larger commerce surface.

## AI

### OpenAI API

- URL: https://raw.githubusercontent.com/openai/openai-openapi/master/openapi.yaml
- Size: 3.0 MB. OpenAPI 3.1.0. (`main` serves the same file.)
- Endpoints: 304 operations across 182 paths.
- Auth: HTTP Bearer (`ApiKeyAuth`, plus `AdminApiKeyAuth`).
- Stress: SSE (`text/event-stream`), multipart file uploads, `oneOf` content parts, structured outputs, webhooks, Assistants-style nested resources.

### Deepgram REST API

- URL: https://raw.githubusercontent.com/deepgram/deepgram-api-specs/main/openapi.yml
- Size: 198 KB. OpenAPI 3.1.0.
- Endpoints: about 36 path items (regex count on the YAML).
- Auth: API key (declared in the spec).
- Stress: audio as binary, agent vs listen vs manage tags, OpenAPI 3.1, smaller than OpenAI so useful as a second AI fixture.

## Messy enterprise

### Jira Cloud platform

- URL: https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json
- Size: 2.5 MB. OpenAPI 3.0.1. Mirror: https://dac-static.atlassian.com/cloud/jira/platform/swagger-v3.v3.json
- Endpoints: 617 operations across 421 paths.
- Auth: OAuth2 and HTTP Basic.
- Stress: JQL, experimental operations, issue field bags, webhook-shaped callbacks, `discriminator`.

### Microsoft Graph v1.0

- URL: https://raw.githubusercontent.com/microsoftgraph/msgraph-metadata/master/openapi/v1.0/openapi.yaml
- Size: 43 MB. OpenAPI 3.0.4.
- Endpoints: about 1,387 path items. Operation counts from regex are inflated; treat this as "thousands of OData operations."
- Auth: not a simple scheme list in the YAML header. Real calls use Azure AD OAuth2.
- Stress: size, OData `$select` / `$expand` / `$filter`, deep inheritance, `oneOf`. This is the "will the generator fall over" spec.

### Okta Management (current, minimal)

- URL: https://raw.githubusercontent.com/okta/okta-management-openapi-spec/master/dist/current/management-minimal.yaml
- Size: 3.5 MB. OpenAPI 3.0.3.
- Endpoints: 746 operations across 485 paths.
- Auth: OAuth2 and API key.
- Stress: the same repo ships `oneOfInheritance` variants. Use this file first, then swap in a oneOf variant to see inheritance explode.

### Box Platform

- URL: https://raw.githubusercontent.com/box/box-openapi/main/openapi.json
- Size: 1.8 MB. OpenAPI 3.0.2.
- Endpoints: 296 operations across 186 paths.
- Auth: OAuth2.
- Stress: multipart uploads, collaborations, webhook CRUD, shared-link auth side channels.

### Asana

- URL: https://raw.githubusercontent.com/Asana/openapi/master/defs/asana_oas.yaml
- Size: 3.1 MB. OpenAPI 3.0.0.
- Endpoints: 250 operations across 175 paths.
- Auth: OAuth2 and HTTP Bearer.
- Stress: `opt_fields` sparse fieldsets, cursor pagination, large resource embeddings.

### Confluence Cloud

- URL: https://developer.atlassian.com/cloud/confluence/swagger.v3.json
- Size: 414 KB. OpenAPI 3.0.1.
- Endpoints: 130 operations across 89 paths.
- Auth: HTTP Basic (`basicAuth`) and OAuth (`oAuthDefinitions`).
- Stress: content-body representations, CQL, smaller sibling to Jira for the same auth and Atlassian style.

## Suggested first cut

Run these five first. They cover 2.0 vs 3.1, size, auth gaps, and streaming:

| Spec | Why first |
| --- | --- |
| PayPal Orders | Small, OAuth, `oneOf` |
| Deepgram | Small AI, binary, 3.1 |
| Slack Web API | Swagger 2.0, form + OAuth |
| Stripe latest | Payments, cursors, v1+v2 |
| GitHub REST | Huge, missing `securitySchemes` |

Then add Cloudflare or Graph when you want a timeout and memory test.
