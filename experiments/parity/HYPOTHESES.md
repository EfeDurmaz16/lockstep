# Family 2 hypotheses

Ranked from the P1 table and the S7 family-2 words. Published before any emitter change. Baseline MB2 is 0/5. This page does not move that number. No emitter change. Do not start P3 until this cycle is committed.

The frozen picker still matches Polar to a model type and Anthropic to a reexport. Those vendor excerpts are not a call surface. A change that tries to look like a type file or a reexport is out. Learn patterns. Do not copy vendor source, comments, or prose.

Score is (expected panel effect) over (emitter cost). Effect is taken from S7 reviewer words where they exist, and from the P1 cell where they do not. Cost is the generate.ts work, plus DET and the four claims.

## Ranking

| Rank | Id | Candidate | Effect / cost | Cluster |
| --- | --- | --- | --- | --- |
| 1 | H-params | named exported parameter interfaces per method | high / medium | A |
| 2 | H-tells | no generator banner and no operationId comment in the visible surface | high / low | A |
| 3 | H-examples | filler examples and unindented inline bodies (S7 cause 2; not a prompt candidate) | high / medium | A |
| 4 | H-idents | shorter identifiers where the domain word already carries the meaning | high on one pair / medium | B |
| 5 | H-description | full spec description in the doc comment, not only the summary line | uncertain / low | later |
| 6 | H-order | conventional method order rather than spec order | low / low | later |
| 7 | H-blank | one blank line and one doc block per method, no denser | low / low | later |
| 8 | H-overloads | overloads for the common id-only call | not observed / medium | skip |
| 9 | H-return | named return types instead of generic wrappers | already ours / none | skip |
| 10 | H-composition | resource composition that reads like a property rather than a factory | already ours / none | skip |

## Cluster A

Shared mechanism: the thirty-line call surface stops announcing itself. Named parameter types, no `operationId` line, and examples that are not dummy JSON. One emitter change in P3. Two measured attempts, then stop.

Do not add leftover-name repair to this cluster. That is a naming pass, not the same mechanism.

### H-params

**Candidate.** named exported parameter interfaces per method
**Claim.** Reviewers ship the vendor when the 30-line excerpt shows a named params type and ship us when the same call inlines an unindented object or repeats a huge query type. S7 named this first. P1: OpenAI and Vercel are named exported identifiers; ours is inline. Polar prints the same inline query, with `| unknown` on several fields, on `list`, `paginate`, and `listAll`.
**Change.** Emit one exported type per method (or per shared query) and write `query?: BenefitGrantsListParams` in the resource field. Keep the type body later in the file. The picker only needs the name in the first 30 lines. Do not add `| unknown` to a field that already has a real union.
**Cost.** medium. One type-emit path in `generate.ts`. DET and claim 1 stay the check.
**Falsify.** After the change, re-measure P1. If the param-style cell is still "inline types" on OpenAI, Polar, or Vercel, the change missed the excerpt. Then re-run family 2. If MB2 stays 0/5, named params are not what those reviewers were voting on.

### H-tells

**Candidate.** no generator banner and no operationId comment in the visible surface
**Claim.** S7 cause 2: `operationId` comments read as dumped, not authored. P1 ours still prints `operationId: admin-api-keys-list` and `operationId: benefit-grants:list` in the resource window. The K14 anonymizer already strips `DO NOT EDIT` banners, so the banner half is already gone from what the panel sees.
**Change.** Stop writing the `operationId:` line in `tsSurfaceDoc` and the Python twin. Keep the id in the IR and in MCP search. Do not paste vendor doc prose in its place.
**Cost.** low. One emit site.
**Falsify.** Family-2 re-run. If reviewers still call the sample dumped after the line is gone, the tell was the inline type or the dummy example, not the id comment.

### H-examples

**Candidate.** filler examples and unindented inline bodies. S7 cause 2. Not one of the nine prompt candidates. Ranked because the same reviewers named it on OpenAI and Polar.
**Claim.** Dummy strings (`name_1`, `admin-api-key_1`) and a create body that breaks indentation are a handwritten tell. Vendor OpenAI shows a named call with `New Admin Key` and a fenced snippet.
**Change.** Emit examples that stay on one indented line, or drop the `@example` from the resource field when the body cannot fit. Do not copy vendor example text.
**Cost.** medium. `exampleValue` / `tsExampleArgs` plus the doc printer.
**Falsify.** Family-2 re-run. If MB2 stays 0/5 after named params and no `operationId`, and reviewers still cite dummy strings, this claim was true and the first change was incomplete. If they cite something else, this claim is false.

### H-idents

**Candidate.** shorter identifiers where the domain word already carries the meaning
**Claim.** A leftover IR name loses immediately. S7: Anthropic `ack-beta-true`, Cloudflare path-concat names. P1 Anthropic ours is still `ackBetaTrue`. Mean identifier length is mixed (OpenAI ours is shorter) so length itself is not the vote.
**Change.** Name the first alphabetical leftover the same way unique CRUD is named: a domain verb, not the raw operation id. Do not retarget the picker.
**Cost.** medium. Naming overlay / `nameOperation`. MN must not regress.
**Falsify.** Anthropic pair only. If the leftover name is gone and the family-2 majority still ships the vendor (their excerpt is a reexport plus errors), the name was not enough. Do not keep renaming.

P5 result: leftover name is gone (`ack`, not `ackBetaTrue`). Anthropic still lost. Polar's P4 majority did not hold (1 ours / 2 both). MB2 0/5. Do not keep renaming.

### H-description

**Candidate.** full spec description in the doc comment, not only the summary line
**Claim.** Uncertain. Vendor OpenAI and Vercel put more comment lines per method. More spec prose can also read as dumped. S7 did not ask for longer summaries. They asked to stop the filler.
**Change.** If tried, append `op` description after the summary, still without `operationId`.
**Cost.** low.
**Falsify.** If comment-density rises and MB2 does not, extra prose is not the vote. Do not put this in cluster A.

### H-order

**Candidate.** conventional method order rather than spec order
**Claim.** Weak. P1 OpenAI vendor is `create, retrieve`, not CRUD. Ours matches spec (`list, create, get`). Reviewers did not mention order.
**Change.** Sort the resource field list, get, create, update, delete, then actions.
**Cost.** low. Risk: DET byte change with no panel reason.
**Falsify.** If a family-2 re-run after cluster A still loses and a reviewer names order, try once. If no one names order, leave spec order.

### H-blank

**Candidate.** one blank line and one doc block per method, no denser
**Claim.** Weak. P1 OpenAI blank-line rhythm is the same: median 0. Not a difference the panel can use on that pair.
**Change.** Insert one blank line between method docs.
**Cost.** low.
**Falsify.** If the P1 cell is still "same" after we add blanks, the change missed the excerpt. If it differs and MB2 does not move, rhythm is not the vote.

### H-overloads

**Candidate.** overloads for the common id-only call
**Claim.** Not observed. P1 overloads are `none` on both sides for all five vendors. Adding them would be inventing a difference the frozen excerpts do not show.
**Change.** None in this campaign unless a later P1 re-measure shows overloads in the vendor window.
**Cost.** medium, and not justified.
**Falsify.** Already falsified as a P1 driver: no vendor excerpt in the set uses overloads.

### H-return

**Candidate.** named return types instead of generic wrappers
**Claim.** Already ours. P1 OpenAI: theirs `wrapper` (`APIPromise`), ours `named` (`Promise<AdminApiKey>`). Copying the generic wrapper would move us toward them on a cell we already win, and it is not what S7 named.
**Change.** None.
**Cost.** none.
**Falsify.** Already measured. Do not emit `APIPromise`.

### H-composition

**Candidate.** resource composition that reads like a property rather than a factory
**Claim.** Already ours. P1 ours is `property` on every pair (`foo: { ... }`). Theirs is `subclass` when the picker hits a resource class. S7 "nested admin resources" is a different claim: `client.admin.organization.adminAPIKeys` versus a flat `organizationAdminApiKeys`. Nesting is IR shape, high cost, MN risk. It is not this candidate.
**Change.** None for property-vs-factory. Do not chase nesting in cluster A.
**Cost.** none for this candidate. Nesting would be high.
**Falsify.** Already measured as property. A later pair that shows a factory on our side would reopen it.

## What P3 may touch

Cluster A only: H-params, H-tells, H-examples. One change. Re-measure MD, M3C, MN, DET, and the four claims before the panel. Then re-run the P1 table so those three cells move. Then P4.

H-idents waits. The Anthropic vendor excerpt is a reexport. Fixing the leftover name can still be right for the product. It is not the first cluster.

H-description, H-order, and H-blank wait. H-overloads, H-return, and H-composition are not observed or already ours.
