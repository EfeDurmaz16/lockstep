# MLIE candidates (O1)

Network requests this run: 16 (ceiling 16).
Rows: 16. Candidates: 1. Extra-field-only rows are not candidates.

| Op | Status | Candidate | Findings | Request |
| --- | ---: | --- | --- | --- |
| emojis/get | 200 | no |  | https://api.github.com/emojis |
| meta/get | 200 | no |  | https://api.github.com/meta |
| rate-limit/get | 200 | no |  | https://api.github.com/rate_limit |
| gitignore/get-all-templates | 200 | no |  | https://api.github.com/gitignore/templates |
| gitignore/get-template | 200 | no |  | https://api.github.com/gitignore/templates/Node |
| licenses/get-all-commonly-used | 200 | no |  | https://api.github.com/licenses |
| licenses/get | 200 | no |  | https://api.github.com/licenses/mit |
| users/get-by-username | 200 | no |  | https://api.github.com/users/octocat |
| users/get-by-username | 200 | no |  | https://api.github.com/users/defunkt |
| repos/list-for-user | 200 | no |  | https://api.github.com/users/octocat/repos?per_page=2 |
| repos/get | 200 | no |  | https://api.github.com/repos/octocat/Hello-World |
| repos/list-languages | 200 | no |  | https://api.github.com/repos/octocat/Hello-World/languages |
| repos/list-commits | 200 | no |  | https://api.github.com/repos/octocat/Hello-World/commits?per_page=2 |
| repos/list-contributors | 200 | no |  | https://api.github.com/repos/octocat/Hello-World/contributors?per_page=2 |
| orgs/get | 200 | yes | type $.company; type $.email | https://api.github.com/orgs/github |
| orgs/list | 200 | no |  | https://api.github.com/organizations?per_page=2 |

## orgs/get

Request: `GET https://api.github.com/orgs/github`
Accept: `application/vnd.github+json`. User-Agent: `lockstep/0.1 (outside-campaign; GET-only)`. No Authorization.
Response status: 200. Spec success 200; errors 404.
Success schema: `#/components/schemas/organization-full` (OAS 3.0.3, GitHub REST 1.1.4 snapshot).
Observed body (committed cache `fe1ac49bf6f149e0852833ac95022a91a383a9a19fb37fa934de354ef26e76d3.json`):

```
login: "github"
company: null
email: null
twitter_username: null
name: "GitHub"
```

Spec lines that the wire contradicts (verbatim from `components.schemas.organization-full.properties`):

```
"company": { "type": "string", "example": "GitHub" }
"email": { "type": "string", "format": "email", "example": "octocat@github.com" }
```

Neither field is `nullable: true`. Neither is in `required`. OAS 3.0.3 `type: string` without `nullable` forbids JSON null.

Control on the same object: `twitter_username` is `"type": "string", "nullable": true`. The wire is also null. That row is not a candidate.

- type at $.company: expected string, observed null
- type at $.email: expected string, observed null

