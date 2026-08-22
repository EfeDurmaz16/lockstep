Run the LOCKSTEP RIVAL CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, docs/compare-spec.md, docs/parity-campaign-prompt.md,
and CAMPAIGN.md including every STEERING line, before your first action. Finish C7
first if the compare scorecard is not closed.

════════════════════════════════════════════════════════
WHY
════════════════════════════════════════════════════════
Against Speakeasy, Stainless and Fern we have been measured on exactly one axis:
a thirty-line blind aesthetic panel, which we lose 0 of 5. Everything else about
them is unmeasured or measured and unread.

B-model, the instrument that answers whether a model can actually use a client,
has only ever run against handwritten SDKs (Stripe 20/21 vs 21/21, Slack 5/6 vs
6/6). It has never run against a commercial generator. The mechanical axes from
C4 cover all eighteen opponents but nobody has read the family-2 column for this
question.

So the honest state is not "we are worse than them". It is "we know we lose one
aesthetic comparison and we have not looked at the rest". This campaign looks.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- Declare every subset, spec and A/B rule BEFORE running it. Never after a score.
- Report every loss as prominently as every win. If the scorecard ends up
  favouring us on every axis, the axis list is wrong and you must say so.
- Change the product only in response to a measurement, never to chase one, and
  never more than two measured attempts on one hypothesis.
- The four claims, M3C, MD, MN and DET must not regress for any change here.
- Live third-party traffic is GET only. Vendor clients run against a reference
  server built from the same spec, and any cell that depends on the vendor's
  live behaviour is marked NOT COMPARABLE rather than scored.
- Learn patterns, never copy a competitor's source, comments or doc prose into
  our output.
- pnpm check green before every commit. No em dashes in repo text.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  MU2    B-model against commercial generators: completions and wrong
         method-name guesses before first success, ours versus theirs.
         Currently unmeasured. This is the campaign's headline.
  MECH2  the C4 mechanical axes read for family 2: coverage, proof, type truth,
         failure quality, weight, freshness. Data exists; the column does not.
  MBF    the final blind panel, once, after the picker is repaired.
  MD, M3C, MN, DET, M4: no regress.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

R1. PROVENANCE, INCLUDING FERN
    Family 2 currently means Stainless and Speakeasy. Fern is named as a rival
    but no Fern-generated SDK is in the installed set. Find one from evidence,
    not memory: check candidate packages for a Fern generator banner, a
    `fern/` directory in the vendor's repo, or a documented statement. If one
    exists among vendors with a public spec, add it and record the evidence. If
    none can be established, write that plainly and proceed with two families.
    Exit: the family-2 roster is stated with provenance evidence per vendor.

R2. B-MODEL AGAINST COMMERCIAL GENERATORS (the headline)
    Declare the subset first: one Stainless slice and one Speakeasy slice from
    the frozen K10 or C1 artifacts, plus Fern if R1 found one. Same derived
    tasks, same three agents of different models, same A/B derivation rule, same
    grading key rules as the Stripe and Slack runs. Each agent sees one client
    and does not know whose it is.
    Record completions and wrong method-name guesses before first success, per
    task, per agent. Report the spread, not only the mean.
    Exit: MU2 measured for every declared pair, next to the existing Stripe and
    Slack numbers so a reader can compare all four.

R3. READ THE MECHANICAL COLUMN
    From the existing C4 data, produce the family-2 column: coverage with its
    curation caveat, the four claims present or absent, type truth against the
    wire, failure quality on 401/404/409/429/timeout, install weight, and the
    freshness medians already computed. Nothing new is run unless a cell is
    missing.
    Exit: MECH2 table, every cell sourced to the C4 evidence file that produced
    it.

R4. REPAIR THE PICKER, THEN ONE FINAL PANEL
    The frozen picker compares different resources: it took Stripe's
    `AccountLink` against our `quotes` because "alphabetically first resource"
    resolves differently when the resource sets differ. That flaw touches every
    MB number recorded so far.
    Repair it once, mechanically: take the alphabetically first resource that
    exists on BOTH sides, and if the intersection is empty, mark the pair NOT
    COMPARABLE rather than picking anything. Everything else stays frozen.
    Then run the panel ONCE over family 2 and family 3. This is the final panel
    run of the project. Report MBF beside the earlier numbers, state that the
    picker changed and why, and mark all previous MB numbers as measured with a
    mismatched picker.
    Exit: MBF recorded, previous numbers annotated, panel closed for good
    whatever the result.

R5. THE RIVAL SCORECARD
    One page: rows are axes, columns are Lockstep, Speakeasy, Stainless, Fern if
    present, and the free generator. Every cell links to its evidence. Then
    three lists: axes where we win and by how much, axes where we lose and by
    how much, and losses that are fixable versus structural, each with a size
    estimate.
    The closing sentence must be supportable by cells alone. If the cells only
    support a narrow claim, write the narrow claim.
    Exit: the page exists, docs/limitations.md matches it, and no public copy
    outruns a cell.

R6. FIX WHAT R5 SAYS IS FIXABLE AND CHEAP
    Only the items R5 marked fixable with a small estimate, in descending value.
    Each one lands with a test and a re-measure of the axis it targets. Stop
    when the remaining items are large or structural, and list them.
    Exit: the axes that moved are re-measured, the rest are named as future work.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Any change to DECISIONS law, a model in the generation path, publishing,
  opening the repository, or adding an execution language.
- Dropping an axis or an opponent because the result is unflattering.
- Any further change to the panel after R4. It is closed.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which metric it moves.
3. Build test first.
4. Verify: pnpm check, the specific test, re-measure what you claim.
5. Commit. Log the cycle with before and after numbers and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

The point of this campaign is to replace an opinion with a table. If the table
says we are behind on usability against a commercial generator, that is the most
valuable thing it could tell us, and it goes at the top of the page.
