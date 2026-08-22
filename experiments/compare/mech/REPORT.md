# Compare mechanical axes D F G H I

Date 2026-08-22. D, F, G, H, I on every C1 opponent. Spec pairing: Harbor for lockstep, raw, and openapi-generator; matching K10 slice when the opponent id is a frozen K10 vendor; otherwise no spec. Vendor G and H on a spec-derived reference server are NOT COMPARABLE. D is a fact, never a win. F is present or absent..

Vendor G and H cells on a spec-derived reference server are NOT COMPARABLE. A fair vendor comparison is the audit path.
D is mapped or generated methods over spec operations. Never phrase a higher Lockstep number as beating a vendor.
F is present or absent. Nobody else ships the four-claim bundle.

## D coverage

| Opponent | Family | Spec | covered | total | note |
| --- | --- | --- | ---: | ---: | --- |
| openapi-generator-ts | free-generator | harbor | 16 | 12 | generated typescript-fetch methods over spec operations |
| openapi-generator-py | free-generator | harbor | 12 | 12 | generated python client; method count taken as one per op when emit succeeded |
| polar | commercial-generator | polar | 16 | 16 | adapt mapped 16 of 16 |
| openai | commercial-generator |  |  |  | no matching frozen spec |
| cloudflare | commercial-generator | cloudflare | 16 | 16 | adapt mapped 16 of 16 |
| anthropic | commercial-generator |  |  |  | no matching frozen spec |
| digitalocean | commercial-generator |  |  |  | no matching frozen spec |
| stripe | handwritten-mature | stripe | 16 | 16 | adapt mapped 16 of 16 |
| slack | handwritten-mature |  |  |  | no matching frozen spec |
| twilio | handwritten-mature |  |  |  | no matching frozen spec |
| octokit | handwritten-mature |  |  |  | no matching frozen spec |
| resend | handwritten-small |  |  |  | no matching frozen spec |
| clerk | handwritten-small |  |  |  | no matching frozen spec |
| plaid | handwritten-small |  |  |  | no matching frozen spec |
| adyen | handwritten-small | adyen | 11 | 12 | adapt mapped 11 of 12 A lower vendor number can be curation of internal or deprecated operations, not a defect. |
| raw-fetch | no-sdk | harbor | 12 | 12 | one raw function per operation |
| raw-requests | no-sdk | harbor | 12 | 12 | one raw function per operation |
| lockstep | lockstep | harbor | 12 | 12 | generated methods over spec operations |

## F proof

| Opponent | Family | SDK equals HTTP | CLI equals SDK | MCP equals SDK | docs run | note |
| --- | --- | --- | --- | --- | --- | --- |
| openapi-generator-ts | free-generator | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| openapi-generator-py | free-generator | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| polar | commercial-generator | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| openai | commercial-generator | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| cloudflare | commercial-generator | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| anthropic | commercial-generator | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| digitalocean | commercial-generator | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| stripe | handwritten-mature | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| slack | handwritten-mature | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| twilio | handwritten-mature | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| octokit | handwritten-mature | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| resend | handwritten-small | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| clerk | handwritten-small | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| plaid | handwritten-small | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| adyen | handwritten-small | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| raw-fetch | no-sdk | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| raw-requests | no-sdk | absent | absent | absent | absent | opponent does not ship the four-claim bundle; absence is not a failed grade |
| lockstep | lockstep | present | present | present | present | lockstep check can run these four claims |

## G type truth

Reference-server GETs are labeled. Live third-party GETs were not used.

| Opponent | Family | Spec | findings | note |
| --- | --- | --- | --- | --- |
| openapi-generator-ts | free-generator | harbor | extra_field 1, missing_required 1 | reference-server GET, labeled; Customer |
| openapi-generator-py | free-generator | harbor | types match observed wire | python types not parsed in this runner |
| polar | commercial-generator | polar | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| openai | commercial-generator |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| cloudflare | commercial-generator | cloudflare | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| anthropic | commercial-generator |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| digitalocean | commercial-generator |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| stripe | handwritten-mature | stripe | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| slack | handwritten-mature |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| twilio | handwritten-mature |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| octokit | handwritten-mature |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| resend | handwritten-small |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| clerk | handwritten-small |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| plaid | handwritten-small |  | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| adyen | handwritten-small | adyen | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| raw-fetch | no-sdk | harbor | types match observed wire | raw has no declared types |
| raw-requests | no-sdk | harbor | types match observed wire | raw has no declared types |
| lockstep | lockstep | harbor | types match observed wire | reference-server GET, labeled; Customer |

## H failure quality

| Opponent | Family | 401 | 404 | 409 | 429 | timeout | note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| openapi-generator-ts | free-generator | typed RequiredError | typed RequiredError | typed RequiredError | typed RequiredError | typed RequiredError | reference server, labeled |
| openapi-generator-py | free-generator | python H not executed | python H not executed | python H not executed | python H not executed | python H not executed | python sibling; H ran on typescript-fetch |
| polar | commercial-generator | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| openai | commercial-generator | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| cloudflare | commercial-generator | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| anthropic | commercial-generator | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| digitalocean | commercial-generator | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| stripe | handwritten-mature | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| slack | handwritten-mature | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| twilio | handwritten-mature | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| octokit | handwritten-mature | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| resend | handwritten-small | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| clerk | handwritten-small | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| plaid | handwritten-small | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| adyen | handwritten-small | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| raw-fetch | no-sdk | status 401 | status 200 | status 200 | status 200 | status 200 | reference server, labeled; status, not a typed error |
| raw-requests | no-sdk | status only | status only | status only | status only | status only | raw-requests returns {status, body}; no typed errors by construction |
| lockstep | lockstep | typed AuthenticationError 401 | typed NotFoundError 404 | typed ConflictError 409 request-id | typed RateLimitError 429 request-id retry-after | typed TimeoutError 0 | reference server, labeled |

## I weight

Install size is `du -sk` of the prefix. Time is one run on this machine.

| Opponent | Family | KiB | deps | install ms | note |
| --- | --- | ---: | ---: | ---: | --- |
| openapi-generator-ts | free-generator | 276 | 0 | 875 | jar generate; one run on this machine |
| openapi-generator-py | free-generator | 460 | 0 | 849 | jar generate; one run on this machine |
| polar | commercial-generator | 50864 | 2 | 2338 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-polar @polar-sh/sdk@0.49.0; one run on this machine |
| openai | commercial-generator | 21120 | 0 | 810 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-openai openai@7.5.0; one run on this machine |
| cloudflare | commercial-generator | 110168 | 0 | 3508 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-cloudflare cloudflare@7.1.0; one run on this machine |
| anthropic | commercial-generator | 14488 | 2 | 646 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-anthropic @anthropic-ai/sdk@0.120.0; one run on this machine |
| digitalocean | commercial-generator | 91060 | 6 | 2351 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-digitalocean @digitalocean/dots@1.19.0; one run on this machine |
| stripe | handwritten-mature | 19812 | 0 | 711 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-stripe stripe@22.5.0; one run on this machine |
| slack | handwritten-mature | 11852 | 8 | 690 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-slack @slack/web-api@8.0.0; one run on this machine |
| twilio | handwritten-mature | 27232 | 7 | 938 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-twilio twilio@6.1.0; one run on this machine |
| octokit | handwritten-mature | 17624 | 4 | 661 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-octokit @octokit/rest@22.0.1; one run on this machine |
| resend | handwritten-small | 792 | 2 | 717 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-resend resend@6.21.0; one run on this machine |
| clerk | handwritten-small | 15168 | 3 | 946 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-clerk @clerk/backend@3.16.10; one run on this machine |
| plaid | handwritten-small | 21800 | 1 | 703 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-plaid plaid@46.0.0; one run on this machine |
| adyen | handwritten-small | 34664 | 2 | 1839 | npm install --ignore-scripts --prefix /tmp/lockstep-compare-adyen @adyen/api-library@32.0.0; one run on this machine |
| raw-fetch | no-sdk | 16 | 0 | 4 | emitted file set; raw-requests depends on requests |
| raw-requests | no-sdk | 8 | 1 | 4 | emitted file set; raw-requests depends on requests |
| lockstep | lockstep | 144 | 0 | 0 | generated kit folder after lockstep generate; one run on this machine |
