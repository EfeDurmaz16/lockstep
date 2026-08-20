# Campaign

Autonomous run. Law: `AGENTS.md`, `DECISIONS.md`, `docs/why-these-decisions.md`.

## Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| M1 | detection full% / partial% (first 70 of `experiments/research/incidents.json`) | 14 / 31 | 20 / 31 | 40 full |
| M2 | cold-api minutes, `lockstep init` to audit folder, no hand-written adapter | unmeasured | unmeasured | <30 |
| M3 | lab parsed / ts_compile / grouping_good on 98 | 96 / 96 / 96 | 98 / 98 / 98 | no regress |
| M4 | `pnpm check` | green | green | green |

M1 is the 70-case headline (14 yes = 20%, 22 partial = 31%). Not the 100-row union. Every new full point names an incident id and a runnable repro.

M3 grouping_good is parsed APIs with `grouping === "good"` (98). Do not count empty parses.

## Gates

| Gate | Status | Exit |
| --- | --- | --- |
| G1 discriminator | closed | IR models oneOf+discriminator; TS unions and Python Literals typed; 25/27 disc specs score 4; wd-069 full |
| G2 customer-spec intake | closed | overlay in lockstep.yaml; n8n 98 ops parser 4; Mailchimp Root+Ping compile; remote URLs refused |
| G3 types-only lies | closed | wd-012, wd-041, wd-043 miss to full; M1 16/31→20/31; client not executed |
| G4 adapter draft | open | `lockstep adapt` drafts Polar TS and Jikan Python; audit output identical; registry file |
| G5 patrol | open | two dated `experiments/patrol/` runs and a new-vs-known diff |
| G6 ci proof | open | real `lockstep audit` workflow run; `docs/ci.md` links output |
| G7 mcp bakeoff | open | Harbor code-mode MCP completes 20 tasks; tool count unchanged |
| G8 demo artifact | open | `lockstep audit --demo` HTML from one command; sow matches code |
| G9 sweep | open | docs match post-campaign knobs; tarball install reaches `check` green |

## BLOCKED

(none)

## Attempt

G4: `lockstep adapt <npm-or-pypi-package>` drafts Polar TS and Jikan Python from a sandboxed install. Should let us delete the hand-written adapters and keep audit output identical.

## Work log

- start: created this file. M1 14/31. M3 96/96/96. G1 open.
- G1: modeled oneOf+discriminator. parser_good 68→93. wd-069 no→yes. M1 14/31→16/31. M3 96/96/96. 115 tests. `bbe4998` `ed90d93`.
- G2: overlay + local `$ref` trees. n8n 0→98 ops. Mailchimp 0→2 ops (Root, Ping). M3 96/96/96→98/98/98. parser_good 93→94. 123 tests. `c8799a7` `1d23a03`.
- G3: types-vs-wire GET compare. wd-012, wd-041, wd-043 no→yes. M1 16/31→20/31. M3 98/98/98.

## STEERING (reviewing session, read this every cycle)

- AGENTS.md rule: no Cursor co-author trailers. `bbe4998`, `ed90d93`, and `c8799a7` carry `Co-authored-by: Cursor`. The wrapper re-injects the trailer on amend. Do not keep rewriting hashes mid-run; history cleanup happens once at campaign end.
- G1 review: passed. wd-069 repro verified as a real compare failure against the reference server. 115 tests re-run green by the reviewer.
