Run the LOCKSTEP SCALE CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, CAMPAIGN.md including every STEERING line,
docs/limitations.md, experiments/generation/CLUSTERS.md and
experiments/outside/REPORT.md, before your first action. All of it binds.

════════════════════════════════════════════════════════
WHY
════════════════════════════════════════════════════════
Conformance degrades with spec size: 22 of 24 at thirty operations or fewer, 18
of 23 in the middle band, 7 of 10 above a hundred. Customers with money live in
the third band, and it is the only band where the product visibly weakens.

The 7 of 10 is worse than it looks, and not in the direction you would guess. It
is a deterministic sample of the first ten corpus specs over a hundred
operations. Forty-one specs over a hundred were never run at all. So the large
band number is not seventy percent. It is unknown, and seventy percent is what a
fifth of it happened to score.

There is also a recorded pattern that must shape how this campaign reads its own
results. When the mid band moved from 7 of 23 to 18 of 23, only five of the
twenty-five named failures were generator defects. The rest were our harness and
our reference server. A campaign that fixes twenty harness bugs and reports a
conformance gain has told the customer nothing about the folder they receive.

════════════════════════════════════════════════════════
THE HYPOTHESIS THIS CAMPAIGN EXISTS TO TEST
════════════════════════════════════════════════════════
Size may not be the cause. Size may be a proxy for something else, because a
spec with four hundred operations is also the kind of spec that uses `oneOf`,
deep `allOf` chains, multiple auth schemes, multipart bodies, webhooks,
polymorphic responses and vendor extensions. A small spec rarely uses any of
them.

If that is true, "we are weak on large specs" is the wrong sentence and the
wrong fix list. The right sentence names features, and the fix list is finite.

This campaign is required to test that before fixing anything, because a proxy
read as a judgement is the error this project has now made four times.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- Every instrument states, in one sentence next to its definition, which
  judgement it stands in for and how it would look wrong if the proxy and the
  judgement came apart. This rule is new as of the outside campaign and it is
  not optional.
- Classify every failure as a generator defect, a harness defect, or a spec
  defect, before fixing any of them, and report the three counts separately in
  every table. A harness fix is worth making and worth counting. It is not
  evidence about the generated client and must never be reported as one.
- Declare every subset, sample and axis BEFORE running it. If you must sample
  rather than run everything, say what was left out and how many, in the same
  sentence as the score.
- No live third-party traffic. Reference servers built from the spec. GET only
  if anything live is unavoidable, and no credentials anywhere.
- The four claims, MD, MN, MU2, MSTAB, MI and DET must not regress.
- pnpm check green before every commit. Commit AND push. Conventional
  single-sentence commits. No em dashes in repo text.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  M3CFULL  the four claims across every corpus spec over a hundred operations,
           not a sample. The denominator is 51, not 10. This replaces the 7/10
           cell and the old cell is annotated as a sample once it does.
  MCLASS   every failure split into generator, harness and spec defect. The
           generator column is the only one that describes the product.
  MFEAT    failure rate by declared OpenAPI feature axis, so the size
           hypothesis can be tested against the feature hypothesis.
  MCOST    wall clock and peak memory for generate and for check, by spec size.
           A correct answer that takes an hour is a different product from one
           that takes a minute.
  Everything else: no regress, re-measured at S6.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

S1. RUN THE FORTY-ONE
    Run the full four-claim path on every corpus spec over a hundred operations.
    Report M3CFULL with the real denominator. Expect it to differ from 7 of 10
    in either direction, and do not treat a drop as a regression: the earlier
    number was a fifth of the band.
    If a spec cannot be run at all, that is a result, not an exclusion. Record
    it with the reason and count it in the denominator.
    Exit: M3CFULL reported over the whole band, every spec accounted for,
    nothing silently dropped.

S2. CLASSIFY BEFORE YOU FIX
    Every failure from S1 gets one of three labels with the evidence that earns
    it. A failure whose evidence is an import error, an empty adapter, a missing
    module, a timeout in our runner, or a reference server that could not seed a
    record is a harness defect by construction.
    Publish the three counts before any fix lands, so the fix order is auditable
    and so the report cannot later blur the columns.
    Exit: `experiments/scale/CLASS.md` with every failure labelled and counted,
    and the generator column named as the one that describes the product.

S3. TEST THE PROXY, WITH THE AXES DECLARED FIRST
    Write the feature axes before you measure anything against them. A starting
    list, refine it if you can argue the change: `oneOf` and `anyOf` in
    responses, `allOf` depth over two, multiple security schemes, multipart or
    form bodies, webhooks or callbacks, recursive schema references, vendor
    extensions that change semantics, response bodies that vary by status,
    and parameter serialisation styles beyond the default.
    Then compute failure rate per axis and per size band, and say plainly which
    of the two explains more. Report the sample size next to any correlation,
    because this corpus is small enough that a correlation can be an accident.
    Exit: `experiments/scale/FEATURES.md`, a sentence naming size or features as
    the better explanation, and the honest caveat if neither is clear.

S4. FIX THE LARGEST GENERATOR CLUSTER
    Only the generator column. Work in descending count. Each fix lands with a
    test that fails when the fix is removed, and each is followed by a re-run of
    the specs in that cluster.
    Fix causes, not instances. If eleven specs fail on the same `oneOf`
    handling, that is one defect with eleven symptoms.
    Harness defects get fixed too, in their own commits, counted in their own
    column, and never mixed into a claim about the product.
    Exit: M3CFULL re-measured, the generator column reduced, the two kinds of
    fix visibly separate in the log.

S5. WHAT LARGE ACTUALLY COSTS
    Measure MCOST across the size range: wall clock and peak memory for generate
    and for check. Include the largest spec available to you, and if a spec
    exhausts memory or exceeds a sane time bound, that is the finding.
    Then state the working limit in `docs/limitations.md`: the size above which
    this tool is not yet usable, or that no such limit was found.
    Exit: MCOST reported with a curve or a table, and a documented limit.

S6. THE REPORT
    `experiments/scale/REPORT.md`: M3CFULL against the old 7 of 10 with the
    sample caveat, MCLASS with its three columns, MFEAT with the verdict on the
    proxy hypothesis, MCOST with the working limit, what was fixed and in which
    column, and the regression sweep.
    Then the sentence: what can a customer with a three hundred operation spec
    now expect, stated with nothing in it that a cell does not support.
    Update docs/limitations.md and docs/getting-started.md, both of which
    currently quote the 7 of 10 sample.
    Exit: the page exists, both docs match it, and no public sentence outruns a
    measurement.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Publishing, opening the repository, or adding an execution language.
- Any live third-party traffic or any use of a credential.
- Dropping a spec from the denominator because it fails badly.
- Reporting a harness fix as evidence about the generated client.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which metric it moves.
3. Build test first.
4. Verify: pnpm check, the specific test, re-measure what you claim.
5. Commit and push. Log the cycle with numbers and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

Use subagents for S1 and for the per-cluster work in S4. Keep one writer for
CAMPAIGN.md.

The best outcome is not a higher number. It is a named, finite list of OpenAPI
features we handle badly, because that list can be finished. "We are weak on
large specs" cannot be finished, and it is probably not even true.
