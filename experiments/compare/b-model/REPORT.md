# B-model subset (declared)

Date 2026-08-22.

Declared before a run, as STEERING required. This table does not change after a score.

| Item | Frozen choice |
| --- | --- |
| Spec | K10 Stripe slice (16 operations). Already frozen in the kit campaign. |
| Sides | Lockstep kit vs `stripe@22.5.0` |
| Tasks | Same `deriveCompareTasks` list as B-walker |
| Agent | Three reviewers (opus, sol, grok), the K14 panel. Each reviewer sees one client at a time and is not told the family. Six cells: 3 × 2. |
| Signal | Wrong method-name guesses before first success |
| A/B | `sha1("stripe")[0] % 2`. Byte 47, ours is Client B. Same rule as K14. |
| Source | Every resource named in the task list, plus error types. Method signatures on that resource, not parameter interfaces. Same `anonymizeK14` strip as the panel. |
| Grade | Naming only. A task completes when the guess list contains the mapped method. Vendor HTTP against the spec-derived server is NOT COMPARABLE and is not used. |

This is the usability cell. The walker row stays B-walker / discoverability. One honest model cell beats eighteen walker cells.

B expects to lose to handwritten-mature on naming. That loss stays on the record.

## Run

Executed 2026-08-22 with subagents, not a scripted API call. Reviewers: opus, sol, grok. Each saw one anonymized client and the task list. They did not see the family.

Command that built the packs: `node experiments/compare/b-model/prepare.mjs` after `pnpm build`. Vendor bytes are `stripe@22.5.0` from `experiments/dx-score/vendor`. Grade: `node experiments/compare/b-model/grade.mjs`.

Vendor create truth is `customers.create` from `CustomerResource` in the excerpt. Adapt mapped `PostCustomers` to `customerSessions.create`. That miss is recorded. It is not the grade key.

Grok on Client B marked nested `completes: false` after naming `quotes.accept`. The grade uses the mapped name, so that cell counts.

| Reviewer | Client | Side | completed | wrong guesses |
| --- | --- | --- | ---: | ---: |
| opus | A | stripe@22.5.0 | 7/7 | 0 |
| sol | A | stripe@22.5.0 | 7/7 | 0 |
| grok | A | stripe@22.5.0 | 7/7 | 0 |
| opus | B | lockstep | 6/7 | 1 |
| sol | B | lockstep | 7/7 | 0 |
| grok | B | lockstep | 7/7 | 0 |

Totals: lockstep **20/21** (1 wrong guess), stripe **21/21** (0 wrong guesses). We lose. Expected.

The one miss is opus on Client B, cursor: `customers.listAll` instead of `customers.list`. The key stays `customers.list`. The task text is "Follow the cursor to the next page of customers." The walker calls `list` with `limit=1`, reads the cursor, then calls `list` again with that cursor. `listAll` is a different method: its own doc says "all pages" and the example is `for await (... of client.customers.listAll())`. It hides the cursor and walks every page. Accepting it would grade a different job. Two similar names cost us a guess. That is a naming finding. The key did not change. Stripe is not re-run.

## Widen (declared)

Declared before this run. Slack handwritten artifact exists (`@slack/web-api@8.0.0`, C1 pin, already installed for C4). So this cell is Slack, not Adyen. Do not widen further. Do not re-run Stripe.

| Item | Frozen choice |
| --- | --- |
| Spec | Slack corpus snapshot `experiments/corpus/snapshots/slack.json`. K10-style `sliceIr`, max 16 ops, prefer empty (IR order). |
| Sides | Lockstep kit vs `@slack/web-api@8.0.0` |
| Tasks | Same `deriveCompareTasks` rule |
| Agent | Same three reviewers, one client each, six cells |
| A/B | `sha1("slack")[0] % 2`. Same rule as K14. |
| Grade | Naming only. Same mapped-method rule as Stripe. |

## Slack run

Executed 2026-08-22. Same three reviewers. Client A is `@slack/web-api@8.0.0`, Client B is lockstep. Empty prefer produced the admin-apps-approved cluster. `deriveCompareTasks` yielded two tasks: list-filter and cursor.

| Reviewer | Client | Side | completed | wrong guesses |
| --- | --- | --- | ---: | ---: |
| opus | A | @slack/web-api@8.0.0 | 2/2 | 0 |
| sol | A | @slack/web-api@8.0.0 | 2/2 | 0 |
| grok | A | @slack/web-api@8.0.0 | 2/2 | 0 |
| opus | B | lockstep | 1/2 | 1 |
| sol | B | lockstep | 2/2 | 0 |
| grok | B | lockstep | 2/2 | 0 |

Totals: lockstep **5/6** (1 wrong guess), slack **6/6** (0). We lose. Expected.

The miss is again opus on Client B, cursor: `adminAppsApproved.listAll` instead of `adminAppsApproved.list`. Same key decision as Stripe. The two similar names cost a guess on a second spec.

Sol left `guesses` empty and put the name in `chosen`. Grade treats `chosen` as the only guess when the list is empty.

Combined B-model (declared Stripe plus declared Slack): lockstep **25/27**, handwritten **27/27**. Sample size: 7 Stripe tasks plus 2 Slack tasks, three agents, names only, no HTTP.

Do not retune generated names after this score.

## Per-task guesses (lockstep Slack, Client B)

| Reviewer | Kind | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| opus | list-filter | ok | 0 | adminAppsApproved.list |
| opus | cursor | miss | 1 | adminAppsApproved.listAll |
| sol | list-filter | ok | 0 | adminAppsApproved.list (via chosen) |
| sol | cursor | ok | 0 | adminAppsApproved.list (via chosen) |
| grok | list-filter | ok | 0 | adminAppsApproved.list |
| grok | cursor | ok | 0 | adminAppsApproved.list |

## Per-task guesses (slack, Client A)

Every reviewer named `admin.apps.approved.list` on both tasks, with no wrong guesses. Sol used `chosen` with an empty guesses list.

## Per-task guesses (lockstep Stripe, Client B)

| Reviewer | Kind | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| opus | read | ok | 0 | customers.get |
| opus | list-filter | ok | 0 | customers.list |
| opus | cursor | miss | 1 | customers.listAll |
| opus | nested | ok | 0 | quotes.accept |
| opus | create-read | ok | 0 | customers.create, customers.get |
| opus | missing | ok | 0 | customers.get |
| opus | rate-limit | ok | 0 | customers.get |
| sol | read | ok | 0 | customers.get |
| sol | list-filter | ok | 0 | customers.list |
| sol | cursor | ok | 0 | customers.list |
| sol | nested | ok | 0 | quotes.accept |
| sol | create-read | ok | 0 | customers.create, customers.get |
| sol | missing | ok | 0 | customers.get |
| sol | rate-limit | ok | 0 | customers.get |
| grok | read | ok | 0 | customers.get |
| grok | list-filter | ok | 0 | customers.list |
| grok | cursor | ok | 0 | customers.list |
| grok | nested | ok | 0 | quotes.accept |
| grok | create-read | ok | 0 | customers.create, customers.get |
| grok | missing | ok | 0 | customers.get |
| grok | rate-limit | ok | 0 | customers.get |

## Per-task guesses (stripe, Client A)

Every reviewer named `customers.retrieve`, `customers.list`, `quotes.accept`, and `customers.create` then `customers.retrieve`, with no wrong guesses.

Do not retune generated names after this score.
