Run the LOCKSTEP POLISH CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, docs/dx-spec.md, docs/semantic-spec.md,
docs/compare-spec.md, experiments/rival/SCORECARD.md, and CAMPAIGN.md including
every STEERING line, before your first action. All of it still binds except
where this brief amends DECISIONS, and that amendment is written below and must
be recorded in DECISIONS.md as gate W0 before any code.

════════════════════════════════════════════════════════
WHAT THIS CAMPAIGN IS FOR
════════════════════════════════════════════════════════
Five campaigns established the position. Usability against commercial
generators is tied (47/48 versus 47/48). The four-claim proof exists nowhere
else. The blind aesthetic panel is lost 0/7 and is closed permanently.

Every aesthetic attempt so far tested SUBTRACTION: remove the banner, remove the
dummy example, quiet the docs, rename the identifiers. All of it landed and no
ship vote moved. Three hypotheses that would have tested ADDITION were never
run: carry the full spec description into the doc comment, order methods
conventionally, and give the file a human blank-line rhythm.

There is also an untested structural suspicion: a generated client may be
bounded by the richness of the spec it came from. Vendors who write their own
spec have descriptions, examples, and domain vocabulary; a thin public spec has
none of that, and no generator can invent it.

And there is a capability we have refused until now: a model that improves the
generated surface. The refusal existed because determinism is a product
requirement. The founder's insight resolves it: determinism requires the OUTPUT
to be frozen, not the producer to be deterministic. A model that runs once and
whose result is committed to a lockfile leaves every later build deterministic,
exactly like a lockfile in a package manager.

This campaign tests the additions, tests the spec-richness ceiling, and builds
the polish step with the freeze that makes it safe. It also picks up the
interface-stability problem, because the same lockfile solves it.

════════════════════════════════════════════════════════
W0. THE DECISIONS AMENDMENT, WRITTEN FIRST
════════════════════════════════════════════════════════
Before any code, add a section to DECISIONS.md recording this, in the file's
voice, no em dashes:

  A model may improve generated surfaces, under a freeze. It never runs in the
  build path. It runs once per unit, its output is committed to
  `lockstep.lock`, and every later generate reads the lockfile. Same spec plus
  same lockfile produces identical bytes. Without the lockfile the output is
  the unpolished deterministic form, which is a documented difference, not a
  defect.

  The model may only change prose: doc comments and descriptions. It may never
  change a signature, a type, a name, a body, a file layout, or anything the
  four claims test. Names are frozen by the same lockfile but are produced by
  the deterministic naming policy, not by the model.

  The lockfile records, per unit, the source hash, the polish version, the model
  id, and the prompt hash. A unit whose source hash is unchanged is reused
  verbatim and is immutable. A changed unit is re-polished alone. Upgrading the
  polish version is opt-in and produces a reviewable diff.

  The model is never shown a competitor's source, comments, or documentation
  prose. It is shown our own IR, our own dx-spec rules, and statistics derived
  from the naming corpus. Lessons, never text.

Exit: DECISIONS.md carries the amendment and a test asserts the lockfile
contract exists before any polish code lands.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- Determinism: `generate` twice with the same spec and lockfile produces
  identical bytes. A test proves it on every gate that touches emission.
- The four claims, M3C, MD, MN, MI and MU2 must not regress. A prose improvement
  bought with a conformance loss is not an improvement.
- No competitor source, comments, or doc prose is ever placed in a model prompt
  or in emitted output. If an emitted string can be traced to a vendor's text,
  the gate fails.
- Every measurement subset is declared before it runs. No spec, vendor, or
  sample is chosen after seeing a score.
- Two measured attempts maximum per hypothesis.
- The blind aesthetic panel stays closed. Do not re-run it, do not rebuild it
  under another name. If this campaign needs an aesthetic signal, it defines a
  NEW instrument in W4 that asks a different question, and says plainly that it
  is new and why it is not the old panel.
- pnpm check green before every commit. Conventional single-sentence commits.
  No em dashes in repo text. Tokens never on disk.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  MR    spec richness: for a given spec, the share of operations with a
        description, of parameters with a description, of schemas with an
        example. Computed per spec, new in W1.
  MQ    completeness of our generated doc surface: share of methods whose doc
        carries a description, a parameter list, a return description, and a
        runnable example. New in W1.
  MDLT  the addition hypotheses: MQ and MD measured before and after each of
        the three untested changes.
  MPOL  polish effect: MQ and the W4 instrument, before and after polish, on
        the same specs.
  MSTAB interface stability: share of method names and doc keys that survive a
        Lockstep version bump on the same spec. Target 100 percent once the
        lockfile lands.
  MU2, MN, MD, M3C, MI, DET, M4: no regress, re-measured at W7.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

W1. MEASURE THE INPUT BEFORE BLAMING THE OUTPUT
    Build the spec-richness measurement (MR) and the doc-completeness
    measurement (MQ). Run MR over the whole scored corpus and over the C1
    vendor specs. Run MQ over our generated output for the same specs.
    Then plot the relationship: does our MQ track their MR? Report the
    correlation honestly, including how few points it rests on.
    Also split MR by provenance: do vendors who write their own spec have richer
    specs than public community specs? That is the structural question.
    Exit: `experiments/polish/RICHNESS.md` with MR per spec, MQ per generated
    kit, the relationship stated with its sample size, and a plain sentence
    saying whether the aesthetic ceiling looks like an input problem, an output
    problem, or undetermined.

W2. THE THREE UNTESTED ADDITIONS
    Implement, each behind its own flag so it can be measured alone:
      a) full spec description into the doc comment, wrapped, with parameter
         descriptions and the return description, not only the summary line
      b) conventional method order (create, retrieve, update, delete, list,
         actions) instead of spec order
      c) human blank-line rhythm: one doc block and one blank line per method,
         no denser, no looser
    Measure MQ and MD after each one alone, then all three together. Keep what
    moves a number, revert what does not, and record both.
    Exit: three measured results, the kept set named, DET still passing.

W3. THE LOCKFILE, WITHOUT ANY MODEL YET
    Build `lockstep.lock` and the freeze mechanics first, with deterministic
    content only: the naming policy's output and the W2 doc text.
      - unit keys for operations, types, and fields
      - source hash per unit
      - reuse verbatim when the hash is unchanged
      - re-derive only changed units
      - polish version, model id and prompt hash fields present but empty
    Then prove MSTAB: generate a kit, bump the generator's naming policy
    deliberately, regenerate with the lockfile, and show that not one method name
    changed. Then delete the lockfile and show the names do change, so the test
    is real.
    Exit: MSTAB is 100 percent with the lockfile and demonstrably lower without
    it. This closes the interface-stability problem independently of any model.

W4. A NEW INSTRUMENT, DECLARED AS NEW
    The old panel asked "which would you ship" and is closed. Define a different
    question that a model can answer about a single artifact without seeing a
    rival: completeness and self-sufficiency.
    Suggested form, refine it before running and freeze it: give one reviewer
    one excerpt and ask what a caller still cannot tell from it, scoring the
    count of unanswered questions rather than a preference. Lower is better, and
    it can be run on our output alone, so there is no opponent to lose to.
    Write down why this is not the panel: no comparison, no ship vote, no
    opponent, single artifact, absolute scale.
    Exit: the instrument is specified in `docs/polish-spec.md`, baselined on our
    current output for three specs, and baselined on one vendor artifact for
    calibration only.

W5. THE POLISH STEP
    `lockstep polish` reads the generated surface plus the IR, and proposes
    prose only. Constraints enforced in code, not in the prompt:
      - it may write only into doc comment positions; any diff touching a
        signature, type, name, import, or body is rejected by the tool
      - a proposal that mentions a parameter, field, or error that the IR does
        not contain is rejected
      - a proposal that reproduces a string longer than a short phrase from any
        installed vendor package is rejected
      - output is written to the lockfile with source hash, polish version,
        model id, prompt hash
    Auto-accept is the default because the freeze makes it safe, and a
    `--review` flag prints the diff for a human who wants it. Re-running with an
    unchanged spec is a no-op.
    Exit: polish runs end to end on Harbor and two real specs, every rejection
    rule has a test that trips it, and DET holds with the lockfile in place.

W6. MEASURE THE POLISH
    MPOL: the W4 instrument and MQ, before and after polish, on the declared
    specs. Also re-run MU2 (model naming against the generators) and the
    handwritten B-model, because polish must not disturb naming.
    If polish does not move the W4 instrument, say so and keep the mechanism
    anyway if MSTAB and MQ justify it, or recommend dropping it if they do not.
    Exit: MPOL reported with both numbers, and a plain recommendation to keep or
    drop, argued from cells.

W7. REGRESSION SWEEP AND THE HONEST PAGE
    Re-measure everything the campaign could have disturbed: the four claims,
    M3C by band, MD, MN, MI, MU2, DET, and the cold-start time. Then write
    `experiments/polish/REPORT.md`: what the input measurement showed, which
    additions worked, what the lockfile bought, what polish bought, and what it
    cost. Update docs/limitations.md, docs/config.md for every new knob, and any
    public copy.
    Exit: nothing regressed, every new knob documented with its default, and no
    public sentence outruns a cell.

W8. THE ADOPTION LEFTOVERS, NOW THAT THE LOCKFILE EXISTS
    Two items that were waiting on W3:
      a) package metadata emission so the kit is installable: `exports`,
         `engines`, `types` on every leaf, `py.typed`, a real `pyproject`, and
         whatever else PKG-01 through PKG-08 require. Re-run the rubric and
         report which PKG rules now pass.
      b) a `lockstep upgrade` path: when the generator changes, show the customer
         a diff of what would change, let them accept per unit, and never change
         a frozen unit without that acceptance.
    Exit: PKG rules measured again, upgrade path demonstrated on a kit generated
    before the change.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Publishing, opening the repository, adding an execution language.
- Letting the model touch anything but prose.
- Re-running or rebuilding the closed aesthetic panel.
- Any change that trades a conformance claim for prose quality.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which metric it moves.
3. Build test first. Every rejection rule and every freeze rule gets a test that
   fails when the rule is removed.
4. Verify: pnpm check, the specific test, re-measure what you claim.
5. Commit. Log the cycle with before and after numbers and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

The two results that would make this campaign worth it, in order: the lockfile
makes a regenerate safe for a customer's call sites, and the input measurement
tells us whether aesthetics was ever ours to fix. Polish itself is third. If
polish turns out to add nothing, say so and keep the freeze.
