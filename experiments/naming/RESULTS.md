# Name agreement with shipped SDKs

Run on 2026-11-17. "before" is `main` at `fa44b9b`. "after" is this branch with
the default policy (`names.nesting: flat`). "after-nested" is this branch with
`names.nesting: nested`. No overrides, no `names.verbs`, no per-API tuning in
any column.

## What is compared

For each API, the generated TypeScript call path of an operation
(`inboxes.threads.emails.reply`) against the call path the company's own SDK
uses for the same HTTP method and route.

| API | Spec | SDK names come from |
| --- | --- | --- |
| resend | `resend/resend-openapi` main, 142 operations | `resend` 6.38.1, read from the package |
| stripe | corpus snapshot `stripe.json` | `stripe` 22.5.0, read from the package |
| openai | corpus snapshot `openai.yaml` | `openai` 7.5.0 (Stainless), read from the package |
| anthropic | `experiments/benchmark/specs/anthropic.spec` | `@anthropic-ai/sdk` 0.120.0 (Stainless), read from the package |
| polar | corpus snapshot `polar.json` | `@polar-sh/sdk` 0.49.0 (Speakeasy), read from the package |
| twilio | corpus snapshot `twilio.json` (API v2010) | `twilio` 6.1.0, read from the package |
| github | corpus snapshot `github.json` | `@octokit/rest`: operationId `scope/name`, the rule octokit generates its methods by |
| slack | corpus snapshot `slack.json` | `@slack/web-api`: the Web API method name, which the SDK mirrors |

`extract-truth.mjs` reads the six packages as text and writes `truth/*.json`.
It runs nothing from them. GitHub and Slack are derived from the spec by the
rule each SDK publishes, so those two rows measure "does the engine read the
author's names back", not "does it guess a stranger's taste". Read them apart
from the other six.

"joined" is the number of operations that exist in both the parsed spec and
the SDK. Agreement is counted over joined operations only.

## Read this before quoting a number

- The "all" row is dominated by GitHub (1,217 of 2,526 joined operations),
  whose SDK names are the operationIds. Over the six SDKs read from packages
  (1,135 joined operations): word agreement 322 (28.4%) before, 569 (50.1%)
  after, 653 (57.5%) nested; exact agreement 244 (21.5%) before, 393 (34.6%)
  after, 646 (56.9%) nested.
- The audit target was Resend word agreement from 71% to 90%. That audit
  hand-confirmed 66 pairs. This run joins 123 pairs mechanically, so its
  baseline is lower (50.4%). Default policy reaches 58.5%. Nested reaches
  92.7%. The default does not meet the target; nested does.
- `main` drops 263 of Stripe's 621 operations at parse time (every `GET`,
  a known regression outside this change). Stripe is measured on the 358 that
  parse, 294 of them joined. Two rules here read "is there a GET on this
  route", so Stripe will move when the parser is fixed.
- Anthropic is 0 in every column. The SDK files everything under `beta.` and
  the spec does not say so. No naming rule can recover a word that is in
  neither the route nor the operationId; that takes an override.
- OpenAI is low for the same reason (`admin.`, `beta.` prefixes) plus
  `retrieve` for `get`. `names.verbs: { get: retrieve }` closes the second
  part; it is not applied here.
- Twilio's extractor resolves a child resource by its class name. Two classes
  share a name in a few places, so a handful of its 185 rows carry the wrong
  parent. They count against us.
- SDK versions are the ones already on this machine. They are 2 to 3 months
  old, except resend.

## Results

### Exact agreement

The generated TypeScript call path equals the SDK's, dot for dot: `inboxes.threads.emails.reply`.

| API | SDK compared | joined | before | after | after-nested |
| --- | --- | ---: | ---: | ---: | ---: |
| resend | resend 6.38.1 | 123 | 58/123 (47.2%) | 72/123 (58.5%) | 112/123 (91.1%) |
| stripe | stripe 22.5.0 | 294 | 81/294 (27.6%) | 129/294 (43.9%) | 227/294 (77.2%) |
| openai | openai 7.5.0 | 260 | 28/260 (10.8%) | 42/260 (16.2%) | 83/260 (31.9%) |
| anthropic | @anthropic-ai/sdk 0.120.0 | 98 | 0/98 (0.0%) | 0/98 (0.0%) | 0/98 (0.0%) |
| polar | @polar-sh/sdk 0.49.0 | 175 | 77/175 (44.0%) | 94/175 (53.7%) | 105/175 (60.0%) |
| twilio | twilio 6.1.0 | 185 | 0/185 (0.0%) | 56/185 (30.3%) | 119/185 (64.3%) |
| github | @octokit/rest | 1217 | 71/1217 (5.8%) | 1212/1217 (99.6%) | 1212/1217 (99.6%) |
| slack | @slack/web-api | 174 | 70/174 (40.2%) | 174/174 (100.0%) | 174/174 (100.0%) |
| **all** | | 2526 | 385/2526 (15.2%) | 1779/2526 (70.4%) | 2032/2526 (80.4%) |

### Word agreement

Same words in the same order once dots, case and separators are folded. This is the measure the earlier audits used.

| API | SDK compared | joined | before | after | after-nested |
| --- | --- | ---: | ---: | ---: | ---: |
| resend | resend 6.38.1 | 123 | 62/123 (50.4%) | 72/123 (58.5%) | 114/123 (92.7%) |
| stripe | stripe 22.5.0 | 294 | 129/294 (43.9%) | 246/294 (83.7%) | 230/294 (78.2%) |
| openai | openai 7.5.0 | 260 | 47/260 (18.1%) | 63/260 (24.2%) | 85/260 (32.7%) |
| anthropic | @anthropic-ai/sdk 0.120.0 | 98 | 0/98 (0.0%) | 0/98 (0.0%) | 0/98 (0.0%) |
| polar | @polar-sh/sdk 0.49.0 | 175 | 84/175 (48.0%) | 115/175 (65.7%) | 105/175 (60.0%) |
| twilio | twilio 6.1.0 | 185 | 0/185 (0.0%) | 73/185 (39.5%) | 119/185 (64.3%) |
| github | @octokit/rest | 1217 | 74/1217 (6.1%) | 1212/1217 (99.6%) | 1212/1217 (99.6%) |
| slack | @slack/web-api | 174 | 108/174 (62.1%) | 174/174 (100.0%) | 174/174 (100.0%) |
| **all** | | 2526 | 504/2526 (20.0%) | 1955/2526 (77.4%) | 2039/2526 (80.7%) |

### Fallback names

Emitted names that carry an underscore or are a bare HTTP verb, over every operation in the spec, joined or not.

| API | SDK compared | joined | before | after | after-nested |
| --- | --- | ---: | ---: | ---: | ---: |
| resend | resend 6.38.1 | 123 | 17 | 0 | 0 |
| stripe | stripe 22.5.0 | 294 | 19 | 0 | 0 |
| openai | openai 7.5.0 | 260 | 13 | 0 | 0 |
| anthropic | @anthropic-ai/sdk 0.120.0 | 98 | 4 | 0 | 0 |
| polar | @polar-sh/sdk 0.49.0 | 175 | 15 | 0 | 0 |
| twilio | twilio 6.1.0 | 185 | 0 | 0 | 0 |
| github | @octokit/rest | 1217 | 235 | 0 | 0 |
| slack | @slack/web-api | 174 | 7 | 0 | 0 |
| **all** | | 2526 | 310 | 0 | 0 |

### Remaining disagreements, after

| API | category | count | example (ours vs SDK) |
| --- | --- | ---: | --- |
| resend | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 45 | `automations.listRuns` vs `automations.runs.list` |
| resend | SDK is shorter: it drops a path segment or a tenant prefix we keep | 3 | `broadcasts.listRecipients` vs `broadcasts.recipients` |
| resend | different words: the SDK's name is not derivable from the route or the operationId | 2 | `emails.send` vs `emails.receiving.forwardPassthrough` |
| resend | SDK is longer: it adds words the route and operationId do not carry | 1 | `templates.create` vs `templates.performCreate` |
| stripe | verb vocabulary: same resource, the SDK prefers another word for the same verb | 18 | `accounts.delete` vs `accounts.del` |
| stripe | different words: the SDK's name is not derivable from the route or the operationId | 15 | `balanceSettings.create` vs `balanceSettings.update` |
| stripe | SDK is shorter: it drops a path segment or a tenant prefix we keep | 7 | `testHelpersIssuingCards.deliverShipping` vs `testHelpers.issuing.cards.deliverCard` |
| stripe | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 5 | `customers.createFundingInstruction` vs `customers.createFundingInstructions` |
| stripe | SDK is longer: it adds words the route and operationId do not carry | 3 | `customers.cashBalance` vs `customers.updateCashBalance` |
| openai | SDK is longer: it adds words the route and operationId do not carry | 99 | `organizationProjects.createServiceAccountApiKey` vs `admin.organization.projects.serviceAccounts.apiKeys.create` |
| openai | different words: the SDK's name is not derivable from the route or the operationId | 60 | `organizationAdminApiKeys.get` vs `admin.organization.adminApiKeys.retrieve` |
| openai | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 24 | `chatCompletions.listMessages` vs `chat.completions.messages.list` |
| openai | verb vocabulary: same resource, the SDK prefers another word for the same verb | 7 | `chatCompletions.get` vs `chat.completions.retrieve` |
| openai | SDK is shorter: it drops a path segment or a tenant prefix we keep | 4 | `files.downloadContent` vs `files.content` |
| openai | resource grouping: same method, the SDK files it under another resource | 3 | `organizationAdminApiKeys.list` vs `admin.organization.adminApiKeys.list` |
| anthropic | SDK is longer: it adds words the route and operationId do not carry | 75 | `environments.ackWork` vs `beta.environments.work.ack` |
| anthropic | different words: the SDK's name is not derivable from the route or the operationId | 22 | `agents.get` vs `beta.agents.retrieve` |
| anthropic | resource grouping: same method, the SDK files it under another resource | 1 | `complete.create` vs `completions.create` |
| polar | different words: the SDK's name is not derivable from the route or the operationId | 25 | `customerPortalSeats.list` vs `customerPortal.seats.listSeats` |
| polar | SDK is shorter: it drops a path segment or a tenant prefix we keep | 18 | `benefits.listGrants` vs `benefits.grants` |
| polar | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 9 | `checkouts.getClient` vs `checkouts.clientGet` |
| polar | SDK is longer: it adds words the route and operationId do not carry | 6 | `customerPortalSeats.resend` vs `customerPortal.seats.resendInvitation` |
| polar | resource grouping: same method, the SDK files it under another resource | 2 | `customerPortalMeters.list` vs `customerPortal.customerMeters.list` |
| twilio | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 57 | `recordings.fetchAddOnResult` vs `recordings.addOnResults.fetch` |
| twilio | different words: the SDK's name is not derivable from the route or the operationId | 19 | `recordings.deleteAddOnResult` vs `recordings.addOnResults.remove` |
| twilio | SDK is shorter: it drops a path segment or a tenant prefix we keep | 16 | `calls.fetchNotification` vs `notifications.fetch` |
| twilio | verb vocabulary: same resource, the SDK prefers another word for the same verb | 15 | `addresses.delete` vs `addresses.remove` |
| twilio | SDK is longer: it adds words the route and operationId do not carry | 4 | `messages.feedback` vs `messages.feedback.create` |
| twilio | resource grouping: same method, the SDK files it under another resource | 1 | `outgoingCallerIds.create` vs `validationRequests.create` |
| github | SDK is longer: it adds words the route and operationId do not carry | 5 | `classroom.getAssignment` vs `classroom.getAnAssignment` |

### Remaining disagreements, after-nested

| API | category | count | example (ours vs SDK) |
| --- | --- | ---: | --- |
| resend | SDK is shorter: it drops a path segment or a tenant prefix we keep | 3 | `broadcasts.recipients.list` vs `broadcasts.recipients` |
| resend | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 3 | `domains.claim.create` vs `domains.claims.create` |
| resend | different words: the SDK's name is not derivable from the route or the operationId | 2 | `emails.send` vs `emails.receiving.forwardPassthrough` |
| resend | SDK is longer: it adds words the route and operationId do not carry | 1 | `templates.create` vs `templates.performCreate` |
| stripe | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 21 | `customers.balanceTransactions.create` vs `customers.createBalanceTransaction` |
| stripe | verb vocabulary: same resource, the SDK prefers another word for the same verb | 18 | `accounts.delete` vs `accounts.del` |
| stripe | different words: the SDK's name is not derivable from the route or the operationId | 15 | `balanceSettings.create` vs `balanceSettings.update` |
| stripe | SDK is shorter: it drops a path segment or a tenant prefix we keep | 7 | `testHelpers.issuing.cards.shipping.deliver` vs `testHelpers.issuing.cards.deliverCard` |
| stripe | SDK is longer: it adds words the route and operationId do not carry | 3 | `customers.cashBalance` vs `customers.updateCashBalance` |
| openai | SDK is longer: it adds words the route and operationId do not carry | 99 | `organization.projects.serviceAccounts.apiKeys.create` vs `admin.organization.projects.serviceAccounts.apiKeys.create` |
| openai | different words: the SDK's name is not derivable from the route or the operationId | 49 | `organization.adminApiKeys.get` vs `admin.organization.adminApiKeys.retrieve` |
| openai | verb vocabulary: same resource, the SDK prefers another word for the same verb | 14 | `chat.completions.get` vs `chat.completions.retrieve` |
| openai | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 6 | `containers.files.retrieveContent` vs `containers.files.content.retrieve` |
| openai | SDK is shorter: it drops a path segment or a tenant prefix we keep | 4 | `files.downloadContent` vs `files.content` |
| openai | resource grouping: same method, the SDK files it under another resource | 3 | `organization.adminApiKeys.list` vs `admin.organization.adminApiKeys.list` |
| anthropic | SDK is longer: it adds words the route and operationId do not carry | 75 | `environments.work.ack` vs `beta.environments.work.ack` |
| anthropic | different words: the SDK's name is not derivable from the route or the operationId | 22 | `agents.get` vs `beta.agents.retrieve` |
| anthropic | resource grouping: same method, the SDK files it under another resource | 1 | `complete.create` vs `completions.create` |
| polar | different words: the SDK's name is not derivable from the route or the operationId | 21 | `customerPortal.seats.list` vs `customerPortal.seats.listSeats` |
| polar | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 19 | `checkouts.getClient` vs `checkouts.clientGet` |
| polar | SDK is shorter: it drops a path segment or a tenant prefix we keep | 18 | `benefits.grants.list` vs `benefits.grants` |
| polar | resource grouping: same method, the SDK files it under another resource | 6 | `customerPortal.meters.list` vs `customerPortal.customerMeters.list` |
| polar | SDK is longer: it adds words the route and operationId do not carry | 6 | `customerPortal.seats.resend` vs `customerPortal.seats.resendInvitation` |
| twilio | verb vocabulary: same resource, the SDK prefers another word for the same verb | 25 | `recordings.addOnResults.delete` vs `recordings.addOnResults.remove` |
| twilio | SDK is shorter: it drops a path segment or a tenant prefix we keep | 16 | `calls.notifications.fetch` vs `notifications.fetch` |
| twilio | word order: same words, sub-resource is a method here and a namespace there (or the reverse) | 14 | `usage.records.listAllTime` vs `usage.records.allTime.list` |
| twilio | different words: the SDK's name is not derivable from the route or the operationId | 6 | `calls.recordings.delete` vs `recordings.remove` |
| twilio | SDK is longer: it adds words the route and operationId do not carry | 4 | `messages.feedback` vs `messages.feedback.create` |
| twilio | resource grouping: same method, the SDK files it under another resource | 1 | `outgoingCallerIds.create` vs `validationRequests.create` |
| github | SDK is longer: it adds words the route and operationId do not carry | 5 | `classroom.getAssignment` vs `classroom.getAnAssignment` |


## Reproduce

```sh
pnpm build
# SDK names, from installed packages (text only, nothing is executed)
node experiments/naming/extract-truth.mjs --packages <dir with node_modules of the six SDKs>
# before: a build of main
node experiments/naming/benchmark.mjs --specs <spec dir> --dist <main checkout>/dist --label before
node experiments/naming/benchmark.mjs --specs <spec dir> --label after
node experiments/naming/benchmark.mjs --specs <spec dir> --label after-nested --nesting nested
node experiments/naming/benchmark.mjs --table
```

`<spec dir>` needs `resend.yaml stripe.json openai.yaml anthropic.spec polar.json
twilio.json github.json slack.json`. The specs are not committed: they are
large and they are other companies' files. `results/*.json` holds the counts
and every disagreement with its category.

### Where the specs came from, and the two rows a checkout cannot rerun

- **resend.** The tables above use `resend.yaml` from `resend/resend-openapi`
  at commit `0b2a456ec468f07eb2e6fac73f0a76fb5463823c` (main on 2026-11-17,
  142 operations). The corpus snapshot `experiments/corpus/snapshots/resend.yaml`
  is older: 99 operations parse, 88 join. On the snapshot, word agreement is
  51/88 (58.0%) before, 64/88 (72.7%) after and 82/88 (93.2%) nested. Read the
  snapshot number beside the table's 72/123 (58.5%): the flat default is
  below the audit's 90% target on both, nested is above it on both.
- **anthropic.** `experiments/benchmark/specs/anthropic.spec` is a local,
  ignored file (98 operations) whose source was not recorded. The row is 0 in
  every column for the reason given above, so no conclusion rests on it.
- The other six rows use the corpus snapshots, which `pnpm corpus:fetch`
  restores.

### Review fixes after these tables

`results/*.json` were written before the review fixes on this branch. Rerun
on the corpus snapshots with the final tree, only three cells move: OpenAI
word agreement flat 63 to 62 and nested 85 to 84 (`videos.remix` is now
`videos.createRemix`, because the author wrote `CreateVideoRemix`), and Twilio
nested 119 to 122 (`calls.siprec.create`, `calls.siprec.update`,
`incomingPhoneNumbers.assignedAddOns.remove`; `messages.createFeedback` folds
its one-off leaf and still differs from the SDK's `messages.feedback.create`). Fallback names stay 0, now
counted from the engine's `collision.fallback` tag as well as by spelling.
