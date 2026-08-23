Run the LOCKSTEP FRICTION CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, CAMPAIGN.md including every STEERING line,
experiments/dogfood/FRICTION.md and experiments/dogfood/REPORT.md, before your
first action. All of it binds.

════════════════════════════════════════════════════════
THE JOB
════════════════════════════════════════════════════════
The dogfood run produced 29 frictions: 13 blockers, 4 workarounds, 12
annoyances. Five blockers were fixed. Twenty-four frictions remain.

Fix them all. Not the top three, not the ones that move a metric. All of them,
or an explicit written reason why one stays.

Fix causes, not symptoms. Twenty-nine entries do not mean twenty-nine bugs.
They mean a handful of defects each showing up in several places. Find the
handful.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- Cluster before fixing, and publish the cluster table with counts BEFORE any
  code changes, so the fix order is auditable. This worked in K12.5 and it is
  required here.
- Every fix lands with a test that fails when the fix is removed. A friction
  that was a confusing message gets a test on the message.
- The four claims, M3C, MD, MN, MU2, MSTAB, MI and DET must not regress. Check
  after every cluster, not only at the end.
- Never modify another repository. Scratch directories only.
- No secrets on disk. GET only against anything live.
- pnpm check green before every commit. Conventional single-sentence commits.
  No em dashes in repo text.
- A friction you decide not to fix gets a line in the report naming the reason
  and the cost. "Low value" is not a reason; "costs a week and affects one spec
  shape" is.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  FRIC2   frictions found by re-running the whole dogfood flow after the fixes,
          counted the same way. Baseline 29 (13/4/12). Target: every blocker
          gone, and any new friction is new, not a survivor.
  DFK2    cold start minutes and manual interventions on the kit flow. Baseline
          after D6 was 1 minute, 0 interventions, on one spec. Re-measure on
          three specs including the Grain-shaped one.
  DFM2    maintenance findings split into client, spec, and harness defects.
          Baseline 0 / 4 / 9. Target: the harness column near zero, because a
          harness defect reported to a customer is the worst failure this
          product has.
  FRESH   frictions found by a subagent that has never used the tool, running
          the documented flow with no help. New metric, see F6.
  Everything else: no regress.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

F1. CLUSTER THE TWENTY-NINE
    Read every entry in FRICTION.md with its verbatim command and output. Group
    by root cause, not by symptom or by class. State for each cluster: the
    defect in one sentence, the friction ids it explains, and where in the code
    it lives.
    Expect something like: working directory and spec resolution; init
    overwriting or leaving stubs; TypeScript delivery form; resource naming and
    shaping; Python environment and module naming; adapt mapping confidence;
    scenario and trust quality. Do not take that list as given, derive your own
    from the entries and say where it differs.
    Publish `experiments/friction/CLUSTERS.md` with counts before touching code.
    Exit: every one of the 29 ids is assigned to exactly one cluster, and the
    arithmetic is shown.

F2. THE FALSE-MAPPING CLUSTER, FIRST
    F18, F19, F20 and anything else in that cluster. This is the third time our
    harness failure has been presented as someone else's defect, after the Polar
    walker and the Stripe 0/7 cell.
      - a mapping with no signature or module-path corroboration is `low` and is
        never written into an adapter, only offered as a suggestion
      - audit classifies every finding as client defect, spec defect, or harness
        defect, and counts them separately in the summary
      - a finding whose evidence is an import error, an empty adapter, or a
        missing module is a harness defect by construction, asserted in a test
      - when the adapter never executed, print that, never a mismatch count
    Exit: DFM2 measured on the same maintenance target, harness column near
    zero, and the pay-kit false map from F18 provably no longer emitted.

F3. THE NAMING CLUSTER
    F08, F09 and the naming half of F24 through F29. A real spec produced
    `grainResourcesProductcatalogList` and resources called `addtocart`, `list`,
    `read`. Take that spec as a committed fixture.
    Find why the shape pass collapses when path segments are verbs, when a
    resource name repeats the collection word, and when the spec nests a
    resource under a group. Fix the pass, not the symptom string.
    Measure MN on the semantic corpus before and after so the change is judged
    by data, and measure the Grain fixture separately so the specific failure is
    visible.
    Exit: the fixture generates names its owner would ship, MN did not regress,
    and the before and after names are both in the report.

F4. THE REMAINING CLUSTERS
    Work them in descending count. For each: the defect, the fix, the test, and
    a re-run of the dogfood step that produced the friction.
    Known members to place: F04, F06, F07, F10, F11, F12, F13, F14, F15, F16,
    F17, F21, F22, F23 and the rest of F24 through F29.
    Two that need judgement rather than a patch, decide and write the decision:
      - TypeScript delivery form: source-only or built output. The dogfood
        showed Node cannot run `sdk.ts` without a loader, and the current fix
        makes it importable as source. Decide, record it in DECISIONS.md, and
        make the PKG-01 check test what the decision means.
      - Python module naming: the wheel installed but the module was `sdk`, not
        the package name. Decide the convention and make it consistent across
        pyproject, the import path, and the docs.
    Exit: every remaining friction id is closed or has a written reason.

F5. RE-RUN THE WHOLE DOGFOOD
    Repeat D3 and D4 from a cold start, on three specs: Harbor, the Grain-shaped
    fixture, and one more from the corpus with over 100 operations. Count
    frictions the same way as the first run.
    Exit: FRIC2 and DFK2 reported next to the 29 and the earlier DFK, with every
    surviving friction named.

F6. FRESH EYES
    Spawn a subagent that has not been told how the tool works. Give it only the
    published documentation and one instruction: take this OpenAPI file and
    produce a working client, then verify it. Log every friction it hits, in its
    words.
    This is the closest thing to a first-time user available, and it will find
    what everyone who has been here all week can no longer see.
    Exit: FRESH counted and classified, and every blocker it found either fixed
    or written into the report with a reason.

F7. THE REPORT
    `experiments/friction/REPORT.md`: the cluster table with counts, what each
    cluster cost to fix, FRIC2 and DFK2 and DFM2 and FRESH against their
    baselines, the frictions left unfixed with their reasons and sizes, and the
    decisions taken in F4. Update docs/limitations.md and docs/config.md for any
    new knob.
    Close with the same question the dogfood asked: would the founder use this
    on his own API tomorrow, and if not, what single thing stops him now.
    Exit: the page exists and nothing in it outruns a measurement.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Modifying any repository other than this one.
- Adding an execution language, publishing, or opening the repository.
- Any live write to any API.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which friction ids it closes.
3. Build test first.
4. Verify: pnpm check, the specific test, and re-run the dogfood step that
   produced the friction.
5. Commit at the end of every cluster. Log the ids closed and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

Use subagents for the per-cluster work and for F6. Keep one writer for
CAMPAIGN.md.

The target is not a lower number. It is that the next person who runs this tool
for the first time does not hit any of these twenty-nine things.
