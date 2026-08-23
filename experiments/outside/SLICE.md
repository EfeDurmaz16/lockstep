# O1 GitHub slice

Declared before the first live request. Host: `https://api.github.com`. Spec: local snapshot `experiments/corpus/snapshots/github.json` (GitHub v3 REST API 1.1.4, 1220 operations). Why this host: the reviewer verified unauthenticated GET returns 200 and the hourly IP budget is 60. No better public GET-only oracle was found.

## What is in

Sixteen GET operations. No POST, PUT, PATCH, or DELETE. No `Authorization` header. Path fills are public fixtures GitHub already publishes.

| # | operationId | Method | Path | Fill |
| ---: | --- | --- | --- | --- |
| 1 | emojis/get | GET | /emojis | |
| 2 | meta/get | GET | /meta | |
| 3 | rate-limit/get | GET | /rate_limit | |
| 4 | gitignore/get-all-templates | GET | /gitignore/templates | |
| 5 | gitignore/get-template | GET | /gitignore/templates/{name} | Node |
| 6 | licenses/get-all-commonly-used | GET | /licenses | |
| 7 | licenses/get | GET | /licenses/{license} | mit |
| 8 | users/get-by-username | GET | /users/{username} | octocat |
| 9 | users/get-by-username | GET | /users/{username} | defunkt |
| 10 | repos/list-for-user | GET | /users/{username}/repos | octocat, per_page=2 |
| 11 | repos/get | GET | /repos/{owner}/{repo} | octocat/Hello-World |
| 12 | repos/list-languages | GET | /repos/{owner}/{repo}/languages | octocat/Hello-World |
| 13 | repos/list-commits | GET | /repos/{owner}/{repo}/commits | octocat/Hello-World, per_page=2 |
| 14 | repos/list-contributors | GET | /repos/{owner}/{repo}/contributors | octocat/Hello-World, per_page=2 |
| 15 | orgs/get | GET | /orgs/{org} | github |
| 16 | orgs/list | GET | /organizations | per_page=2 |

`/zen` and `/octocat` exist and return 200 with no JSON schema. They are out of this slice so every row has a declared JSON success body.

## Budget

- Hard ceiling: 16 network requests. The constant lives in `src/cached-fetch.ts`.
- Cache: `experiments/outside/cache/github/`. A hit is not a request.
- 403 or 429: stop. No retry.
- User-Agent: `lockstep/0.1 (outside-campaign; GET-only)`
- Accept: `application/vnd.github+json`
- No API version pin beyond that Accept. No token.

## What a disagreement is

A row is an MLIE candidate when any of these is true:

1. A field the success schema marks required is missing.
2. A present field has the wrong type, including `null` when the schema is not nullable.
3. A present enum value is not in the listed set.
4. The HTTP status is not one of the statuses the operation declares.
5. A pagination response is not the declared success shape (array vs object, or a declared wrapper key missing).

Not a disagreement:

- An optional field absent.
- An extra key on a schema that allows additional properties.
- 304 (this run does not send conditional headers).
- A 404 on a fill we invented. The fills above are public and fixed.

## Why not a bigger slice

Sixty unauthenticated requests per hour is the IP budget. Sixteen leaves headroom if a later gate must re-issue from an empty cache on another machine. The cache is committed so O2 can refute without a network.
