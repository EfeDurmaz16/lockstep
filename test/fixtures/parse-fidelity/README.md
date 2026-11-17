# Parser fidelity fixtures

Each `<vendor>.json` is a few operations cut from that vendor's public OpenAPI
or Swagger document, as frozen under `experiments/` on 2026-11-17. Request
parameters, `security`, security scheme declarations and request content types
are verbatim, because they are what the tests read. Schemas are cut to one
level and responses are stubbed so the files stay small.

| File | Source | What it pins |
| --- | --- | --- |
| `stripe.json` | Stripe API | every GET declares an empty optional form body |
| `cloudflare.json` | Cloudflare API | operations require schemes the document never declares |
| `square.json` | Square Connect | `oauth2: null` where scopes must be an array |
| `sentry.json` | Sentry API | an `http` scheme named `DSN` no client can send |
| `snyk.json` | Snyk API | `TokenAuth` is required and not declared |
| `openai.json` | OpenAI API | `/responses` and `/responses?beta=true` |
| `anthropic.json` | Anthropic API | `/v1/messages` and `/v1/messages?beta=true` |
| `slack.json` | Slack Web API (Swagger 2) | bodies declared as `in: formData` parameters |

The other files are written by hand, one construct per line of the test that
reads them: `swagger2.yaml`, `oas31.yaml`, `oas32.yaml`, `remote-ref.yaml`,
`unmodeled.yaml`.
