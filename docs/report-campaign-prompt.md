Run the LOCKSTEP REPORT CAMPAIGN in /Users/efebarandurmaz/oss/lockstep.

Read AGENTS.md, DECISIONS.md, docs/kit-campaign-prompt.md, docs/kit-continuation-prompt.md,
and CAMPAIGN.md including every STEERING line, before your first action. All of it
still binds. The kit work is paused, not cancelled; its ranked gate list stays in
CAMPAIGN.md and resumes after this campaign.

════════════════════════════════════════════════════════
WHY THIS CAMPAIGN
════════════════════════════════════════════════════════
Everything measured so far is internal. Nobody outside has seen anything. The
kit asks a company to adopt generated code, which is the most expensive request
we can make. There is a much smaller request that asks them for nothing: hand
them a report about their own API, built entirely from public data.

The deliverable is one page a stranger reads in two minutes, backed by an
evidence folder, that answers two questions they cannot answer today:

  1. How well can an agent use this API right now?
  2. Where do this API's spec and published clients disagree with the live wire?

The founder sends it. This campaign only builds and runs it.

════════════════════════════════════════════════════════
HARD RULES
════════════════════════════════════════════════════════
- Public data only. GET only against live third-party APIs, bounded and rate-limit
  aware. No login, no paywall, no terms violation, no write of any kind.
- Never send anything. No email, no DM, no issue, no post. Drafting outreach is
  not part of this campaign at all.
- Agent task scoring runs against a reference server built from their spec, never
  against their live API. Label it that way everywhere.
- No fabricated numbers. Every claim on the page links to the evidence file that
  produced it. If a measurement could not run, the page says so in place of the
  number.
- No composite badge whose parts are hidden. A single "readiness score" is only
  allowed if every component is printed next to it with its own measured value.
- Redaction stays on. No token, secret, or private data ever reaches a written
  artifact.
- If a target has no public spec, the report says that and stops. That is a
  finding, not a failure.
- Conventional single-sentence commits, no em dashes in repo text, pnpm check
  green before every commit.

════════════════════════════════════════════════════════
STATE
════════════════════════════════════════════════════════
Append a "## Report campaign" section to CAMPAIGN.md with the same discipline as
before: metric table, gate checklist, work log with hashes, BLOCKED, and the
STEERING section a human reviewer writes into. Read STEERING every cycle.

════════════════════════════════════════════════════════
GATES
════════════════════════════════════════════════════════

R1. THE REPORT CONTRACT, WRITTEN BEFORE ANY CODE
    Write docs/report-spec.md. For each section: what it claims, exactly what is
    measured, what data source, what it explicitly does NOT claim, and how a
    reader can reproduce it. Sections, at minimum:
      a) Agent surface today. Does a public MCP server or agent-facing surface
         exist for this API. Evidence: their docs, their repos, registries.
      b) Catalog cost. Tokens for a naive one-tool-per-endpoint server versus the
         code-mode surface, measured on their real operation count.
      c) Agent task completion. N tasks derived from their own IR, run through
         the generated code-mode surface against a reference server built from
         their spec. Report completed over attempted, and say plainly that this
         is a reference server, not their production API.
      d) Spec truth. Live GET responses judged against their spec: missing
         required fields, type and nullability disagreements, fields the wire
         returns that the spec never names.
      e) Client coverage. If a published SDK exists, how many of the spec's
         operations it exposes, and which are missing.
    Exit: the file exists, every section has a measurement and a non-claim, and
    no section depends on data we cannot get from the public web.

R2. ONE COMMAND
    `lockstep report <name> --spec <url> [--sdk <npm-or-pypi>] [--base-url <url>]`
    writes `experiments/reports/<name>/` containing the page, the evidence files,
    and a machine-readable results.json. It must run start to finish on a target
    that was never configured, and it must degrade honestly: a section that could
    not run prints why.
    Exit: the command runs cold on one public API and the folder is complete.

R3. GENERALIZED AGENT TASK SCORING
    Today the bakeoff is hand-written for Harbor and a Polar slice. Derive the
    task list from the target's IR instead: read a resource, list with a filter,
    follow a cursor, fetch a nested resource, handle a missing record, and so on.
    The same generator produces tasks for any spec.
    Exit: task scoring runs on three different specs with no hand-written tasks,
    and the derivation rule is documented in report-spec.md.

R4. THE PAGE
    One page. A reader who knows nothing about Lockstep understands in two
    minutes what is measured, what was found, and what it would cost them to
    ignore it. Every number links to its evidence file. No marketing voice, no
    adjectives, no em dashes. The last line states plainly what Lockstep would do
    about it, once, without pressure.
    Exit: the page renders standalone from the folder, contains zero unsourced
    claims, and a seeded fake finding is caught by a test that compares page
    numbers to results.json.

R5. THREE REAL TARGETS
    Run the whole thing end to end on three real companies with public specs and
    published SDKs. Choose from the frozen panel list already in CAMPAIGN.md so
    the choice cannot be shopped, and record why any target was skipped.
    Exit: three complete folders in experiments/reports/, each with its evidence,
    each reproducible by re-running the command.

R6. LIMITS AND THE HONEST PITCH LINE
    Update docs/limitations.md with what the report cannot see (private APIs,
    write paths, webhooks, streaming, anything behind auth). Write one paragraph
    in docs/gtm/ describing what the report is and is not, matching exactly what
    the code produces.
    Exit: no sentence anywhere promises more than a folder demonstrates.

════════════════════════════════════════════════════════
BLOCKED FOR THE HUMAN (do not decide these yourself)
════════════════════════════════════════════════════════
- The free versus paid line. Write the question into BLOCKED with the options you
  see, and stop. Pricing is the founder's call.
- Whether any report is ever sent, and to whom.
- Opening the repository or publishing to npm.

════════════════════════════════════════════════════════
CYCLE PROTOCOL
════════════════════════════════════════════════════════
1. Read CAMPAIGN.md including STEERING. Take the lowest open gate.
2. Write one sentence: what you will attempt and what it should produce.
3. Build test first. Every measurement lands with a test that fails when the
   measurement breaks, and with a false-positive test where one applies.
4. Verify: pnpm check, plus a real run of the thing you just built.
5. Commit. Log the cycle with the hash and what the run produced.
6. Blocked: write it to BLOCKED with what would unblock it, and move on.

Stop when all six gates are closed, then write the final entry: what the three
folders show, what the report cannot see, and the single next thing only a human
can do.
