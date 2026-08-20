# Campaign

Autonomous run. Law: `AGENTS.md`, `DECISIONS.md`, `docs/why-these-decisions.md`.

## Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| M1 | detection full% / partial% (first 70 of `experiments/research/incidents.json`) | 14 / 31 | 16 / 31 | 40 full |
| M2 | cold-api minutes, `lockstep init` to audit folder, no hand-written adapter | unmeasured | unmeasured | <30 |
| M3 | lab parsed / ts_compile / grouping_good on 98 | 96 / 96 / 96 | 96 / 96 / 96 | no regress |
| M4 | `pnpm check` | green | green | green |

M1 is the 70-case headline (10 yes = 14%, 22 partial = 31%). Not the 100-row union. Every new full point names an incident id and a runnable repro.

M3 grouping_good is parsed APIs with `grouping === "good"` (96). Do not count empty parses.

## Gates

| Gate | Status | Exit |
| --- | --- | --- |
| G1 discriminator | closed | IR models oneOf+discriminator; TS unions and Python Literals typed; 25/27 disc specs score 4; wd-069 full |
| G2 customer-spec intake | open | overlay in lockstep.yaml; n8n and Mailchimp parse and compile; remote URLs refused |
| G3 types-only lies | open | 3 types-only incidents miss to full; M1 recomputed |
| G4 adapter draft | open | `lockstep adapt` drafts Polar TS and Jikan Python; audit output identical; registry file |
| G5 patrol | open | two dated `experiments/patrol/` runs and a new-vs-known diff |
| G6 ci proof | open | real `lockstep audit` workflow run; `docs/ci.md` links output |
| G7 mcp bakeoff | open | Harbor code-mode MCP completes 20 tasks; tool count unchanged |
| G8 demo artifact | open | `lockstep audit --demo` HTML from one command; sow matches code |
| G9 sweep | open | docs match post-campaign knobs; tarball install reaches `check` green |

## BLOCKED

(none)

## Attempt

G2: overlay in lockstep.yaml plus local split `$ref` trees so n8n and Mailchimp parse and compile. Remote URLs stay refused. Should move M3 parsed 96→98.

## Work log

- start: created this file. M1 14/31. M3 96/96/96. G1 open.
- G1: modeled oneOf+discriminator. parser_good 68→93. wd-069 no→yes. M1 14/31→16/31. M3 96/96/96. 115 tests. Commits pending in this cycle.
