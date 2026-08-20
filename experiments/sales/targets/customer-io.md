# Customer.io

Checked: 2026-08-20. HTTP and registries only. No email sent. No invented field bugs.

## Company

Customer.io (Peaberry Software). Customer messaging. Mid-size SaaS.

- Site: https://customer.io
- Docs: https://docs.customer.io
- GitHub org: https://github.com/customerio
- Careers: https://customer.io/careers (200)

## Why them

Official OpenAPI for four APIs. Official Node and Python clients we can run. Docs tell you to use a second workspace as a sandbox. That is a key they can mint without a special Enterprise plan.

## Verified facts

- Track spec: https://docs.customer.io/files/journeys-track.json (200). OpenAPI 3.1.0, title Customer.io Track API, 17 paths.
- Same AI page also links Pipelines, App, and Webhooks JSON: https://docs.customer.io/ai/use-docs-with-ai/ (200).
- That page still says "our APIs are documented using the OpenAPI 3.0 standard." The Track file we downloaded today is `openapi` 3.1.0.
- Official Node: `customerio-node` 5.2.0 on npm (2026-07-15). Source: https://github.com/customerio/customerio-node
- Official Python: `customerio` 3.2.0 on PyPI (2026-07-24).
- README says new users should prefer Data Pipelines, and `TrackClient` still needs Site ID + API key: https://github.com/customerio/customerio-node/blob/main/README.md
- Workspaces as test env: https://docs.customer.io/accounts/workspaces/overview (200). Quote: workspaces "can be used as a sandbox" and each has its own API keys.
- Credentials: https://docs.customer.io/accounts/settings/managing-credentials/ and Track vs Pipelines: https://docs.customer.io/integrations/api/track-vs-cdp-api/
- Official CLI `@customerio/cli` and hosted MCP exist. Not executed.

## What we must NOT claim

- We did not call Track, App, or Pipelines HTTP.
- The 3.0 vs 3.1 line is a docs/spec version skew. It is not a body mismatch.
- Do not claim Node 5.2.0 and Python 3.2.0 are stale relative to each other. Different numbers.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Customer.io Support | Published support inbox | https://docs.customer.io/accounts/troubleshooting/ (200) | `win@customer.io` (same address on https://docs.customer.io/accounts/security/overview/) |
| unnamed | Eng / integrations | https://customer.io/careers (200) ; https://twitter.com/customerio | none found for a named DX lead |

No founder or SDK-owner email was published on the pages we opened. Start at `win@customer.io` and ask for the Track / Pipelines owner.

## Technical hook (only verified)

They ship two ingest APIs (Track and Pipelines) plus App. Official Node wraps all three. Docs say OpenAPI 3.0. Files are 3.1.0.

Offer: one Track identify/get on a test workspace through HTTP, `customerio-node`, and `customerio`.

## Outreach draft

Subject: Track workspace HTTP vs customerio-node vs customerio

Customer.io API team,

Lockstep runs the same identify/get through live HTTP and each official client. HTTP is the oracle.

I would use a throwaway workspace, not production. Docs already say a workspace can act as a sandbox.

I am not claiming a field bug. I have not called your API. The public fact I can show today is that https://docs.customer.io/ai/use-docs-with-ai/ says OpenAPI 3.0 and the downloaded Track file is 3.1.0.

If you mint a Track Site ID + API key on a test workspace, I can return a short report. $5k audit. 30 minutes to decide if that is worth it.

## First step we offer

30-min review of Track vs Pipelines vs the two official clients. Then a discounted audit on one Track resource if they give a test workspace key.

## Access path

They create a second workspace. Workspace Settings → API and webhook credentials → Create Track API Key. They send Site ID + API Key. We use Basic auth against `https://track.customer.io`. Optional: a Pipelines key if they want that surface too.

## Fit score

4. Official Node and Python exist. A test workspace is documented. Mid-size, not Stripe-scale. Weaker than Polar only because there is no separate sandbox host.

## Messaging variant

B drift. Two ingest APIs and a docs/spec version skew.
