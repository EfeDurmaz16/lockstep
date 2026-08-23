Run the LOCKSTEP OUTSIDE CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, CAMPAIGN.md including every STEERING line,
experiments/friction/REPORT.md and experiments/dogfood/REPORT.md, before your
first action. All of it binds.

════════════════════════════════════════════════════════
WHY THIS ONE IS DIFFERENT
════════════════════════════════════════════════════════
Seven campaigns measured this product and every judge was one we chose. We
picked the specs, we wrote the instruments, we set the pass bars, and we ran
them on our own machine. The two most valuable defects of the last week were
not found by any of it. N02 and the pager regression were found by using the
product, and the suite failing on a fresh offline clone was found by someone
asking what a stranger would see.

So the instrument is not the problem. The oracle is. Every remaining question
about this product is a question about what happens when we are not the ones
holding it.

This campaign changes the oracle three times and changes nothing else. Same
gate discipline, same declare-before-you-measure rule, same no-regress bar.

  headline    a live API we do not own, whose spec we did not write
  hard input  a spec that meets a difficulty criterion declared in advance
  blind judge two agents that were never told how any of this works

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- GET only against anything live. No POST, PUT, PATCH, DELETE to any third
  party for any reason, including endpoints that look harmless.
- Rate limit discipline is enforced in code, not in prose. Before the first
  live request, build a cached fetcher: every response is written to disk and
  reused, a hard request ceiling is a constant in the file, a 403 or 429 stops
  the run rather than retrying, and a descriptive User-Agent is sent. A
  campaign that gets the founder's IP throttled has failed regardless of what
  it measured.
- No credentials anywhere. If a leg needs a token to proceed, it does not
  proceed; write it to BLOCKED instead.
- Declare every subset, slice and criterion BEFORE running it. Never after a
  score. This rule has caught six measurement defects and it is the only reason
  any number here is worth reading.
- The four claims, M3C, MD, MN, MU2, MSTAB, MI and DET must not regress.
- pnpm check green before every commit. Commit AND push; origin exists now.
  Conventional single-sentence commits. No em dashes in repo text.
- Never modify any repository other than this one.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  MLIE   disagreements between a live third-party API and its own published
         spec, found by our machinery, each classified and each proven. New,
         and the headline of the campaign.
  MHARD  naming quality on a spec meeting the O0 difficulty criterion,
         measured the same way MN is measured. New.
  FRESH2 frictions hit by a blind agent doing a cold install with no network
         beyond the package registry and no ambient token. Baseline is the
         FRESH count from the friction campaign.
  MU3    B-model run by a blind judge on a kit generated from a spec we do not
         own. Compare to MU2, which was 47/48 against the commercial
         generators on specs we chose.
  Everything else: no regress, re-measured at O6.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

O0. THE CRITERIA AND THE HOUSEKEEPING, BOTH BEFORE ANY MEASUREMENT
    Two things, and neither may be skipped because they look like admin.

    First, write the difficulty criterion for a hard input spec, before you
    look at a single candidate. The reviewer's proposal, refine it if you can
    argue the change from evidence:
      - few or no reusable schemas, so every type name must be invented
      - operation ids that mash the path into one identifier
      - fifty or more operations
      - sparse parameter descriptions
    Then score every spec available to you against it and take the top one.
    Publish the criterion and the full scoring table together, so the choice is
    auditable and no spec was picked because it flattered us.

    Second, close the stale bookkeeping. Gates R2 through R6 of the report
    campaign are still marked open although that product was rejected; mark
    them abandoned with the reason. Confirm the two live PokeAPI tests are
    gated so a fresh offline clone is green. Confirm F23 and F29 either closed
    or carrying a written cost.
    Exit: the criterion and scoring table are published, the log has no gate
    open that nobody intends to run, and `pnpm check` is green with no network.

O1. THE LIVE ORACLE, ON SOMEONE ELSE'S API
    The reviewer verified one candidate: the official GitHub REST description,
    1221 operations across 809 paths, 969 schemas, live at api.github.com,
    unauthenticated GET returning 200, rate limit 60 requests per hour per IP.
    Use it unless you find a better one, and say why if you switch.

    Declare the slice first: which resources, which operations, how many
    requests the run will spend, and what a disagreement means. Then build the
    cached fetcher from the binding rules and run the conformance path against
    the live wire.

    What you are looking for is the product's headline claim: the spec says one
    thing and the server does another. Nullability that is not declared, a
    field the spec promises and the wire omits, an enum with a value not in the
    list, a status code the spec does not mention, a pagination shape that
    differs from the description.
    Exit: MLIE counted, every finding carrying the exact request, the exact
    response, and the exact spec line it contradicts.

O2. PROVE EACH ONE, ADVERSARIALLY
    This project has three recorded occasions where our own harness failure was
    reported as another party's defect. This gate exists so there is not a
    fourth, and the stakes are higher here because the other party is GitHub.

    For every MLIE finding, try to refute it. Default to refuted when
    uncertain. A finding survives only when it is none of the following: our
    parser misreading the spec, our harness sending a malformed request, an
    optional field legitimately absent, a documented preview or version header
    changing the shape, or an account-state difference rather than a spec
    difference.
    Report the survivors and the refuted count side by side. A campaign that
    refutes most of its own findings has done its job.
    Exit: MLIE split into confirmed and refuted, each confirmed one reproducible
    from the committed cache by someone with no network.

O3. THE HARD INPUT, OFFLINE AND RISK FREE
    Take the spec O0 selected and run the full generate path on it. No network,
    no install, no execution, no live anything. This leg exists to stress the
    naming and shape passes against an input harder than anything they have
    seen, and it can produce real defects without touching a server.
    Measure MHARD the way MN is measured. Then read the generated names by hand
    and list every one whose owner would not ship it, with the reason.
    If the selected spec is not ours to publish, keep it out of the repository
    entirely, including the history, and commit only the derived measurements.
    Exit: MHARD reported, the unshippable names listed, and nothing in the repo
    that cannot be published later.

O4. BLIND JUDGE ONE, THE COLD INSTALL
    Spawn an agent that has been told nothing about how this tool works. Give
    it the published documentation and one instruction: take this OpenAPI file
    and produce a working, verified client.
    Two conditions the earlier FRESH run did not have, and both are the point:
    no ambient token, and no network beyond the package registry. Those are the
    conditions a stranger actually has, and the last campaign missed a real
    defect because nobody worked under them.
    Log every friction in the agent's own words, unedited.
    Exit: FRESH2 counted and classified against the FRESH baseline, every
    blocker fixed or carrying a written cost.

O5. BLIND JUDGE TWO, THE USABILITY READ
    Generate a kit from a spec we do not own, hand it to a separate blind
    agent, and give it three real tasks. Same derived-task rule, same grading
    key, same three-model spread as every earlier B-model run. The agent is not
    told whose client it is or that we made it.
    This is the first time that instrument runs on a spec we did not choose for
    it, which is the only reason the number will mean anything.
    Exit: MU3 reported next to MU2 and the Stripe and Slack numbers, so a
    reader can compare all of them at once.

O6. THE REPORT
    `experiments/outside/REPORT.md`: the criterion and scoring table from O0,
    MLIE confirmed and refuted with the reproduction cache, MHARD with the
    unshippable names, FRESH2 against FRESH, MU3 against MU2, and the
    regression sweep.
    Then the sentence this campaign exists to earn, and it must be supportable
    by cells alone: what can we now say about this product that does not depend
    on us having chosen the judge.
    Update docs/limitations.md for anything revealed.
    Exit: the page exists and nothing in it outruns a measurement.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Any write request to any third-party API.
- Any use of a credential, including one that is already on the machine.
- Publishing, opening the repository, or adding an execution language.
- Committing any spec the founder has not cleared for publication.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which metric it moves.
3. Build test first.
4. Verify: pnpm check, the specific test, re-measure what you claim.
5. Commit and push. Log the cycle with numbers and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

Use subagents for O1, O3, O4 and O5, and keep one writer for CAMPAIGN.md. The
blind agents in O4 and O5 must be given the campaign context, because an agent
that has read this brief is not blind.

The result that would make this campaign worth running is a confirmed MLIE on
GitHub's own description. It would mean the product's central claim holds
against the most professionally maintained spec in existence, found without a
credential, and reproducible by anyone. If instead every finding refutes, that
is also worth knowing, and it goes at the top of the page.
