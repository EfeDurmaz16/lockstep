# Manual work in a Lockstep audit

Record what a human still does. Classify each step. Do not guess the future product from this list. Update it after each real customer.

| Step | Who | Class | Notes |
| --- | --- | --- | --- |
| Find a buyer and a sandbox owner | human | keep human | Polar first. No spray. |
| Get sandbox credentials | human | keep human | They mint the token. We never ask for production. |
| Store the token | human | automate later | Env var `LOCKSTEP_TOKEN`. Never commit. Redaction is automatic on write. |
| Point `lockstep.yaml` at spec, base URL, adapters | human | keep human | Customer should not learn Lockstep internals. We fill this. |
| Write adapters for official SDKs | human | review draft | `lockstep adapt` drafts from a sandbox install. A human reviews before audit. |
| Patch a lying customer spec | human | keep human | `overlay` in lockstep.yaml fixes auth, servers, operationIds, and local `$ref` maps. Remote `$ref` URLs stay refused. |
| Types-only compare | machine | automate immediately | `pnpm bench lab types` vs a GET URL. The published client is not executed. |
| `lockstep propose` candidate scenarios | machine | automate immediately | Done. IR → ranked YAML with `TODO_*`. |
| `lockstep diff` two specs | machine | automate immediately | Done. Semantic IR diff + surface hit list. Humans still judge whether a breaking change is intended. |
| Replace `TODO_*` with real ids and bodies | human | keep human | Machine cannot know their fixture data. |
| Drop or fence delete steps | human | keep human | Destructive. Default proposed, not auto-run. |
| Run live HTTP + published clients | machine | automate immediately | `lockstep audit --config` |
| Redact secrets in traces and reports | machine | automate immediately | Done. Auth headers, token keys, known secret values. |
| Decide if a mismatch matters | human | keep human | Machine finds. Human judges relevance. |
| Approve severity | human | keep human | Start from the severity of each code in `src/judge/codes.ts` (`lockstep explain <code>`). Customer can override. |
| Write the executive story | human | automate later | Folder is generated. Tone still needs a pass. |
| Customer review of findings | human | keep human | Record scores in `experiments/sales/finding-quality.md`. |
| Leave `ci/lockstep.yml` | machine | automate immediately | They opt in. We do not require CI adoption. |
| Write the kit folder from a cold spec | machine | automate immediately | `lockstep generate`. Surfaces, project file, leftover CI, README that says how to regenerate. |
| Follow the README to regenerate | machine | automate immediately | Same command from the kit folder. Human still reviews the diff. |
| Harbor screen-share HTML | machine | automate immediately | `lockstep audit --demo`. Harbor is not a customer. |
| Publish a case study | human | keep human | Only with permission. |

## Automate immediately

- Secret redaction on every written artifact
- IR scenario proposal
- Published-client compare against HTTP
- Reproduction script that uses env tokens

## Automate later

- Official SDK adapters that skip human review
- npm / PyPI install into the project tree
- Executive copy that a buyer can send unchanged
- Time-to-finding that includes calendar days of access chase

## Keep human

- Permission to use the sandbox
- Fixture ids and business workflows
- Severity that a buyer will act on
- Whether they would pay $5k or $22k
- Whether a panel loss or an M3C miss is acceptable for their API
- Case study permission

## Time to finding

Machine clock: `report.json` → `timeToFirstFindingMs`.

Customer clock: `experiments/sales/metrics.md` → setup started → first finding they care about.

If the machine clock is minutes and the customer clock is days, the product problem is access, not the harness.
