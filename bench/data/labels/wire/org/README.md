# Org labels (wire, tool `org`)

Hand labels that the PR 2 gates score `lockstep org` against (design-pr2.md 8.2 and 8.4). Labeled on
2026-11-18 by the PR 2 labeling agent (stage L0), who did not read the rule code (`src/org`, `src/read`).
Wire truth: once committed these files are frozen (bench guard rule G6). A correction is a new file or a
new id, never an edit.

| File | Holds | Read by |
| --- | --- | --- |
| `inventory.json` | the 110 orgs of `bench/data/corpus/fleets.lock.json` and their 485 sources: kind, language, provenance, family, package, generator, with the link that settles each label | G2-01, G2-02, G2-03 |
| `registry.json` | 300 packages of those sources, stratified by registry system, with the truth read from each registry's own endpoint | G2-04 |
| `jotform-probe.json` | the two Jotform folder routes the live API answers with a deprecation message | G2-08 |
| `../../../../corpus/known-drift-artifact.json` | the 23 known-drift items a correct fact can show from an artifact or a registry answer | G2-07 |

The release state of the 11 FR-08 SDKs is not copied here: it lives in `../fleet/release-state.json`, and the
scorer reads that file.

## Definitions (design-pr2.md 4.3, word for word)

- **sdk**: a library a developer installs to call this company's HTTP API from code. Not a UI kit, not a login widget, not a framework plugin whose main job is something else, not a server-side SDK for building on the company's platform.
- **cli**: a command-line program whose commands call this company's API.
- **mcp**: an MCP server for this company's API.
- **spec**: a repo or a folder whose main content is an OpenAPI, Swagger or GraphQL description of the API.
- **docs**: the source of the developer documentation site.
- **Provenance**, first match wins: `archived` (GitHub archived flag); `deprecated` (the README's first 40 lines or the repo description say deprecated, no longer maintained, superseded, or "use X instead"; or the registry marks the default version deprecated); `community` (the repo is not under one of the org's logins); `vendor-generated` (the generator is Stainless, Fern, Speakeasy, APIMatic, liblab, Sideko or Konfig); `first-party` (everything else, including in-house generators and OpenAPI Generator run by the company).

A repository that is none of sdk, cli, mcp, spec or docs is `other` (the design's `RepoKind`). The precedence,
in the order it is applied: archived, deprecated, community, vendor-generated, first-party. The first that
holds is the label.

## How each label was read

Everything came from public pages, on 2026-11-18, with no token and no call to `api.github.com`.

1. **Archived flag and description**: the repository page `https://github.com/<owner>/<repo>` (its archived
   banner, `isArchived`, and the meta description). 5 of the 484 repositories are archived.
2. **Files at the pinned sha**: the file list from a shallow, blob-less `git fetch` of the pinned sha; the
   README, package manifests (depth 4 or less, outside example, test, docs and vendor folders) and generator
   marker files from `raw.githubusercontent.com/<owner>/<repo>/<sha>/<path>`. Every evidence link in
   `inventory.json` points at the pinned sha.
3. **kind**: the README and repository description, against the definitions above; a `bin` entry, a
   console script or an MCP SDK dependency in the manifest where there is one.
4. **language**: the language the surface is for, from the system of its package (npm is `typescript` when
   the folder holds at least as many `.ts` files, not counting `.d.ts`, as `.js` files, else `javascript`;
   Maven is `java` unless the SDK is a Kotlin SDK by name). Objective-C and Scala are `other`; a spec is
   `other`.
5. **provenance**: archived from step 1; deprecated from the README's first 40 lines or the description (the
   quoted line is in the evidence, with its line number), or from the registry's deprecated or abandoned mark
   on the default version; community when the owner is not one of the org's `logins`; vendor-generated from a
   marker file: `.stats.yml` (Stainless), `.fern/metadata.json` or `.fernignore` (Fern), `.speakeasy/gen.lock`
   (Speakeasy), an `apimatic-core` dependency or the APIMATIC header (APIMatic). OpenAI's SDKs say
   "generated ... by Castiron" (OpenAI's own generator) and Stripe's carry `CODEGEN_VERSION`: both
   first-party.
6. **family**: `""` when the org has one API. When it has more than one, each surface gets a stem naming
   the API it calls (14 orgs). In 10 of them the labeled sources call different APIs (amplitude, atlassian,
   contentful, fly, getsentry, grafana, hashicorp, mixpanel, newrelic, segmentio); in 4 every labeled source
   calls the same one of several, named in the repositories (coinbase `prime`, docusign `esign`, intuit
   `quickbooks`, mailchimp `marketing`). Read family as a partition of the org's surfaces; the stem text is a
   readable name, not a value a tool must spell the same way. Rows of kind `other` have family `""`.
7. **package**: the name a manifest declares, or the README's install line where the manifest is not
   static (Gradle, `setup.py` with a variable). It is checked against the registry's own endpoint. `package`
   is present when the registry lists a version; `backPointer` is `match` when the registry's repository URL
   names this repository (after removing `git+`, `.git`, `www.` and case), `other-repo` when it names
   another, `none` when it names none. A name the registry does not have is in `declaredPackage` with
   `registry: "not-found"`. crates.io, CocoaPods and deno.land are outside the seven systems: those rows
   carry no package and say so in `note`.
8. **logins**: the GitHub owners of the org's own sources. Not literally every owner of a source: a source
   under an owner the company does not run is `community` (only `python-gitlab/python-gitlab`). Extra logins:
   github (github, octokit), fly (superfly), postmark (ActiveCampaign), gitlab (gitlabhq).
9. **regrade**: the 44 sources of the 7 regrade orgs (activecampaign, airtable, brevo, dwolla, getresponse,
   jotform, postmark). All 44 were already in `fleets.lock.json`; none had to be added.

One row per repository and folder. `DataDog/datadog-api-client-go` is one Go module that the lock lists twice
(`dd-go-datadogV1`, `dd-go-datadogV2`): one row with both labels. `getsentry/toolkit` holds two surfaces, the
new Sentry CLI (`packages/cli`) and the Sentry MCP server (`packages/mcp-server`): two rows with the same label.
`dir` is `""` when the surface is the repository; it names the package folder when the repository's main
content is something else or it is a monorepo of several packages (29 rows, for example
`clerk/javascript#packages/backend`, `cloudflare/workers-sdk#packages/wrangler`,
`sendgrid/sendgrid-nodejs#packages/mail`). A Go module in a major-version folder (`hashicorp/go-tfe` v2,
`dropbox/dropbox-sdk-go-unofficial` v6, `jotform/jotform-api-go` v2) keeps `dir: ""`: the repository is the
surface, and `package.manifest` names the folder.

Telemetry capture libraries (Sentry, PostHog, Amplitude, Mixpanel, Segment analytics, New Relic telemetry)
are labeled `sdk`: their main job is sending events to the company's ingest API.

## Judgment calls (21)

The definitions do not settle these mechanically; each row also carries the reason in `judgment`.

| Row | Label | Why |
| --- | --- | --- |
| anthropics/anthropic-sdk-python, -typescript, -php, anthropic-cli | vendor-generated | Stainless artifacts (`.stats.yml`, `_stainless_helpers`, `@stainless-api/tsc-multi`). Anthropic owns Stainless since 2026-05-18, but the vendor list names Stainless |
| atlassian/atlassian-mcp-server, forcedotcom/mcp-hosted, intercom/intercom-mcp-server | mcp | public home or documentation of a hosted MCP server, no server code |
| atlassian/twg-cli | cli | public front door of a CLI whose source is internal |
| cloudinary/cloudinary_js | sdk, deprecated | legacy browser SDK; the README recommends the new package instead |
| Dwolla/dwolla-swagger-php | deprecated | the README recommends the newer dwolla-php for new projects (superseded) |
| getsentry/sentry-cli | deprecated | no longer under active development, a replacement named; still fixes bugs |
| mollie/mollie-api-node | deprecated | new features only in mollie-api-typescript; migrate by 2026-11-17 |
| forcedotcom/SalesforceMobileSDK-Android, sanity-io/sdk, Shopify/shopify-app-php, Shopify/shopify-app-python | other | SDKs or frameworks for building apps on the platform |
| livekit/client-sdk-js, pusher/pusher-js, pusher/pusher-websocket-java | other | realtime WebSocket or WebRTC clients, not HTTP API clients |
| SurveyMonkey/surveymonkey-android-sdk | other | in-app survey UI |
| openai/openai-ruby | first-party (generator castiron) | taken from the sibling SDKs; the Ruby client file has no header line |

Other rows labeled `other` without a judgment: Terraform providers, n8n and Vercel Chat SDK adapters, Discord's
interaction helpers and embedded app SDK, atlascode (a VS Code extension), supabase/sdk (tooling), the
BigQuery client fork, `elevenlabs/elevenlabs-go` (LICENSE and README only) and `GetResponse/api-sdk-php`
(an empty repository). G2-03 asks for 44 of 44 regrade sources found: one of them, `GetResponse/api-sdk-php`,
is an empty repository, so a correct run lists it as skipped, not as a surface.

## registry.json

300 rows: nuget 30, maven 41, packagist 44, rubygems 45, go 40, npm 55, pypi 45. NuGet reaches 30 only with
10 second packages of the same repositories (the inventory has 21 NuGet primaries); every other system has
more than 30. The named cases come first: the Brevo Maven case (`com.brevo:brevo`), 8 Maven packages the
regrade and corpus reports got wrong through `search.maven.org`, and the 4 wrong package picks, each with the
right name and the name the tool took (`@sendgrid/mail` and `sendgrid`, `newrelic-client-go/v2` and
`v2/tools`, `mixpanel-go/v2` and `openfeature`, `@llmindset/hf-mcp-server` and `hf-mcp`). The rest is drawn
per system by `sha256("org-registry-2026-11-18:<system>:<name>")` order. The file's `truth` block says which
field of which endpoint is the default version, the publish day and the stated repository. Truth values move
when a package ships: compare them with a snapshot taken on the same day as `readAt`.

## Tracing a row (for the 15 percent spot check)

Every inventory row keeps `repo`, `sha`, `dir`, and in `evidence` one link per label: the README or manifest
at the pinned sha for kind and language, the quoted README line, archived banner, owner page or generator
marker for provenance, and the registry endpoint read for the package (with the day it was read). Registry
rows keep the endpoint `url`, the human `page`, `status` and `readAt`.
