# Compare instrument E freshness

Date 2026-08-22. Median days from a public API changelog entry to the SDK release that names that change. Pair only when the release notes or version name the change. Fewer than two pairs is no number. Lockstep, raw, and openapi-generator report generate wall-clock on Harbor. GET only.

Pair only when the SDK release notes or version name the API change. A vendor with no public changelog, a changelog that will not parse, or fewer than two pairs prints no number and stays in the table.

Limits. Dates are ISO YYYY-MM-DD strings on the public page. A pair requires the release title or notes to contain the changelog date, a shared x.y.z version, or a token of five or more letters from the changelog title. Same-day ships score 0. A product changelog is not an API changelog; token overlap can still pair. Pages that will not parse, or fewer than two pairs, stay as no number.

| Opponent | Family | changelog dates | releases | pairs | median days | note |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| openapi-generator-ts | free-generator |  |  |  | no number | generator; no vendor API changelog |
| openapi-generator-py | free-generator |  |  |  | no number | generator; no vendor API changelog |
| polar | commercial-generator | 20 | 15 | 2 | 0 | product releases, not a separate API changelog |
| openai | commercial-generator | 13 | 15 | 12 | 378.5 | platform changelog |
| cloudflare | commercial-generator | 36 | 15 | 9 | 0 | product changelog |
| anthropic | commercial-generator | 40 | 15 | 29 | 134 | release notes |
| digitalocean | commercial-generator | 40 | 15 |  | no number | product release notes; no number (40 changelog dates, 15 releases, 0 pairs) |
| stripe | handwritten-mature | 40 | 15 | 40 | 0 | API changelog |
| slack | handwritten-mature | 40 | 15 | 33 | 43 | platform changelog |
| twilio | handwritten-mature |  | 15 |  | no number | product changelog; no number (0 changelog dates, 15 releases, 0 pairs) |
| octokit | handwritten-mature | 40 | 15 |  | no number | GitHub product changelog; no number (40 changelog dates, 15 releases, 0 pairs) |
| resend | handwritten-small | 40 | 15 | 21 | 73 | product changelog |
| clerk | handwritten-small | 40 | 15 | 3 | 14 | product changelog |
| plaid | handwritten-small | 4 | 6 |  | no number | API changelog; no number (4 changelog dates, 6 releases, 0 pairs) |
| adyen | handwritten-small | 40 | 15 | 17 | 6 | API release notes |
| raw-fetch | no-sdk |  |  |  | no number | emitted fetch; no changelog lag; Harbor emit 1ms |
| raw-requests | no-sdk |  |  |  | no number | emitted requests; no changelog lag; Harbor emit 1ms |
| lockstep | lockstep |  |  |  | no number | regenerate wall-clock on Harbor, not changelog lag; Harbor generate 11ms |
