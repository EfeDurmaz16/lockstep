Run the LOCKSTEP SEMANTIC LAYER CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, docs/dx-spec.md, docs/kit-continuation-prompt.md,
and CAMPAIGN.md including every STEERING line, before your first action. All of
it still binds.

════════════════════════════════════════════════════════
THE PROBLEM THIS SOLVES
════════════════════════════════════════════════════════
The generator knows structure and not meaning. It reads paths, methods, and
schemas, then emits `postV1PaymentIntentsIdCapture`. A human writes
`paymentIntents.capture`. The K14 blind panel lost 10 of 13 pairs and the
reviewers' own words name four causes: raw operation ids as method names, no
per-method docs or examples, generic instead of domain error types, and a
uniform template that reads as machine output.

Those are not taste. They are the visible symptom of a missing compile stage:

    OpenAPI -> structural IR -> SEMANTIC PASS -> naming and shape policy -> emitters

The semantic pass assigns each operation a role and an entity, and that is what
naming, error types, examples, agent tasks, and scenarios should all be derived
from.

The training data already exists and has never been used for learning.
`lockstep adapt` maps IR operations onto a published SDK's methods by HTTP method
and path. Run it across the vendor packages already installed under
`experiments/dx-score/vendor/node_modules` and every match is a labeled pair:
what the spec calls an operation, and what a human chose to call it.

════════════════════════════════════════════════════════
BINDING RULES
════════════════════════════════════════════════════════
- DETERMINISM IS A PRODUCT REQUIREMENT. The same spec must produce byte-identical
  output on every run. `regenerate` and drift detection depend on it. No language
  model may sit in the generation path. A model may DRAFT an overlay that a human
  accepts; the accepted result freezes into `lockstep.yaml` and the generator
  reads only the frozen file.
- Learn patterns, never copy content. Deriving naming statistics and role
  conventions from installed packages is fine. Emitting a vendor's source lines,
  doc prose, or comments into our output is not. If an emitted string can be
  traced to a specific vendor's text, it is a bug.
- The role list is CLOSED and small, on the order of fifteen entries. This is a
  classification pass, not a general ontology. If you find yourself designing a
  taxonomy of the world, stop and write to BLOCKED.
- Train and test vendors are declared in S1 BEFORE any rule is written, and never
  re-split after seeing a result. Rules are derived from the train split only.
- Every claim of improvement is measured on the held-out split.
- pnpm check green before every commit, conventional single-sentence commits, no
  em dashes in repo text, tokens never written to disk.

════════════════════════════════════════════════════════
METRICS
════════════════════════════════════════════════════════
  MN   held-out naming agreement: share of operations where our generated method
       name equals the human SDK's method name for the same HTTP method and path.
       Baseline measured in S1, before any change. Expect it to be low. Report it
       split by provenance family as well as overall: agreement against
       handwritten SDKs is the number that matters, agreement against generated
       SDKs mostly measures whether we resemble another generator.
  MNR  held-out role agreement: share of operations whose assigned role matches
       the role implied by the human method name (create/retrieve/list/action).
  MB   blind panel, re-run at the end on the frozen fifteen-pair list under the
       existing integrity rules. Currently 3 of 13.
  MD   DX rubric. Must not regress.
  M3C  four-claim conformance by size band. Must not regress.
  M4   pnpm check green.
  DET  determinism: generating the same spec twice produces identical bytes.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

S1. BUILD A STRATIFIED CORPUS, THEN MEASURE THE BASELINE
    Thirteen vendors is enough pairs but not enough diversity. Most modern SDKs
    are themselves generated, so training on them and testing on them would learn
    a competitor's conventions rather than human craft. Before mining, expand and
    stratify.

    Target around thirty vendors with both a public spec and a published
    TypeScript or Python SDK, labeled by PROVENANCE and DOMAIN:
      provenance: handwritten, stainless-generated, speakeasy-generated, other.
        Determine it from evidence (repo README, generator banner in the source,
        .stats.yml or similar), never by guessing, and record the evidence.
      domain: payments, communications, infrastructure, data, devtools, commerce,
        AI, other.
    The handwritten family must be well represented; candidates include Stripe,
    Twilio, Slack, GitHub, Shopify, SendGrid, Mailgun, Dropbox, Box, Asana.
    Train and test splits must each contain every provenance family. A split that
    trains on generated SDKs and tests on generated SDKs proves nothing; say so
    in the report if the data forces it.

    Then run `adapt` across every installed vendor package. For each matched pair
    record: HTTP method, path, spec operationId, the human method path
    (namespace plus method), the vendor, and the match confidence. Write the
    dataset to `experiments/semantic/pairs.json` with a row count per vendor.
    Declare the train and test split in the same commit, chosen by a stated rule
    (for example alphabetical, first eight train, rest test), never by which
    vendors look favourable.
    Then measure MN and MNR with today's generator. No changes yet.
    Report pair counts three ways: per vendor, per provenance family, and per
    role class once S2 defines them. A role class with fewer than about thirty
    training examples is too thin to derive a rule from; mark it thin and leave
    its behaviour unchanged rather than inventing a rule on five samples.

    Exit: the dataset exists, the split is declared with both families present on
    each side, the per-family and per-vendor counts are published, and the
    baseline MN and MNR are in CAMPAIGN.md. If a vendor cannot be paired (no
    installable SDK, no mappable methods), record why and move on. If the whole
    corpus lands under a few hundred pairs, that shortfall is the finding and the
    campaign stops at S1 rather than deriving rules from thin data.

S2. THE ROLE PASS
    Derive a closed role list from the train split, not from imagination. For
    each role state the evidence: how many train pairs it covers and what path
    or method shape signals it. Implement `classify(ir)` returning a role, an
    entity, an optional parent, and a confidence. Print the residual: operations
    that fall into no role, with counts, because that residual is the honest
    limit of the pass.
    Exit: MNR measured on the held-out split, residual reported, and the role
    list documented in `docs/semantic-spec.md`.

S3. THE NAMING POLICY
    Turn role plus entity into a method name with deterministic rules derived
    from the train split: what humans do with HTTP verb prefixes, version
    segments, plural and singular forms, nested resources, and action suffixes.
    Keep the raw operationId available in the IR and in generated code comments
    so nothing is lost.
    Exit: MN measured on held-out and improved over the S1 baseline. If it does
    not improve, the policy is wrong; say so and revise rather than shipping it.

S4. DOMAIN ERROR TYPES
    Same method for errors. From the train vendors, extract the error class
    taxonomy and how status codes and error bodies map onto it. Emit domain error
    types the caller can branch on, keeping the existing named errors as the
    base. Every emitted error type lands with a behavioral test that produces it
    from a real HTTP status against a reference server.
    Exit: held-out agreement on error class naming reported, and the panel's
    third complaint has a concrete answer in the generated code.

S5. PER-METHOD DOCS AND EXAMPLES
    Every generated method carries a doc comment and a runnable example derived
    from the spec and the role. Examples run under the existing claim 4 machinery
    against the reference server and must produce the documented output.
    Exit: claim 4 still passes everywhere, and a method with a broken example
    fails the suite.

S6. THE HUMAN OVERLAY
    `lockstep.yaml` gains a naming overlay: a customer can rename any resource,
    method, or error type, and the generator obeys. A model may propose the
    overlay as a draft for a human to accept, but the generator reads only the
    frozen file. Add a determinism test: generate twice, compare bytes.
    Exit: DET passes, the overlay round-trips, and documentation explains that
    names are the customer's to own.

S7. RE-MEASURE EVERYTHING
    Re-run the blind panel on the frozen fifteen-pair list under the integrity
    rules already in STEERING: mechanical excerpt selection, three reviewers of
    different models, the handwritten question, no tuning after seeing results.
    Re-run the conformance bands and the rubric.
    Exit: MB, MD, M3C and MN reported together, every regression named, and the
    remaining panel losses re-taxonomised. State plainly which of the four K14
    causes are now closed and which survive.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN
════════════════════════════════════════════════════════
- Any change to what DECISIONS.md calls law.
- Introducing a model into the generation path, even behind a flag.
- Publishing, opening the repository, or adding an execution language.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and which metric it moves.
3. Build test first.
4. Verify: pnpm check, the specific test, and re-measure the metric you claim.
5. Commit. Log the cycle with before and after numbers and the hash.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

If MN does not improve on held-out data after S3, stop and report that the
learned naming approach failed. A negative result stated clearly is a success for
this campaign. Shipping a layer that does not move the number is not.
