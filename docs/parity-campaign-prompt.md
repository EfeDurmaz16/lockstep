Run the LOCKSTEP PARITY CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, docs/dx-spec.md, docs/semantic-spec.md,
docs/compare-spec.md, and CAMPAIGN.md including every STEERING line, before your
first action. All of it still binds. Finish C7 first if the compare campaign is
not closed; this campaign starts after it.

════════════════════════════════════════════════════════
THE TARGET
════════════════════════════════════════════════════════
The blind panel says we lose 0 of 5 to commercial generators (Stainless and
Speakeasy output) and 0 of 2 to mature handwritten SDKs. The second loss is
cheap to accept. The first is not, because a buyer comparing generators compares
exactly those, and their output is generated too. "Generated code reads as
machine output" cannot explain a loss to another generator. Something specific
about their thirty lines reads better than ours, and nobody has looked.

Primary goal: family 2 (commercial generators) from 0/5 to at least 3/5.
Secondary: report family 3 (handwritten) whatever it does, without chasing it.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- The panel stays frozen: same vendor list, same 30+30 excerpt rule, three
  reviewers of different models, the handwritten question, per-reviewer spread,
  no tuning after seeing results.
- Change the product, never the instrument. Every product change is declared
  before the re-run and reported with both numbers.
- Learn patterns, never copy content. Reading a competitor's output to find
  structural differences is fine. Emitting their source lines, comments, or doc
  prose is a bug, and any emitted string traceable to their text fails the gate.
- Determinism holds: same spec, same bytes, no model in the generation path.
- Every emitter change keeps M3C, MD, MI, MN and the four claims from
  regressing. A parity win bought with a conformance loss is not a win.
- pnpm check green before every commit. Conventional single-sentence commits.
  No em dashes in repo text.
- Do not run more than two measured attempts on any single hypothesis. Two
  rounds is the edge of teaching to the test; the reviewer already crossed it
  once with the pagination rename and reverted.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  MB2   panel wins against family 2. Baseline 0/5. Target at least 3/5.
  MB3   panel wins against family 3. Baseline 0/2. Reported, not chased.
  MBHW  the handwritten question: share of decided votes naming ours as
        handwritten. Baseline 3 percent (1 of 31 decided). This is the honest
        signal that our output stopped announcing itself.
  MD    DX rubric. No regress.
  M3C   four claims by size band. No regress.
  MN    handwritten naming agreement. No regress.
  M4    pnpm check green.
  DET   generate twice, identical bytes.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

P1. THE STRUCTURAL DIFF NOBODY HAS DONE
    For each family 2 vendor already installed (OpenAI, Cloudflare, Anthropic
    for Stainless; Polar, Vercel for Speakeasy), take the exact excerpt the
    frozen picker would take, and place our excerpt for the same spec beside it.
    Then enumerate every structural difference mechanically, not impressionistically.
    Measure at minimum:
      - lines per method, and the ratio of doc lines to code lines
      - whether parameter objects are named exported interfaces or inline types
      - number of exported types per resource module
      - presence and shape of method overloads
      - method ordering, and whether it follows the spec or a conventional order
      - return type: named domain type, generic wrapper, or unknown
      - the first ten lines of the file: banner, imports, class, or comment
      - blank-line rhythm and whether methods are visually separated
      - identifier casing and length distribution
      - how the resource is composed onto the client (property, getter, subclass)
      - whether errors are referenced from the resource module at all
      - comment density and whether comments restate the signature or add facts
    Deliver `experiments/parity/DIFF.md`: one table per vendor, one row per
    dimension, three columns (theirs, ours, difference). No conclusions yet.
    Exit: every dimension measured for all five vendors, with the raw excerpts
    committed next to the table.

P2. HYPOTHESES, RANKED AND FALSIFIABLE
    From P1, write the differences that could plausibly drive a ship vote, each
    as a falsifiable hypothesis with the change it implies and its cost. Rank by
    (expected panel effect) over (emitter cost). Publish the ranking before
    changing anything, so the order is auditable.
    Candidates to consider, none of them assumed true:
      - named exported parameter interfaces per method
      - full spec description in the doc comment, not only the summary line
      - overloads for the common id-only call
      - conventional method order rather than spec order
      - no generator banner and no operationId comment in the visible surface
      - named return types instead of generic wrappers
      - one blank line and one doc block per method, no denser
      - resource composition that reads like a property rather than a factory
      - shorter identifiers where the domain word already carries the meaning
    Exit: `experiments/parity/HYPOTHESES.md` with the ranking and the reasoning.

P3. FIX THE TOP CLUSTER
    Implement the highest-ranked hypotheses that share a mechanism, as one
    coherent emitter change. Every change lands with a test. Re-measure MD, M3C,
    MN, DET and the four claims before touching the panel.
    Exit: the emitter change is in, nothing regressed, and the diff table from
    P1 is re-run so the structural gap is visibly smaller.

P4. RE-RUN THE PANEL ON FAMILY 2 ONLY
    Same frozen rules. Report MB2 and MBHW next to the baseline. If the number
    did not move, say so plainly and go back to P2 for the next-ranked cluster,
    once. If it moved, keep going to the next cluster only while the previous
    cluster's gain held.
    Exit: MB2 measured, both numbers on the record, taxonomy of remaining losses
    in the reviewers' own words.

P5. THE SECOND CLUSTER, IF EARNED
    Only if P4 showed movement. Same shape as P3 and P4.
    Exit: MB2 re-measured, or a written decision that the remaining gap is not
    worth another cycle.

P6. THE HANDWRITTEN READ
    Re-run family 3 with the same frozen rules, once, at the end. Do not tune
    anything for it. Report MB3 and MBHW. If the changes made for family 2 also
    moved family 3, that is a finding worth stating; if not, that is equally a
    finding.
    Exit: MB3 reported with its taxonomy.

P7. WHAT PARITY DID AND DID NOT BUY
    One page. MB2, MB3 and MBHW before and after. Which hypotheses were
    confirmed, which were refuted, and which were never tested and why. The
    emitter changes that shipped and the ones that were reverted. Then the
    honest sentence: what a reader can now say about how our output compares to
    a commercial generator's, with nothing in it that a cell does not support.
    Update docs/limitations.md and any public copy to match.
    Exit: the page exists and no public sentence outruns a measurement.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Any change to DECISIONS law, a model in the generation path, publishing,
  opening the repository, or adding an execution language.
- Abandoning an axis because we do badly on it.
- Any change that trades conformance for aesthetics.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which metric it moves.
3. Build test first.
4. Verify: pnpm check, the specific test, and re-measure what you claim.
5. Commit. Log the cycle with before and after numbers and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

Stop when MB2 reaches the target, or when two consecutive clusters fail to move
it. A campaign that ends with "we found the differences, fixed the ones that
mattered, and the rest did not move the number" is a success. Chasing the last
pair is not.
