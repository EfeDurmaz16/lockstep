You are running the LOCKSTEP KIT CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.
This is a long campaign, many hours across many cycles and context resets. Read
this whole brief before your first action.

════════════════════════════════════════════════════════════════════
GROUND TRUTH (read at every cycle start, no exceptions)
════════════════════════════════════════════════════════════════════
Read AGENTS.md, DECISIONS.md (especially "Kit phase, 2026-08-21, evening"),
docs/why-these-decisions.md, and CAMPAIGN.md. DECISIONS.md is law and it was
just amended: the thesis moved from "audit is the product" to "an opinionated
agent-readiness kit whose generated surfaces are proven". The earlier "do not
sell generation" rule is superseded for generation-plus-proof only, not for
generation alone.

The product, in one line: make your software agent ready. MCP, typed SDKs, CLI,
docs, and a skills pack, generated from one model, owned by the customer, with
an executable suite proving four claims:

  1. SDK equals HTTP on the wire.
  2. CLI equals SDK, JSON output byte for byte.
  3. MCP catalog is real, and execute agrees with the SDK.
  4. Every documented example compiles, runs, and produces the documented output.

Binding rules that do not change:
- HTTP is the only oracle and is never mocked in conformance tests.
- No new execution languages. TypeScript and Python execute. Go is generated
  only and must be labeled outside the conformance guarantee.
- No hosted anything, no accounts, no billing, no dashboards, no npm publish.
- No cloning a customer's chosen SDK style. One house style, configurable at
  the edges.
- Tokens live in the environment and never touch disk, reports, or logs.
- Live third-party traffic is GET only, bounded, rate-limit aware.
- Conventional single-sentence commits, no AI co-author trailers, no em dashes
  in repo text, pnpm check green before every commit.
- Never claim a capability without a test that fails when it breaks.

════════════════════════════════════════════════════════════════════
STATE
════════════════════════════════════════════════════════════════════
CAMPAIGN.md is your memory across context resets. Append a "## Kit campaign"
section holding: the metric table, the gate checklist, a work log (one line per
cycle with before/after numbers and the commit hash), a BLOCKED list, and a
STEERING section that a human reviewer writes into. Read STEERING at every
cycle start and obey it. If CAMPAIGN.md already has a Kit campaign section when
you start, resume from it; never restart finished work.

════════════════════════════════════════════════════════════════════
METRICS (ratchet, measured not estimated)
════════════════════════════════════════════════════════════════════
  MD  DX rubric score of our generated output, averaged over the scoring set.
      Established in K2. Target by K10: at or above the median score of the
      five real exemplar SDKs measured with the same rubric.
  ME  Exemplar validity score: the same rubric applied to the five real
      hand-written SDKs. If any exemplar scores below 70, the rubric is wrong,
      not the exemplar. Fix the rubric.
  MC  Cross-surface conformance: the four claims above, each executable, green
      on Harbor plus at least three real specs.
  MI  Incident regression: of the corpus incidents whose class is expressible
      as a codegen defect, the share blocked by a rule with a failing test.
  M1  Detection on the 70-incident corpus: currently 43 percent full. Must not
      regress.
  M3  Generation lab on 98 specs: currently 98/98/98. Must not regress.
  M4  pnpm check green. Currently 181 tests.

Anti-self-deception rules, non-negotiable:
- The rubric is written in K1 BEFORE any of our output is scored. Do not tune a
  rule after seeing that we fail it. If a rule turns out to be wrong, say so in
  CAMPAIGN.md with the reason, then change it in the open.
- Every rubric rule cites at least one real exemplar that satisfies it. A rule
  no shipping SDK follows is our opinion, not a standard, and gets marked as
  such.
- We score ourselves and the exemplars with the same code path. No special
  cases, no partial credit we do not give them.
- A green score is not a green product. K10's blind panel is the check on the
  rubric itself.

════════════════════════════════════════════════════════════════════
GATES, in order. One gate per cycle unless a fix is a one-liner.
════════════════════════════════════════════════════════════════════

K1. DX SPECIFICATION (the research gate, the foundation of everything after)
    Study real, shipping developer surfaces and the published writing about
    them. Minimum coverage: Stripe, Vercel, Polar, Metronome, Autumn, Cloudflare,
    Square, Adyen, Plaid, OpenAI, Anthropic, Twilio, Resend, Clerk, Linear,
    Shopify. Read actual SDK source, not just docs. Use WebSearch, WebFetch, the
    context7 MCP for library docs, and npm/PyPI package contents. Where a
    package is installable, install it in a sandbox and read the real code.
    Also read published DX criticism and changelogs; a rule earns its place from
    evidence, not taste alone.

    Output: docs/dx-spec.md. Numbered rules grouped by surface (TS SDK, Python
    SDK, CLI, MCP and agent surface, docs, packaging). Every rule carries:
      id, one-sentence statement, why it matters, at least one exemplar citation
      with a link or package path, and HOW IT IS CHECKED (an automated check
      description, or "human" with the question a reviewer answers).
    Minimum 40 rules, at least 6 per surface. Cover at minimum: typed error
    hierarchy with request id and status, retries with jitter and Retry-After,
    idempotency keys on unsafe methods, timeouts and cancellation, pagination as
    a language-native iterator, auth including refresh and multiple schemes,
    raw response access, file upload and download, streaming, tree-shakeable
    exports, semantic naming that reads like the domain not the path, doc
    comments carried from the spec, deterministic output shape for machine
    consumers, MCP token budget, CLI exit codes and JSON discipline, install and
    quickstart friction.

    Exit: docs/dx-spec.md exists with the minimums met, every rule has a check
    field, and CAMPAIGN.md records how many rules are automatable versus human.

K2. RUBRIC HARNESS AND HONEST BASELINE
    Turn dx-spec.md into executable scoring: a lab command that scores a
    generated output directory rule by rule and prints a per-surface and total
    score with the failing rule ids. Then measure two baselines with the same
    code path:
      a) our current generated output across the corpus scoring set,
      b) the five real exemplar SDKs (Stripe, Polar, Cloudflare, Square, Adyen).
    Record MD and ME. If any exemplar scores under 70, stop and repair the
    rubric first; that is a rubric bug.

    Exit: `dx-score` runs, both baselines are in CAMPAIGN.md and in an
    experiments report, and the gap per rule is listed. This gap list is the
    work order for K4 to K8.

K3. INCIDENT RULES (turn the corpus into a moat)
    Walk experiments/research/incidents.json. For every incident whose class is
    expressible as a code generation defect (retry storms, missing pagination
    helpers, enum handling, discriminator collapse, null handling, envelope
    unwrap, request encoding, type-only lies, package skew), write a rule that
    our generated output must not violate, plus a test that fails if the
    generator regresses into it. Incidents that are not codegen-expressible get
    one honest sentence saying why, and are excluded from MI's denominator.

    Exit: MI is defined and measured, the rules live in a file the generator is
    tested against, and each rule cites its incident ids.

K4. TYPESCRIPT SDK TO SPEC
    Close the K2 gap for the TS surface. Expect this to be several cycles of
    work inside one gate; commit each coherent piece. Anything you change must
    keep the generation lab at 98/98/98 and keep every existing conformance test
    green.
    Exit: TS surface rubric score at or above the exemplar median, incident
    rules for TS all passing, and one generated client compiled and executed
    against the Harbor reference server end to end.

K5. PYTHON SDK TO SPEC
    Same, for Python. Decide sync versus async explicitly and write the decision
    into DECISIONS.md before implementing it; if both, prove both against HTTP.
    Exit: mirrors K4 for Python.

K6. CLI TO SPEC
    Resource-verb structure stays. Close the gap: exit codes, JSON and JSONL
    discipline, profiles and config, completion, error rendering, help that
    reads like a product.
    Exit: CLI rubric score at target, and claim 2 (CLI equals SDK, byte for
    byte) is executable on Harbor.

K7. AGENT SURFACE TO SPEC
    MCP stays code mode, search plus execute, cap 15. Close the gap on the
    agent-facing artifacts: skills pack, AGENTS.md, agent-oriented docs, catalog
    accuracy, token budget measurement for a large spec such as Stripe.
    Then run a measured agent benchmark: at least 20 tasks on Harbor and at
    least 10 tasks on a second real spec, using only the generated agent
    surface. Record the completion rate honestly, fix only what transcripts show
    is confusing.
    Exit: claim 3 is executable, the benchmark numbers are in experiments, and
    the token budget for a 2000-operation spec is measured and reported.

K8. EXECUTABLE DOCS (the differentiator, do not cut this short)
    Every example in generated documentation must be compiled, executed against
    the reference server, and compared to the output the docs claim. Examples
    that cannot run are labeled as such in the docs and counted as a failure of
    that page, not silently skipped.
    Exit: claim 4 is executable, generated docs for Harbor and two real specs
    pass, and a deliberately broken example fails the suite.

K9. ONE CONFORMANCE COMMAND
    Fold the four claims into one command that a customer runs in CI and one
    report a human reads. It must name which claim failed and why, and it must
    exit non-zero on a real break.
    Exit: the command runs green on Harbor and on at least three real specs,
    the leftover CI workflow uses it, and a seeded break turns it red.

K10. BENCHMARK AGAINST THE REAL THING
    For each of Stripe, Polar, Cloudflare, Square, Adyen: generate our surfaces
    from their public spec, then produce a three-column comparison.
      Column 1: rubric score, ours versus theirs.
      Column 2: proof, does each pass our conformance claims where testable.
      Column 3: blind panel. Spawn independent reviewer agents that receive
      anonymized, comparably sized code excerpts with identifying names
      stripped, and ask them to score readability, ergonomics, and whether they
      would ship it, without being told which is machine generated. Use at least
      three reviewers per pair and report the spread, not just the mean.
    Report the honest result even when we lose. Losing on Stripe is expected and
    useful; the deliverable is the gap list, not a victory lap.
    Exit: experiments report with all three columns for all five pairs, and
    CAMPAIGN.md records the gap that remains.

K11. THE KIT AS A DELIVERABLE
    One command produces what a customer receives: generated surfaces, the
    conformance suite, the CI workflow, docs, a README that explains ownership
    and regeneration, and a maintenance section describing the drift and audit
    loop. The customer owns the code; nothing in the deliverable requires
    calling us. Rewrite docs/gtm/sow.md so it promises exactly this and nothing
    more, with the maintenance package described as regenerate plus conformance
    plus drift on every spec change.
    Exit: the command writes the folder from a cold start on a spec we never
    configured, and a stranger can follow the README to regenerate.

K12. SWEEP AND CLOSE
    Update README, help, MANUAL.md, docs/config.md, docs/limitations.md, the
    website copy, and docs/why-these-decisions.md (Turkish, keep the voice, no
    em dashes) to the post-kit truth. Every new knob has a documented default.
    The tarball install still reaches a green check. Final CAMPAIGN.md entry:
    metrics before and after, gates closed, what stays out, BLOCKED items, and
    the single next thing only a human can do.

════════════════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Pick the lowest open gate.
2. Write one sentence into CAMPAIGN.md: what you will attempt, which metric it
   moves.
3. Build test first. Every new capability lands with a test against a real HTTP
   server, and every new comparator also lands with a false-positive test: a
   correct client or a correct document must stay green.
4. Verify: pnpm check, the specific real-HTTP test, and re-measure any metric
   you claim to have moved.
5. Commit. Log the cycle line with before and after numbers and the hash.
6. If blocked on a human decision or a non-code fact, write it to BLOCKED with
   what would unblock it and move to the next gate. Never idle-wait, never
   invent the missing thing.

════════════════════════════════════════════════════════════════════
ANTI-GOALS
════════════════════════════════════════════════════════════════════
No new execution languages. No hosted service, accounts, billing, or dashboard.
No npm publish. No outreach or drafted emails. No cloning a customer's SDK
style. No rubric rule invented to make us win. No fabricated scores, no
extrapolated percentages, no "should work" claims. Do not weaken an existing
conformance test to make a new surface pass. Do not let the marketing sentence
drift back to "we generate SDKs"; the sentence is generation with proof.
