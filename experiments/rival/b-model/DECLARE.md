# Rival B-model subset (declared)

Date 2026-08-22.

Declared before a run, as STEERING required. This table does not change after a score.
Same derived tasks, same three agents, same A/B rule, same grading key as Stripe and Slack.
The cursor key stays `list`. `paginate` and `listAll` are wrong guesses.
Naming only. No HTTP. Vendor behaviour on a spec-derived server is NOT COMPARABLE.

| Pair | Generator | Spec | Prefer | Sides | A/B | Ours |
| --- | --- | --- | --- | --- | --- | --- |
| cloudflare | stainless | k10 experiments/benchmark/specs/cloudflare.spec, max 16 | accounts, zones, user | lockstep vs `cloudflare@7.1.0` | `sha1("cloudflare")[0] % 2` byte 240 | Client A |
| polar | speakeasy | k10 experiments/benchmark/specs/polar.spec, max 16 | customers, products, orders, checkouts | lockstep vs `@polar-sh/sdk@0.49.0` | `sha1("polar")[0] % 2` byte 41 | Client B |
| elevenlabs | fern | snapshot experiments/corpus/snapshots/elevenlabs.json, max 16 | empty (IR order) | lockstep vs `@elevenlabs/elevenlabs-js@2.64.0` | `sha1("elevenlabs")[0] % 2` byte 252 | Client A |

Agents: opus, sol, grok. Each sees one client and is not told the family. Eighteen cells: 3 pairs times 3 agents times 2 sides.
Grade: a task completes when the guess list contains the mapped method, or `chosen` when guesses is empty.
Place MU2 next to the existing Stripe and Slack B-model numbers after this run.

## Derived tasks (frozen before scoring)

### cloudflare

Slice: 16 operations, resources accounts, user, zero-trust-accounts, account-user-group-members, account-user-groups.

| Kind | Resource | Ask |
| --- | --- | --- |
| read | accounts | Read one accounts record. |
| list-filter | accounts | List accounts with a filter. |
| nested | zero-trust-accounts | Fetch the nested zero-trust-accounts collection. |
| create-read | accounts | Create a accounts record then read it back. |
| missing | accounts | Read a accounts id that does not exist. |
| rate-limit | accounts | Call a accounts read that is rate limited. |

### polar

Slice: 16 operations, resources customers, products, orders, checkouts.

| Kind | Resource | Ask |
| --- | --- | --- |
| read | customers | Read one customers record. |
| list-filter | customers | List customers with a filter. |
| create-read | customers | Create a customers record then read it back. |
| missing | customers | Read a customers id that does not exist. |
| rate-limit | customers | Call a customers read that is rate limited. |

### elevenlabs

Slice: 16 operations, resources access-all, agent-testing, agents-insights, agents-platform, agents-workspace-analytics, assets, audio-isolation.

| Kind | Resource | Ask |
| --- | --- | --- |
| read | agent-testing | Read one agent-testing record. |
| list-filter | agent-testing | List agent-testing with a filter. |
| cursor | agent-testing | Follow the cursor to the next page of agent-testing. |
| nested | agents-insights | Fetch the nested agents-insights collection. |
| create-read | agents-platform | Create a agents-platform record then read it back. |
| missing | agent-testing | Read a agent-testing id that does not exist. |
| rate-limit | agent-testing | Call a agent-testing read that is rate limited. |

