# GitHub official Octokit vs HTTP

Executed 2026-08-20. No GitHub token. Not a customer.

## HTTP

| Path | Status | Keys |
| --- | ---: | ---: |
| `/users/defunkt` | 200 | 33 |
| `/repos/octocat/Hello-World` | 200 | 84 |

`User-Agent` and `X-GitHub-Api-Version: 2022-11-28` sent.

## Official

`@octokit/rest` 21. Wire URL matched HTTP on both reads. Bodies matched including key counts. No dropped fields.

Octokit returns `{ data, status, headers, url }`. The adapter now unwraps that envelope and also looks under `client.rest`.

## Generated

Not compared in this run. GitHub OpenAPI is 1220 operations and previously failed compile for other reasons.

## Findings

0. Do not invent an Octokit bug.

Dated specs 2022-11-28 → 2026-03-10 are a real predicted pair (73 breaking). See `experiments/evolve/github-2022-11-28-2026-03-10.md`. Live `/rate_limit` still returns `rate`.
