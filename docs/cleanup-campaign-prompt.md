Run the LOCKSTEP CLEANUP CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, CAMPAIGN.md including every STEERING line, and the
report pages for the friction, outside and scale campaigns, before your first
action. All of it binds.

════════════════════════════════════════════════════════
WHY
════════════════════════════════════════════════════════
Nine campaigns produced a product that works and a debt list that nobody has
ever written down in one place. Known defects are scattered across six report
pages: five generator defects in the scale report, eight harness defects beside
them, three DX rules failing on SSE, five frictions from the blind cold install,
two friction leftovers, and one item that is not even ours.

This campaign does not measure anything new. It ends the debt. The target state
is that there is no known unfixed defect in this repository, or that every
remaining one carries a written reason and a size, so a stranger reading the
limitations page learns nothing we did not choose to say.

The eight harness defects come first, and not because they are easy. Each one
hides a product verdict. github and zoom compile and then die in our adapter, so
nobody knows whether the kits we generate for them are good. Eight unknowns are
worth more than five knowns, and 38 of 51 could be anything up to 46 of 51.

════════════════════════════════════════════════════════
THE TWO WAYS THIS CAMPAIGN CAN FAIL
════════════════════════════════════════════════════════
First, by fixing a test instead of a defect. Widening an assertion, loosening a
matcher, marking a case as expected, or adding a skip makes a red line go green
without changing what a customer receives. Every fix in this campaign changes
behaviour, and every one lands with a test that fails when the fix is reverted.
If a defect turns out not to be a defect, say that and delete it from the list
with the reason. Do not quietly relax the check.

Second, by inventing work. "Improvements" with no defect behind them is how a
cleanup campaign turns into a feature campaign. Every change here traces to a
line in the C1 inventory. If you find something new while working, add it to the
inventory with evidence and treat it like the rest. Do not add capability nobody
asked for.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- Every fix lands with a test that fails when the fix is removed. No exceptions,
  including for a confusing message: the test asserts the message.
- Never fix by weakening a check. If an assertion must change, the commit says
  why in its message and the report names it.
- Classify every item as generator, harness, docs, or not-ours, and keep the
  columns separate in every table. A harness fix is worth making. It is not
  evidence about the generated client.
- The four claims, M3CFULL, MD, MN, MU2, MSTAB, MI and DET must not regress.
  Check after every cluster, not only at the end.
- Any instrument you touch keeps its sentence naming the judgement it stands in
  for and how it would look wrong if the proxy and the judgement came apart.
- pnpm check green before every commit. Commit AND push. Conventional
  single-sentence commits. No em dashes in repo text.
- No live third-party traffic, no credentials, no other repository.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  KNOWN    open known defects, from the C1 inventory. Baseline is whatever C1
           counts. Target zero, or every survivor carrying a reason and a size.
  M3CFULL  38/51 today. Expect it to move as both columns clear, and report the
           generator and harness contributions separately so the product number
           stays honest.
  MD       98.8 today with the SSE rules failing. Expect TS-07, PY-03 and PY-05
           to close or to carry a written reason.
  Everything else: no regress, re-measured at C6.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

C1. THE ONE LIST THAT DOES NOT EXIST YET
    Build `experiments/cleanup/INVENTORY.md`: every known defect in this
    repository, one row each, gathered from every report page and every open
    steering line. Columns: id, class, one-sentence defect, where it lives,
    the evidence that it is real, and the size estimate if one was written.
    Known members to place, and this list is a floor rather than a ceiling:
      - generator: DigitalOcean path encoding, Gitea `access_token` collision,
        pagerduty `op_0`, square `AppFeeAllocation`
      - harness: pagination duplicate ids, pagination null, unlabeled examples,
        seed-example, adapter lookup for github and zoom, missing content-type
      - dx: SSE failing TS-07, PY-03, PY-05
      - friction: F23 `TODO_symbol`, F29 kind from content-type
      - cold install: init stub when the spec is outside the project directory,
        repo-first README, incomplete docs pack, `LOCKSTEP_TOKEN` hint when the
        spec declares no auth
      - not ours: the pnpm 11 `devEngines` range
    Search for what this list is missing. Nine campaigns wrote a lot of prose
    and some of it named a defect in passing that nobody carried forward.
    Exit: KNOWN counted, every row sourced to the page that named it, and the
    not-ours rows separated so they are never counted as our debt.

C2. THE HARNESS EIGHT, BECAUSE THEY HIDE VERDICTS
    Fix every harness defect from C1. Then re-run the four claims on the specs
    each one was blocking, and report what those specs actually do.
    This is the highest-information work in the campaign: it converts eight
    unknown product verdicts into known ones. Some will pass and raise the
    product number honestly. Some will fail and reveal a generator defect that
    was hiding behind our own rig, which is a finding and goes in the inventory
    as a new row.
    Exit: the harness column is zero or every survivor has a written reason,
    M3CFULL re-measured, and the generator and harness contributions to the
    change reported separately.

C3. THE GENERATOR DEFECTS
    The five from the scale campaign plus anything C2 uncovered. Fix causes.
    Two of them are Python naming, which suggests one defect rather than two;
    prove that before writing two fixes.
    Each lands with a test on a committed fixture, not on a corpus spec that
    might move.
    Exit: the generator column is zero or every survivor has a reason and a
    size, and M3CFULL is re-measured.

C4. SSE AND THE THREE DX RULES
    TS-07, PY-03 and PY-05 fail on the SSE kit and have been failing since the
    DX rubric existed. Decide and record: either streaming is supported
    properly and the rules pass, or streaming is out of scope and the rubric
    says so instead of silently scoring it as a loss.
    Whichever way it goes, `docs/limitations.md` says it plainly.
    Exit: the three rules pass or the scope decision is in DECISIONS.md, and MD
    is re-measured either way.

C5. THE COLD INSTALL AND THE FRICTION LEFTOVERS
    The five items a blind agent hit with no network and no token, plus F23 and
    F29.
    Two need a decision rather than a patch, and the decision is the
    deliverable:
      - F29 was costed at a week because deriving the operation kind from
        content-type or SSE is a new naming rule. A week for an annoyance is
        poor value. Decide, and if the answer is no, write the reason in
        limitations rather than leaving it open forever.
      - the pnpm `devEngines` range is not our defect. Document it as a known
        environment note so the next stranger is not surprised, and do not
        change our manifest to work around someone else's range.
    Exit: every row closed or carrying a written decision, and the docs pack
    complete enough that the C1 cold-install rows cannot recur.

C6. THE ZERO STATE, MEASURED AND TAGGED
    Re-measure everything the campaign could have disturbed: the four claims,
    M3CFULL by class, MD, MN, MU2, MSTAB, MI, DET, and the cold start.
    Write `experiments/cleanup/REPORT.md`: KNOWN before and after, what each
    class cost, what survived and why, and the decisions from C4 and C5.
    Update `docs/limitations.md` so it lists exactly the survivors and nothing
    else. That page is the product's honesty surface and after this campaign it
    should be short.
    Then tag the tree `v0.2.0` with an annotation saying what is true at that
    commit and what is not.
    Exit: KNOWN reported against its baseline, limitations matches it line for
    line, nothing regressed, and the tag is pushed.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Publishing, opening the repository, or adding an execution language.
- Any live third-party traffic, any credential, any other repository.
- Adding capability that no inventory row asks for.
- Closing any row by weakening the check that found it.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which inventory rows it closes.
3. Build test first.
4. Verify: pnpm check, the specific test, and re-run the case that produced the
   defect.
5. Commit and push. Log the rows closed and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

Use subagents per class in C2 and C3. Keep one writer for CAMPAIGN.md.

The outcome worth having is not a higher number. It is that `docs/limitations.md`
becomes short and true, and that the next stranger who runs this tool hits
nothing we already knew about.
