Run the LOCKSTEP DOGFOOD CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, CAMPAIGN.md including every STEERING line, and
experiments/rival/SCORECARD.md, before your first action. All of it binds.

════════════════════════════════════════════════════════
WHY
════════════════════════════════════════════════════════
Six campaigns measured this product from every angle we could invent. The
position is defensible: naming tied with commercial generators, the four-claim
proof unique, the lockfile making a regenerate safe, conformance 22/24 on small
specs. What has never happened is someone using it.

There are real APIs on this machine, owned by the same person who owns this
repo. Using Lockstep on them is the first honest user test available, it needs
no sales conversation, and it will surface in a day what no measurement has.

The deliverable is not a green run. It is a FRICTION LOG: every place the tool
confused, blocked, or embarrassed its own author. A campaign that ends with
"everything worked" has failed, because it means nobody really used it.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- Never modify another repository. Read it, generate into a scratch directory
  outside it, and report. If a change to another repo looks worthwhile, write it
  to BLOCKED as a proposal for the founder.
- No secrets on disk, no tokens in reports, no live writes to any third-party or
  first-party production API. GET only against anything live, and prefer a
  reference server built from the spec.
- The four claims, M3C, MD, MN, MU2, MSTAB and DET must not regress from any fix
  this campaign makes.
- Declare selection criteria BEFORE scoring candidates. Never pick a target
  after seeing which one would look good.
- Record friction verbatim, in the words of the moment, not summarised
  afterwards into something tidier.
- pnpm check green before every commit. Conventional single-sentence commits.
  No em dashes in repo text.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  DFK   kit dogfood: minutes from a cold start to a kit its owner would actually
        import, and how many manual interventions were needed on the way.
  DFM   maintenance dogfood: findings produced against a repo that already ships
        SDKs, split into real client defects, spec defects, and harness defects.
  FRIC  the friction log: count of distinct frictions, each classified as
        blocker, workaround, or annoyance, each with the exact command and
        message.
  FIXED share of blockers closed by the end of the campaign.
  Everything else: no regress.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

D1. INVENTORY THE MACHINE, IN PARALLEL
    Fan out subagents, one per candidate directory, over `~/oss` and the home
    directory project folders. Known candidates to check first: `pay`, `pay-kit`,
    `polar`, `catena`, and anything named for Sardis, OSP, FIDES, OAPS,
    Switchboard, Agentbox, Aspendos, or Meridian. Look beyond those; the list is
    a starting point, not a limit.
    For each repo record, from evidence not memory:
      - does a machine-readable API description exist (OpenAPI, or a framework
        that can emit one), and where
      - how many operations, roughly
      - does the repo already ship one or more client SDKs, and in which
        languages
      - is there a runnable local server or a public sandbox
      - who owns it and whether it is the founder's own
    Deliver `experiments/dogfood/INVENTORY.md`, one row per repo, plus a note
    for every repo checked and rejected with the reason.
    Exit: the inventory exists and every candidate directory is accounted for.

D2. DECLARE THE CRITERIA, THEN PICK TWO
    Write the selection criteria first, then apply them. Pick exactly two:
      - one KIT target: the founder's own API with a usable description and no
        published SDK, where generating the kit is a real gain
      - one MAINTENANCE target: a repo that already ships SDKs, where the job is
        verifying them rather than replacing them. `pay-kit` is the obvious
        candidate if it ships SDKs in several languages, because that is exactly
        the segment where our aesthetic and packaging weaknesses do not apply.
    Exit: two targets named, criteria published before the scores, rejected
    candidates listed with reasons.

D3. THE KIT DOGFOOD, USED NOT JUST GENERATED
    Generate the kit into a scratch directory. Then actually use it: write a
    small program that performs three real tasks against a reference server
    built from that spec, import the generated client the way its owner would,
    run `lockstep check`, install the CI workflow into the scratch copy, and run
    the MCP surface with a subagent that has only that surface.
    Time it. Count every manual intervention: every file you had to hand-edit,
    every flag you had to discover, every error whose message did not tell you
    what to do.
    Exit: DFK recorded with the intervention count, and the scratch kit kept as
    evidence.

D4. THE MAINTENANCE DOGFOOD
    On the maintenance target, run the audit path against the SDKs it already
    ships: draft adapters with `lockstep adapt`, run the four claims where the
    machinery allows, and run `trust` against the spec. Compare only what we can
    execute, which is TypeScript and Python; for every other language in the
    repo, record it as NOT COVERED with the language named, because that gap is
    itself a finding about our product.
    Classify every finding as a real client defect, a spec defect, or a harness
    defect. Do not report a harness defect as a client defect; that mistake has
    already happened twice in this project.
    Exit: DFM recorded with the three-way split, and the uncovered languages
    counted.

D5. THE FRICTION LOG, THE ACTUAL DELIVERABLE
    `experiments/dogfood/FRICTION.md`. One entry per friction:
      - what you were trying to do
      - the exact command
      - the exact output or error
      - classification: blocker, workaround, annoyance
      - what a first-time user would have done at that moment
    Include the small humiliating ones: a confusing flag name, a message that
    says what failed but not what to do, a default that was wrong, a doc that
    lied. Those are the ones that lose users.
    Exit: FRIC counted and classified, nothing summarised away.

D6. FIX THE BLOCKERS
    Fix every blocker, in descending order of how early a new user would hit it.
    Each fix lands with a test. Workarounds and annoyances get fixed only if the
    fix is small; otherwise they go into a ranked backlog with size estimates.
    Re-run D3 end to end after the fixes and report DFK again.
    Exit: FIXED reported, DFK before and after, no regression anywhere.

D7. THE LANGUAGE QUESTION, MEASURED NOT IMPLEMENTED
    If the maintenance target ships languages we cannot execute, the founder has
    asked what adding one would take. Answer it with numbers, and implement
    nothing.
    Separate the two things clearly, because DECISIONS treats them differently:
      - EMITTING a new language surface is allowed today and already happens for
        Go, labeled outside the conformance guarantee
      - EXECUTING a new language, so the four claims cover it, is refused by
        DECISIONS until a paying customer requires it
    For the single most valuable candidate language in that repo, estimate: what
    the emitter costs, what the harness costs (running it, recording its wire,
    comparing bodies, loading a published package), what the adapter costs, and
    what ongoing maintenance costs per release. Cite the existing Go emitter and
    the Python harness as the two reference points, since both already exist.
    Exit: a costed page in `experiments/dogfood/LANGUAGE.md`, a recommendation,
    and a BLOCKED entry saying the decision is the founder's.

D8. THE REPORT
    `experiments/dogfood/REPORT.md`: DFK before and after, DFM with its split,
    the friction log summarised by class with the full log linked, what was
    fixed, what is backlogged with sizes, and the language costing. Then one
    honest paragraph: would the founder, knowing everything he now knows, use
    this on his own API tomorrow, and if not, what single thing stops him.
    Exit: the page exists, docs/limitations.md matches anything it revealed, and
    the backlog is ranked.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Modifying any repository other than this one.
- Adding an execution language, publishing, or opening the repository.
- Any live write to a first-party or third-party API.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which metric it moves.
3. Build test first for anything that changes this repo.
4. Verify: pnpm check, the specific test, re-measure what you claim.
5. Commit at the end of every gate. Log the cycle with numbers and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

Use subagents freely for D1 and for the per-target work; they inherit every
binding rule above, especially never modifying another repository. Keep one
writer for CAMPAIGN.md so the log does not race.

A campaign that reports zero friction has not dogfooded anything. Look harder.
