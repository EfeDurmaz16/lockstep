# MU3 declaration

Written before any agent sees the kit. Same derived-task rule, same grading key, same three-model spread as MU2.

## Kit

- Spec we do not own: httpbin (O0 winner). Local snapshot only. Not in git.
- Generator: `pnpm lockstep generate` offline. Kit at `/tmp/lockstep-httpbin`. Not committed.
- The agent is not told the family or the product name.

## Tasks

`deriveCompareTasks` on the full httpbin IR returned five rows. This run uses the first three, in that order.

| Kind | IR resource | Path | Ask (frozen) | Truth names |
| --- | --- | --- | --- | --- |
| read | anything | GET /anything/{anything} | Read one anything record. | `anything.get` |
| list-filter | cookies | GET /cookies/set | List cookies with a filter. | `cookiesSet.list` |
| create-read | anything | POST /anything then GET /anything/{anything} | Create a anything record then read it back. | `anything.create`, `anything.get` |

Truth names are the generated TypeScript nested methods for those operations. `GET /cookies/set` is what the derived-task rule selected for list-filter. That is declared here. It is not changed after a score.

## Agents and grade

Agents: opus, sol, grok. Each sees one client. Naming only. No HTTP.

Grade (same as MU2): a task completes when the guess list contains the mapped method, or `chosen` when guesses is empty. create-read needs both truth names somewhere in guesses or chosen.

Cursor key is not in this slice. `paginate` and `listAll` are wrong guesses if offered for these three tasks.
