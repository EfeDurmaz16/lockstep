# Spec richness

W1. Declared in `DECLARE.md` before these numbers. No vendor SDK text was read.

Corpus rows measured: 98. Skipped: 1. Generate errors: 0.

## Means

| Group | n | MR ops desc | MR param desc | MR schema example | MQ all four |
| --- | --- | --- | --- | --- | --- |
| scored corpus | 98 | 74.1% | 78.2% | 6.6% | 0.0% |
| vendor-authored | 75 | 85.4% | 83.6% | 8.4% | 0.0% |
| community (openapi-directory) | 18 | 48.0% | 77.7% | 1.0% | 0.0% |
| fixture | 5 | 0.0% | 0.0% | 0.0% | 0.0% |

## Relationship

MQ all-four vs MR operation descriptions: r=0.00 on n=98.
MQ description vs MR operation descriptions: r=0.19 on n=98.

Vendor-authored MR ops 85.4% (n=75) vs community 48.0% (n=18).

Ceiling: Output problem first. Specs often carry descriptions (MR ops mean 74.1%), but the generated doc surface almost never has all four MQ parts (mean 0.0%). The emitter drops or never writes returns, and sometimes drops the spec description.

MQ description mean is 99.0% because the emitter writes a summary or the operation name, not because it copies `description` from the spec. MQ returns is 0.0%. MQ example is 50.1%. That is why all-four is zero on every kit.

mailchimp measured 0 operations. The snapshot did not expose paths the walker could read. It is a measured zero, not a skip.

## Per spec

| Id | Prov | Ops | MR ops | MR params | MR examples | MQ desc | MQ params | MQ returns | MQ example | MQ all |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| widget | fixture | 5 | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 57.1% | 0.0% |
| harbor | fixture | 12 | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 62.5% | 0.0% |
| customer | fixture | 1 | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 0.0% |
| jikan | fixture | 1 | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 0.0% | 0.0% |
| whop | fixture | 1 | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 0.0% | 0.0% |
| digitalocean-split | vendor-authored | 659 | 100.0% | 99.7% | 0.0% | 100.0% | 100.0% | 0.0% | 55.7% | 0.0% |
| digitalocean | vendor-authored | 659 | 100.0% | 99.7% | 7.6% | 100.0% | 100.0% | 0.0% | 55.7% | 0.0% |
| openfoodfacts | vendor-authored | 13 | 100.0% | 8.3% | 0.0% | 100.0% | 100.0% | 0.0% | 96.3% | 0.0% |
| coingecko | vendor-authored | 61 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 68.5% | 0.0% |
| discourse | vendor-authored | 93 | 9.7% | 23.5% | 0.0% | 100.0% | 100.0% | 0.0% | 56.6% | 0.0% |
| cloudflare | vendor-authored | 3334 | 99.4% | 50.4% | 30.7% | 100.0% | 100.0% | 0.0% | 18.9% | 0.0% |
| klaviyo | vendor-authored | 345 | 100.0% | 95.5% | 0.0% | 100.0% | 100.0% | 0.0% | 47.4% | 0.0% |
| kubernetes | vendor-authored | 1190 | 99.8% | 94.3% | 0.0% | 100.0% | 100.0% | 0.0% | 49.9% | 0.0% |
| gitea | vendor-authored | 535 | 3.9% | 91.8% | 0.0% | 100.0% | 100.0% | 0.0% | 27.8% | 0.0% |
| harbor-cncf | vendor-authored | 202 | 100.0% | 97.3% | 2.6% | 100.0% | 91.6% | 0.0% | 58.1% | 0.0% |
| sentry | vendor-authored | 223 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 3.1% | 0.0% |
| snyk | vendor-authored | 290 | 100.0% | 99.9% | 15.3% | 100.0% | 100.0% | 0.0% | 10.9% | 0.0% |
| n8n | vendor-authored | 98 | 99.0% | 97.0% | 0.0% | 100.0% | 100.0% | 0.0% | 54.5% | 0.0% |
| grafana | vendor-authored | 314 | 59.9% | 26.4% | 0.0% | 100.0% | 100.0% | 0.0% | 60.7% | 0.0% |
| petstore-expanded | vendor-authored | 19 | 100.0% | 94.1% | 0.0% | 100.0% | 100.0% | 0.0% | 69.0% | 0.0% |
| noaa-weather | vendor-authored | 69 | 100.0% | 100.0% | 0.9% | 100.0% | 100.0% | 0.0% | 47.5% | 0.0% |
| wikipedia-rest | vendor-authored | 49 | 100.0% | 90.0% | 0.0% | 100.0% | 100.0% | 0.0% | 26.4% | 0.0% |
| met-norway | vendor-authored | 12 | 100.0% | 100.0% | 11.1% | 100.0% | 100.0% | 0.0% | 84.6% | 0.0% |
| typesense | vendor-authored | 79 | 96.2% | 88.9% | 6.4% | 100.0% | 100.0% | 0.0% | 58.4% | 0.0% |
| algolia-search | vendor-authored | 78 | 100.0% | 100.0% | 21.1% | 100.0% | 100.0% | 0.0% | 66.1% | 0.0% |
| neon | vendor-authored | 169 | 100.0% | 96.9% | 7.4% | 100.0% | 100.0% | 0.0% | 20.1% | 0.0% |
| nasa-apod | community | 1 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 0.0% |
| netlify | community | 120 | 14.2% | 10.3% | 0.0% | 100.0% | 100.0% | 0.0% | 26.4% | 0.0% |
| trello | community | 324 | 2.2% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 6.9% | 0.0% |
| vimeo | community | 326 | 17.8% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 28.7% | 0.0% |
| zoom | community | 373 | 100.0% | 78.7% | 0.0% | 100.0% | 100.0% | 0.0% | 38.8% | 0.0% |
| webflow | community | 81 | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 53.2% | 0.0% |
| braze | community | 31 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 0.0% |
| postmark | community | 43 | 0.0% | 95.2% | 0.0% | 100.0% | 97.6% | 0.0% | 83.5% | 0.0% |
| launchdarkly | community | 105 | 1.0% | 99.6% | 2.8% | 100.0% | 100.0% | 0.0% | 39.4% | 0.0% |
| circleci-v1 | community | 22 | 100.0% | 98.1% | 0.0% | 100.0% | 100.0% | 0.0% | 39.3% | 0.0% |
| mastodon | community | 127 | 94.5% | 90.0% | 0.0% | 100.0% | 100.0% | 0.0% | 65.2% | 0.0% |
| apple-asc | community | 252 | 0.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 33.7% | 0.0% |
| youtube | community | 76 | 100.0% | 96.8% | 0.0% | 100.0% | 100.0% | 0.0% | 99.2% | 0.0% |
| google-drive | community | 48 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 43.5% | 0.0% |
| tvmaze | community | 42 | 21.4% | 29.3% | 0.0% | 100.0% | 100.0% | 0.0% | 53.3% | 0.0% |
| exchangerate-api | community | 1 | 0.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 0.0% | 0.0% |
| apis-guru | vendor-authored | 7 | 100.0% | 0.0% | 50.0% | 100.0% | 100.0% | 0.0% | 69.2% | 0.0% |
| spotify | community | 89 | 100.0% | 0.0% | 5.4% | 100.0% | 100.0% | 0.0% | 80.7% | 0.0% |
| onepassword-connect | community | 15 | 13.3% | 100.0% | 10.0% | 100.0% | 100.0% | 0.0% | 56.5% | 0.0% |
| stripe | vendor-authored | 621 | 99.2% | 71.4% | 0.0% | 100.0% | 100.0% | 0.0% | 51.8% | 0.0% |
| plaid | vendor-authored | 351 | 100.0% | 100.0% | 6.3% | 100.0% | 100.0% | 0.0% | 98.9% | 0.0% |
| square | vendor-authored | 334 | 98.5% | 98.8% | 42.9% | 100.0% | 100.0% | 0.0% | 56.7% | 0.0% |
| adyen | vendor-authored | 28 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 70.0% | 0.0% |
| paypal | vendor-authored | 9 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 22.2% | 0.0% |
| github | vendor-authored | 1220 | 97.7% | 98.5% | 1.3% | 100.0% | 100.0% | 0.0% | 16.3% | 0.0% |
| vercel | vendor-authored | 396 | 97.2% | 80.1% | 0.0% | 100.0% | 100.0% | 0.0% | 42.5% | 0.0% |
| docker | vendor-authored | 106 | 44.3% | 93.8% | 11.9% | 100.0% | 100.0% | 0.0% | 57.5% | 0.0% |
| twilio | vendor-authored | 197 | 76.1% | 99.1% | 0.0% | 100.0% | 100.0% | 0.0% | 2.0% | 0.0% |
| slack | vendor-authored | 174 | 100.0% | 95.7% | 0.0% | 100.0% | 76.3% | 0.0% | 100.0% | 0.0% |
| discord | vendor-authored | 242 | 7.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 18.7% | 0.0% |
| zendesk | vendor-authored | 629 | 98.6% | 100.0% | 17.8% | 100.0% | 100.0% | 0.0% | 62.4% | 0.0% |
| etsy | vendor-authored | 105 | 100.0% | 98.1% | 0.0% | 100.0% | 100.0% | 0.0% | 26.8% | 0.0% |
| openai | vendor-authored | 288 | 7.6% | 97.6% | 0.9% | 100.0% | 100.0% | 0.0% | 44.7% | 0.0% |
| deepgram | vendor-authored | 50 | 100.0% | 100.0% | 0.0% | 100.0% | 98.2% | 0.0% | 25.0% | 0.0% |
| jira | vendor-authored | 617 | 100.0% | 97.9% | 0.5% | 100.0% | 100.0% | 0.0% | 60.0% | 0.0% |
| confluence | vendor-authored | 130 | 99.2% | 98.3% | 1.8% | 100.0% | 100.0% | 0.0% | 54.8% | 0.0% |
| box | vendor-authored | 294 | 100.0% | 100.0% | 1.3% | 100.0% | 99.7% | 0.0% | 47.6% | 0.0% |
| asana | vendor-authored | 249 | 100.0% | 99.6% | 0.7% | 100.0% | 100.0% | 0.0% | 35.8% | 0.0% |
| petstore3 | vendor-authored | 19 | 100.0% | 94.1% | 0.0% | 100.0% | 100.0% | 0.0% | 69.0% | 0.0% |
| httpbin | vendor-authored | 73 | 1.4% | 15.5% | 0.0% | 100.0% | 98.4% | 0.0% | 75.2% | 0.0% |
| jsonplaceholder | vendor-authored | 5 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 57.1% | 0.0% |
| pokeapi | vendor-authored | 100 | 100.0% | 99.5% | 0.0% | 100.0% | 100.0% | 0.0% | 75.0% | 0.0% |
| open-meteo | vendor-authored | 1 | 100.0% | 69.6% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 0.0% |
| restcountries | vendor-authored | 1 | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 0.0% |
| incident-io | vendor-authored | 216 | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 62.7% | 0.0% |
| polar | vendor-authored | 186 | 96.8% | 91.9% | 0.0% | 100.0% | 100.0% | 0.0% | 64.4% | 0.0% |
| resend | vendor-authored | 99 | 9.1% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 54.8% | 0.0% |
| notion | vendor-authored | 49 | 0.0% | 43.8% | 1.0% | 100.0% | 98.4% | 0.0% | 50.8% | 0.0% |
| okta | vendor-authored | 734 | 100.0% | 96.0% | 3.2% | 100.0% | 100.0% | 0.0% | 36.6% | 0.0% |
| ramp | vendor-authored | 247 | 34.0% | 68.5% | 24.9% | 100.0% | 99.7% | 0.0% | 57.9% | 0.0% |
| sendgrid | vendor-authored | 3 | 100.0% | 100.0% | 33.3% | 100.0% | 100.0% | 0.0% | 66.7% | 0.0% |
| petstore | vendor-authored | 20 | 45.0% | 96.0% | 0.0% | 100.0% | 100.0% | 0.0% | 73.3% | 0.0% |
| gitlab | vendor-authored | 1752 | 95.3% | 99.7% | 0.0% | 100.0% | 100.0% | 0.0% | 23.9% | 0.0% |
| pagerduty | vendor-authored | 465 | 100.0% | 79.2% | 6.8% | 100.0% | 98.1% | 0.0% | 39.8% | 0.0% |
| hetzner | vendor-authored | 189 | 100.0% | 95.2% | 0.0% | 100.0% | 100.0% | 0.0% | 39.7% | 0.0% |
| elevenlabs | vendor-authored | 378 | 99.7% | 95.2% | 17.3% | 100.0% | 97.4% | 0.0% | 52.0% | 0.0% |
| assemblyai | vendor-authored | 10 | 100.0% | 100.0% | 57.9% | 100.0% | 100.0% | 0.0% | 41.7% | 0.0% |
| auth0 | vendor-authored | 469 | 87.4% | 98.8% | 0.0% | 100.0% | 100.0% | 0.0% | 52.3% | 0.0% |
| appwrite | vendor-authored | 779 | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 42.1% | 0.0% |
| replicate | vendor-authored | 36 | 97.2% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 60.7% | 0.0% |
| clerk | vendor-authored | 212 | 92.9% | 95.0% | 0.0% | 100.0% | 100.0% | 0.0% | 50.7% | 0.0% |
| workos | vendor-authored | 217 | 100.0% | 100.0% | 1.9% | 100.0% | 100.0% | 0.0% | 43.1% | 0.0% |
| posthog | vendor-authored | 1945 | 59.3% | 86.5% | 0.0% | 100.0% | 100.0% | 0.0% | 3.4% | 0.0% |
| intercom | vendor-authored | 231 | 98.3% | 53.8% | 1.2% | 100.0% | 93.7% | 0.0% | 53.6% | 0.0% |
| bitbucket | vendor-authored | 331 | 97.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 8.6% | 0.0% |
| mailchimp | vendor-authored | 0 | 0.0% | 0.0% | 0.0% | 0.0% | 0.0% | 0.0% | 0.0% | 0.0% |
| beehiiv | vendor-authored | 95 | 100.0% | 99.2% | 0.0% | 100.0% | 97.1% | 0.0% | 15.2% | 0.0% |
| attio | vendor-authored | 79 | 100.0% | 0.0% | 5.0% | 100.0% | 100.0% | 0.0% | 44.6% | 0.0% |
| buttondown | vendor-authored | 133 | 100.0% | 66.3% | 0.0% | 100.0% | 100.0% | 0.0% | 56.6% | 0.0% |
| kit | vendor-authored | 73 | 100.0% | 70.2% | 0.0% | 100.0% | 100.0% | 0.0% | 66.1% | 0.0% |
| column | vendor-authored | 177 | 94.9% | 73.2% | 4.5% | 100.0% | 100.0% | 0.0% | 58.4% | 0.0% |
| customer-io-track | vendor-authored | 18 | 100.0% | 100.0% | 33.9% | 100.0% | 100.0% | 0.0% | 50.0% | 0.0% |

## C1 vendor OpenAPI

| Id | MR ops | MR params | MR examples | MQ all | Note |
| --- | --- | --- | --- | --- | --- |
| stripe | 99.2% | 71.4% | 0.0% | 0.0% | also in corpus |
| openai | 7.6% | 97.6% | 0.9% | 0.0% | also in corpus |
| cloudflare | 99.4% | 50.4% | 30.7% | 0.0% | also in corpus |
| polar | 96.8% | 91.9% | 0.0% | 0.0% | also in corpus |
| vercel | 97.2% | 80.1% | 0.0% | 0.0% | also in corpus |
| twilio | 76.1% | 99.1% | 0.0% | 0.0% | also in corpus |
| elevenlabs | 99.7% | 95.2% | 17.3% | 0.0% | also in corpus |
| digitalocean | 100.0% | 99.7% | 7.6% | 0.0% | also in corpus |
| anthropic | skip | | | | no local OpenAPI |
