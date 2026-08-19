# Positioning and name

Date: 2026-08-20.

This file tests five lines against the pain evidence in [`pain.md`](pain.md). It then recommends keep or rename for Lockstep, with five replacement candidates if we rename.

Brand constraint from the brief: compiler or harness, not a marketing agency. Speakeasy, Fern, and Stainless are already the brand-forward names in this category. We should not join that set.

---

## What the evidence says the buyer already believes

From [`pain.md`](pain.md):

1. Surfaces drift. Stripe says keeping SDKs, CLI, reference, and changelog in sync is a "significant challenge" (2026-06-15).
2. Generators are distrusted. HN and OpenAPI Generator issues call output "horrific," "broken," "unusable," and "unsuitable for our production use."
3. The spec lies. APIContext (2024-08-01): 75% of tested APIs had at least one nonconformant endpoint.
4. Agents choke on dumped tools. Anthropic (2025-11-24): 55K tokens and 49% tool-selection accuracy on a large catalog. Speakeasy FAQ: drop-off at 30–40 tools. GitHub changelog (2025-10-29): they merged tools after shipping too many.
5. Agents also want a real CLI, not only MCP. HN (2026-02-28): CLI as "precision instruments," MCP as a "black box."

The sentence that matches all five is not "we generate SDKs." It is "every representation of the API agrees with reality."

---

## Five lines

Scoring is qualitative. Fit = does the line name the job the evidence describes. Tone = compiler/harness, not agency. Specificity = would a platform engineer know what we sell. Risk = easy to confuse with an existing vendor or a slogan.

### A. "Your API should not stop at HTTP."

| | |
| --- | --- |
| Fit | Weak. True, but it sells expansion (more surfaces), not agreement (those surfaces tell the truth). |
| Tone | Manifesto. Sounds like a launch post, not a compiler. |
| Specificity | Low. Could be GraphQL, gRPC, or a docs company. |
| Risk | Easy to read as "we also do MCP," which is what Speakeasy's current pricing page already leads with. |

Reject as the primary line. Keep as a supporting sentence on the For agents page.

### B. "We ship the SDK, CLI, MCP, and tests your API deserves."

| | |
| --- | --- |
| Fit | Medium. Names the kit. "Deserves" is taste language, not a test. |
| Tone | Studio / agency. "Your API deserves" is the sentence a branding shop writes. |
| Specificity | High on deliverables, low on the harness. |
| Risk | Competes head-on with Speakeasy and Fern on the same noun list (SDK, CLI, MCP). |

Reject as the hero. Use the noun list in the product section, without "deserves."

### C. "One API. Every surface. One conformance suite."

| | |
| --- | --- |
| Fit | Strong. Matches Stripe's pipeline problem, generator distrust, and the Python-lies demo. |
| Tone | Compiler. One IR, many backends, one test oracle. |
| Specificity | High. A platform engineer can picture CI. |
| Risk | "Conformance" is a precise word. Some buyers will hear "compliance." Mitigate with one concrete example: "TypeScript passes, Python fails, we open the PR." |

Recommend.

### D. "Your SDKs should agree with your API."

| | |
| --- | --- |
| Fit | Strong on drift. Silent on CLI, MCP, and agents. |
| Tone | Good. Short. Engineering. |
| Specificity | High for SDK teams, incomplete for the full kit. |
| Risk | Sounds like Pact / contract testing, which buyers already have a mental bucket for. |

Keep as the outbound subject line for SDK-reliability emails. Do not make it the company line. It undersells MCP and CLI, which the thesis includes.

### E. "Make your API native to developers and agents."

| | |
| --- | --- |
| Fit | Medium. Names both consumers. "Native" is vague. |
| Tone | Product-marketing. Adjacent to "agent-ready," which every docs vendor now claims (Fern's pricing page lists "MCP server" and `/llms.txt`). |
| Specificity | Low. Does not mention tests, drift, or repair. |
| Risk | Crowded. Mintlify, Fern, Speakeasy, and Scalar all sell agent-facing docs and MCP.

Reject as the hero.

---

## Recommendation

**Use C as the company line:**

> One API. Every surface. One conformance suite.

Supporting sentence, not a slogan:

> If TypeScript works and Python lies, CI fails and we open a PR on the broken client.

Why C wins:

- It is the only line that names both the kit (every surface) and the differentiator (one suite).
- It does not use "deserves," "native," or "transformation."
- It maps to a compiler story: OpenAPI in, IR, generated backends, one oracle.
- It is easy to demo. The Python-lies report is the ad.

Secondary lines, assigned:

| Use | Line |
| --- | --- |
| Homepage hero | C |
| Outbound, SDK-heavy prospect | D |
| For agents page deck | A, then C |
| Proposal cover | C plus the TypeScript / Python sentence |

Do not lead with B or E on the website.

---

## Name: keep Lockstep

**Keep Lockstep.**

Reasons:

1. It is already an engineering word. Lockstep means "in exact time" or "in agreement." That is the product.
2. It does not sound like a branding agency or a DX consultancy (Yalla, DevRel Base, "Growth").
3. It does not collide with Speakeasy / Fern / Stainless / Scalar, all of which are material or place names used as brands.
4. It is easy to say in a sentence: "the clients stay in lockstep with the API."
5. Domain and GitHub risk is real (Lockstep is also an AR/AP company). That is the main argument for a rename, not taste.

Rename only if a trademark search on the payments company makes the name unusable in the US. Run that search before printing anything. This file does not perform a legal clearance.

---

## Five rename candidates

If Lockstep is blocked, pick from this list. All are workshop / measurement words. None are agencies.

| Name | Why | Risk |
| --- | --- | --- |
| **Jig** | A jig holds a workpiece in a fixed position so every copy comes out the same. That is the harness. Short. Speaks to manufacturing, not marketing. | Common English word. Crowded GitHub search. |
| **Assay** | An assay tests composition and purity. The conformance suite is an assay of each surface against HTTP. | Science-lab feel. Some will hear "essay." |
| **Datum** | A datum is the reference face everything is measured from. HTTP is the datum. Spec, SDK, CLI, and MCP are measured to it. | Plural "data" confusion. Quiet brand. |
| **Caliper** | A measuring instrument. Fits "we compare surfaces." Visual mark is obvious (two jaws). | Hardware-store generic. Longer to say. |
| **Collet** | The sleeve on a lathe that grips and centers the work. Compiler-adjacent, almost nobody in SaaS uses it, so it is ownable. | Most people will not know the word. That can be a feature. |

Order if we must rename: **Jig**, then **Datum**, then **Collet**. Assay is the best if we want the product to sound like a test lab. Caliper is the weakest (generic).

Do not use: Cadence, Concord, Parity (taken or soft), Harness (generic), Forge / Anvil (agency-metal cliché), anything with "DX," "Labs," or "Studio" in the legal name.

Working repo name can stay `lockstep` even if the public name changes. Do not bikeshed the folder.

---

## Lines we will not print

- "AI-ready APIs"
- "The future of developer experience"
- "Unlock your API"
- "Delight your developers"
- Fake customer quotes
- Any metric not in `pain.md` or `pricing.md`

---

## Decision

| Item | Choice | Confidence |
| --- | --- | --- |
| Hero line | One API. Every surface. One conformance suite. | High (fits evidence) |
| Name | Keep Lockstep unless trademark blocks it | Medium (legal unknown) |
| First rename | Jig | Medium (taste) |
| Category phrase | Conformance harness for API surfaces | High |
| Category we refuse | "DX agency" as the public noun. Sell a kit and a harness. The studio is how we deliver, not what we are. | High |
