# Outbound

Do not spray. Use the top-25 list. One resource, one concrete lie if you can find it in their docs or SDK issues.

## Angle A, reliability

Subject: your Python client can drift from the API without a red build

Body: We run the same get/list/create through HTTP and each official client. If TypeScript matches the API and Python returns a different shape, that is a failed build. I can do this on [one resource] from your public spec this week. Reply if you want the report.

## Angle B, agents

Subject: one resource to SDK + CLI + MCP

Body: A 1:1 OpenAPI-to-MCP map is how agents drown. We generate ≤15 tools grouped by job, plus a TypeScript client and a suite that proves they agree with HTTP. I would start with [resource] on [docs URL].

## Angle C, missing SDK

Subject: you have a public API and no first-party HTTP client

Body: Attio/Calendly/Buttondown-shaped companies ship REST and let the community guess. We ship the client and the tests that keep it honest. I would start with your [resource] collection.

## Discovery questions

1. Which language is official, and which ones are community or stale?
2. When the API changes, what turns red?
3. Have you shipped MCP? How many tools?
4. Who owns SDK releases?

## Objections

- "We use Speakeasy." Good. Their tests are per SDK. We compare surfaces to HTTP and to each other.
- "Just use OpenAPI Generator." Read the issues. We sell the suite, not the 50th language.
- "Too expensive." A junior DX hire is $150k. The wedge is one resource, not the company.
