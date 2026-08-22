# W1 declaration

Written before any MR or MQ score. Do not add or drop a spec after seeing a number.

## Rule

- Scored corpus: every `id` in `experiments/generation/results.json` (98 APIs, generation-lab 0.6).
- Measure only from a file already on disk. No fetch during this gate.
- Path resolution, in order: `entry.file` from `experiments/generation/corpus/index.json`, then `experiments/corpus/snapshots/<id>.{json,yaml,yml}`, then `experiments/generation/specs/<id>.{json,yaml,yml}`.
- A missing file is a skip, not a zero.
- C1 vendor OpenAPI files are measured on the same instrument even when they also sit in the corpus.
- Anthropic has no local OpenAPI in this repo. Skip. That skip is declared here, not after a score.
- Provenance groups, taken from `source_kind` before scoring:
  - vendor-authored: `official-github`, `official-docs`
  - community: `openapi-directory`
  - fixture: `local`

## Scored corpus

widget, harbor, customer, jikan, whop, digitalocean-split, digitalocean, openfoodfacts, coingecko, discourse, cloudflare, klaviyo, kubernetes, gitea, harbor-cncf, sentry, snyk, n8n, grafana, petstore-expanded, noaa-weather, wikipedia-rest, met-norway, typesense, algolia-search, neon, nasa-apod, netlify, trello, vimeo, zoom, webflow, braze, postmark, launchdarkly, circleci-v1, mastodon, apple-asc, youtube, google-drive, tvmaze, exchangerate-api, apis-guru, spotify, onepassword-connect, stripe, plaid, square, adyen, paypal, github, vercel, docker, twilio, slack, discord, zendesk, etsy, openai, deepgram, jira, confluence, box, asana, petstore3, httpbin, jsonplaceholder, pokeapi, open-meteo, restcountries, incident-io, polar, resend, notion, okta, ramp, sendgrid, petstore, gitlab, pagerduty, hetzner, elevenlabs, assemblyai, auth0, appwrite, replicate, clerk, workos, posthog, intercom, bitbucket, mailchimp, beehiiv, attio, buttondown, kit, column, customer-io-track

## C1 vendor OpenAPI

| Id | Path | Note |
| --- | --- | --- |
| stripe | experiments/corpus/snapshots/stripe.json | also in corpus |
| openai | experiments/corpus/snapshots/openai.yaml | also in corpus |
| cloudflare | experiments/generation/specs/cloudflare.json | also in corpus |
| polar | experiments/corpus/snapshots/polar.json | also in corpus |
| vercel | experiments/corpus/snapshots/vercel.json | also in corpus |
| twilio | experiments/corpus/snapshots/twilio.json | also in corpus |
| elevenlabs | experiments/corpus/snapshots/elevenlabs.json | also in corpus |
| digitalocean | experiments/generation/specs/digitalocean.yaml | also in corpus |
| anthropic | (none) | skip, no local OpenAPI |

## What is not in this gate

- Vendor SDK source, comments, or docs. Those are not input to MR or MQ.
- The closed aesthetic panel.
- Any generate flag that does not already exist. W1 measures the current emitter.
