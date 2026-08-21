Run the LOCKSTEP COMPARISON CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, docs/dx-spec.md, docs/semantic-spec.md, and
CAMPAIGN.md including every STEERING line, before your first action. All of it
still binds.

════════════════════════════════════════════════════════
WHY THIS CAMPAIGN
════════════════════════════════════════════════════════
We have been measuring one axis against one opponent: a blind aesthetic panel on
a 30-line excerpt against mature handwritten SDKs. Two campaigns of real work
moved the rubric from 53 to 85.8 and Stripe naming agreement from 0 to 19.5
percent while that panel stayed at 2 or 3 of 13. The panel is not wrong, it is
narrow: a 30-line excerpt hides coverage, freshness, proof, and behaviour, and
shows only local texture, which is the one axis handcraft always wins.

It is also the wrong opponent for the buyer. A company choosing Lockstep is not
choosing between us and Stripe's SDK. They are choosing between us, the free
generator output, and nothing at all.

This campaign builds an honest scorecard: several opponents, several instruments,
every result reported including the ones we lose.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- The opponent list and the instrument list are FROZEN in C1 and C2, before any
  result is seen. Nothing is added or dropped afterwards to improve the picture.
- Include instruments where we expect to LOSE. A scorecard made only of axes we
  win is marketing, not measurement. If every axis favours us, the instrument
  list is wrong.
- Mechanical selection everywhere: excerpts, tasks, specs, and samples are chosen
  by a stated rule and recorded, never curated after a look.
- Live third-party APIs: GET only, bounded, token from the environment.
  Everything that needs writes runs against a reference server built from the
  same spec, and is labeled that way.
- Never modify an opponent's artifact to make it lose. If an opponent needs
  configuration to be fair (a generator flag, a version pin), use its documented
  defaults and record the exact command.
- pnpm check green before every commit, conventional single-sentence commits, no
  em dashes in repo text.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

C1. THE OPPONENT MATRIX, FROZEN
    Six opponent families. For each, state how the artifact is obtained and pin
    the exact version or command.
      1. Free generator baseline: openapi-generator typescript-fetch and python,
         documented defaults, same spec as ours.
      2. Other commercial generators, already installed: Speakeasy output
         (Polar), Stainless output (OpenAI, Cloudflare, Anthropic), Kiota output
         (DigitalOcean).
      3. Handwritten, mature: Stripe, Slack, Twilio, Octokit.
      4. Handwritten, small team: Resend, Clerk, Plaid, Adyen.
      5. No SDK at all: raw fetch and raw requests written against the same spec,
         the honest floor.
      6. Lockstep, current.
    Exit: `docs/compare-spec.md` lists every opponent, its artifact, its version,
    and the command that produced or installed it.

C2. THE INSTRUMENT LIST, FROZEN BEFORE ANY RUN
    Write every instrument, what it measures, how it is computed, and which
    opponents we EXPECT to beat us on it. That expectation is recorded before the
    run so nobody can claim afterwards that a loss was anticipated.
      A. Blind aesthetic panel. Existing rules, 30 lines resource plus 30 lines
         error, three reviewers of different models, the handwritten question.
         Expect to lose to family 3.
      B. Task completion head to head. An agent gets one SDK and N tasks derived
         from the spec, against a reference server. Measure completed over
         attempted, wrong method-name guesses before the first success, and how
         often it had to read the source to proceed. This is the usability
         question the panel cannot answer.
      C. Cold start. Tokens and wall-clock from an empty context to the first
         successful call, given only the package and its docs.
      D. Coverage. Operations exposed over operations in the spec. We already
         measure this in adapt.
      E. Freshness. For each vendor, compare their public API changelog dates
         against their SDK release history from the registry, and compute the
         median lag. Ours is the time to regenerate. Public data only.
      F. Proof. Run the four claims against every opponent client where the
         machinery allows. Nobody else ships this, so report it as present or
         absent, not as a score they failed.
      G. Type truth. Compare each client's declared types to observed wire shapes
         with the existing types-only detector.
      H. Failure quality. Provoke 401, 404, 409, 429, and a timeout against the
         reference server. Record what the caller receives: a typed error, a
         status, a request id, a retry hint, or a raw throw.
      I. Weight. Install size, dependency count, cold install time.
      J. Scale behaviour. Repeat B and D on a 3000-operation spec (Cloudflare)
         and on a 12-operation spec, and report whether the ranking changes.
    Exit: `docs/compare-spec.md` carries all ten with their expected losers.

C3. TASK HEAD TO HEAD (instrument B, the most important one)
    Derive tasks from the IR, not by hand: read one record, list with a filter,
    follow a cursor, fetch a nested resource, create then read back, handle a
    missing record, handle a rate limit. Same tasks for every opponent on the
    same spec. The agent sees one SDK at a time and never learns which is which.
    Exit: B measured for every opponent family on at least three specs, with
    per-task detail and the wrong-guess counts, not just a pass rate.

C4. THE MECHANICAL AXES
    Run D, F, G, H, I. These need no judgement and should be fully automated.
    Exit: a table per axis covering every opponent, reproducible by one command.

C5. FRESHNESS (instrument E)
    This is where a generated kit structurally wins and it has never been
    measured. For each vendor with a public changelog and a public release
    history, compute the median days between an API change and the SDK release
    that exposes it. State the method and its limits plainly: changelog entries
    are not always mappable to SDK releases, and the sample is what it is.
    Exit: a dated table with the method written down, including vendors where the
    data does not support a number.

C6. THE PANEL, PER OPPONENT
    Re-run the existing blind panel but now against families 1, 2 and 4 as well,
    not only family 3. Same frozen rules. The baseline question is not whether we
    beat Stripe, it is whether we beat openapi-generator, and that has never been
    asked.
    Exit: MB reported per opponent family, with the taxonomy of reasons for each.

C7. THE SCORECARD
    One page. Rows are instruments, columns are opponent families, cells are the
    measured result. Then three short lists: where we win and why, where we lose
    and why, and which losses are fixable versus structural. Then one sentence
    that the scorecard actually supports, with no adjective that is not backed by
    a cell.
    Exit: the page exists, every cell links to its evidence, and
    docs/limitations.md matches it.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Any change to DECISIONS law, a model in the generation path, publishing,
  opening the repository, or adding an execution language.
- Any decision to stop measuring an axis because we do badly on it.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which instrument it fills in.
3. Build test first; every instrument lands with a test that fails if it breaks.
4. Verify: pnpm check, plus a real run.
5. Commit. Log the cycle with the numbers and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

A cell we lose is as valuable as a cell we win. The deliverable is a scorecard
somebody outside this repo would call fair.
