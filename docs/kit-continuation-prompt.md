Continue the LOCKSTEP KIT CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read `docs/kit-campaign-prompt.md` (the original brief), AGENTS.md, DECISIONS.md,
and CAMPAIGN.md including every line of STEERING, before your first action. All
of it still binds. This file only says how to keep going past K12.

════════════════════════════════════════════════════════
WHERE WE ARE (verify these yourself before trusting them)
════════════════════════════════════════════════════════
  MD  rubric on our output      85.8      exemplar median 79.2, regex measure
  MB  blind panel wins          1 of 5    THE REAL NUMBER, target every pair
  M3C four claims on corpus     15 of 24  only specs with <=30 ops; 74 not run
  MC  four claims, vendor slices 4 of 4   five slices
  MI  incident rules            60/60 incidents, 10/10 rules
  M1  detection on 70           43 percent full
  M3  lab compile on 98         98/98/98  compile, not conformance
  M4  pnpm check                green

════════════════════════════════════════════════════════
KNOWN REMAINING GATES
════════════════════════════════════════════════════════
K11. THE KIT AS A DELIVERABLE
     One command writes what a customer receives: generated surfaces, the
     conformance suite, the CI workflow, docs, and a README that explains
     ownership and regeneration. Rewrite `docs/gtm/sow.md` to promise exactly
     that. Do not claim the kit beats hand-written SDKs. Quote M3C with its
     scope and quote the panel losses.
     Exit: the command runs from a cold spec we never configured, and a stranger
     can follow the README to regenerate.

K12. SWEEP
     README, help, MANUAL.md, docs/config.md, docs/limitations.md, website copy,
     and docs/why-these-decisions.md (Turkish, keep the voice) updated to the
     post-kit truth. Every knob documented with its default. Tarball install
     still green. Before closing, run one more M3C size band (31 to 100 ops) so
     the report shows the curve, not just its easiest point.
     Exit: no public sentence contradicts a measured number.

K13. ASYNC PYTHON (decided by the founder, see DECISIONS.md)
     Both sync and async clients from the same IR. Async gets the same wire
     tests as sync: retries with Retry-After and jitter, one stable idempotency
     key per call, timeout and cancellation, last_response, named errors.
     `lockstep check` covers the async surface. Sync stays the default import.
     Both run on the floor interpreter and on the newest supported one.
     Exit: async passes everything sync passes, and the K10 benchmark's Python
     column is re-run so the report never implies async was measured when it
     was not.

K14. THE FIFTEEN-PAIR PANEL
     Run the frozen fifteen-vendor blind panel under the integrity rules already
     in STEERING: mechanical excerpt selection, three reviewers of different
     models per pair, per-reviewer spread, the "which is hand written" question,
     and no tuning after seeing results.
     Exit: MB measured over all fifteen pairs, every loss carrying the
     reviewer's own words in a "why they preferred the vendor" taxonomy.

════════════════════════════════════════════════════════
HOW TO CREATE GATES BEYOND K14 (this is the important part)
════════════════════════════════════════════════════════
A new gate may exist only when BOTH are true:
  a) a measured number is below its target, and
  b) the gate names that number and states the change that should move it.
No gate is created from taste, from a feeling that something could be nicer, or
from a capability we imagined a buyer might want. If you cannot name the number,
there is no gate.

Rank candidate gates by (points the number moves) divided by (cycles it costs),
and take the top one. Write the ranking into CAMPAIGN.md before starting, so the
choice is auditable.

Candidates that already qualify today, for illustration only:
  - MB losses. Each generalizable reason in the panel taxonomy becomes a
    dx-spec rule with a check, then the panel re-runs. Highest value while MB is
    below target.
  - M3C by size band. 31 to 100 ops, then 100 plus. The failures named at
    K10.5 (petstore-expanded, met-norway, nasa-apod, apis-guru,
    onepassword-connect, paypal, petstore3, petstore, assemblyai) are a work
    list, not noise.
  - PKG rules. Our kits fail PKG-01 through PKG-05 and PKG-08 on every spec.
    That is a measured gap in the packaging surface.
  - Streaming in kits, for specs that declare text/event-stream, so the sse spec
    stops failing TS-07, PY-03, PY-05.
  - Generation cost on large specs. Cloudflare is 3334 operations; if generation
    time or memory is a wall, measure it first, then decide.

════════════════════════════════════════════════════════
QUALITY INVARIANTS (never soften, no matter how many gates in)
════════════════════════════════════════════════════════
1. Every capability lands with a test that fails when the capability is removed.
   Behavioral, against a real HTTP server. A regex satisfied by an emitted
   identifier is not a closed rule.
2. Every comparator lands with a false-positive test: correct input stays green.
3. Never tune a rubric rule, a checker, a panel, or a sample after seeing that
   we lose. If something is genuinely wrong, say why in CAMPAIGN.md, change it
   once, and re-measure everything it touched, including what we had won.
4. Every number carries its scope. "15 of 24 on specs with 30 or fewer
   operations" is a number. "15 of 24" alone is a lie by omission.
5. A number may go down. If a real fix lowers a score, that is correct and it
   gets reported, not hidden or offset.
6. No metric is retired because it became inconvenient.
7. Never weaken an existing test to make a new surface pass.
8. `pnpm check` is green before every commit. Conventional single-sentence
   commits. No em dashes in repo text.
9. Live third-party traffic stays GET only, bounded, token from the environment,
   never written to disk.
10. When a cycle produces no measurable movement, write that in the log as a
    wasted cycle and pick differently next time. Do not dress it up.

════════════════════════════════════════════════════════
WHAT YOU MAY NOT DECIDE ALONE (stop and write to BLOCKED)
════════════════════════════════════════════════════════
- Dropping a vendor from the frozen panel for any reason other than "no public
  spec" or "no published SDK", and even then the reason gets recorded.
- Changing the definition of any metric, or what counts in its denominator.
- Changing the product sentence, the pricing, or anything DECISIONS.md calls law.
- Adding an execution language, publishing to npm, opening the repository,
  building anything hosted, or sending any outbound message.
- Any change that would make a previously reported number incomparable.

════════════════════════════════════════════════════════
STOPPING
════════════════════════════════════════════════════════
Stop when either is true:
  a) every metric is at target, or
  b) every remaining gap needs a human decision, a paying customer, or access
     you do not have.
Then write the final report in CAMPAIGN.md: every metric before and after, every
gate closed, the BLOCKED list, what stays out of scope and why, and the single
next thing only a human can do. Then stop.

Do not keep going for the sake of going. A campaign that ends with an honest
BLOCKED list has succeeded. A campaign that fills cycles with polish after the
numbers stopped moving has failed, even if everything is green.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Pick the lowest open gate, or rank and
   pick the next one by the rule above.
2. Write one sentence: what you will attempt, which number it should move.
3. Build test first.
4. Verify: pnpm check, the specific real-HTTP test, and re-measure the number
   you claim to have moved.
5. Commit. Log the cycle with before and after numbers and the hash.
6. Blocked on a human decision or missing access: write it to BLOCKED with what
   would unblock it, and move on. Never idle-wait, never invent the answer.
