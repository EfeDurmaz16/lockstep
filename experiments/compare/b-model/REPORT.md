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

The one miss is opus on Client B, cursor: `customers.listAll` instead of `customers.list`. `listAll` is a generated helper on the same list operation. The task asks for the next page, which is `list` plus the cursor param.

## Per-task guesses (lockstep, Client B)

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
