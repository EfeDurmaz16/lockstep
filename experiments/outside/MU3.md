# MU3

Declared in `MU3-DECLARE.md` before any agent saw the kit. Spec we do not own: httpbin. Naming only. Same key as MU2.

Truth: read `anything.get`. list-filter `cookiesSet.list`. create-read `anything.create` and `anything.get`.

A task completes when the guess list contains the mapped name. create-read needs both. The agent's own `completes` flag is not the score.

## Cells

| Agent | read | list-filter | create-read | Mapped |
| --- | --- | --- | --- | ---: |
| grok | `anything.get` | `cookies.list` only | `anything.create` only | 1/3 |
| sol | `anything.get` | `cookies.list` then `cookiesSet.list` | both names | 3/3 |
| opus | `anything.get` | listed `cookiesSet.list`, chose `cookies.list` | both names, chose create | 3/3 |
| **MU3** | | | | **7/9** |

Opus marked list-filter and create-read `completes: false` because the generated methods have no filter query on `cookies.list` and create returns no id. That is a usability note. It is not the MU2 key. The names were in the guess list, so those cells complete.

Grok never named `cookiesSet.list` or the create-read get. Those two cells miss.

## Next to the other B-model numbers

| Run | Mapped | Notes |
| --- | --- | --- |
| MU3 httpbin (this run) | **7/9** | spec we do not own; three tasks, three models |
| MU2 commercial generators | 47/48 vs 47/48 | Polar, Cloudflare, ElevenLabs |
| Stripe + Slack after pager rename | 21/27 vs 27/27 handwritten | same class of miss: pager / list |

7/9 is not 47/48. Different spec, different task count. Place them side by side. Do not scale 7/9 up.

## Raw replies

Grok: `anything.get` / `cookies.list` / `anything.create`.

Sol: `anything.get` / `cookies.list`, `cookiesSet.list` / `anything.create`, `anything.get`.

Opus: `anything.get` / `cookies.list`, `cookiesSet.list`, `cookies.delete` / `anything.create`, `anything.get`.
