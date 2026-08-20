# Finding quality

Goal: few, trustworthy, actionable findings. Not maximum findings.

Score each finding after customer review. 1 = no, 3 = yes.

| Finding | Technical correctness | Customer relevance | Severity accuracy | Reproducibility | Actionability | Keep? |
| --- | --- | --- | --- | --- | --- | --- |
| Harbor F01 email null | 3 | n/a, reference | 3 | 3 | 3 | yes, demo |
| Harbor F02 stale shipment path | 3 | n/a, reference | 3 | 3 | 3 | yes, demo |
| Harbor F03 status → state | 3 | n/a, reference | 3 | 3 | 3 | yes, demo |
| Harbor F04 dropped cursor | 3 | n/a, reference | 3 | 3 | 3 | yes, demo |

Customer rows start empty. Do not invent them.

## Rubric

- Technical correctness: HTTP and the client really disagreed.
- Customer relevance: they said it matters.
- Severity accuracy: they agreed with critical / high / medium.
- Reproducibility: they could rerun `reproduce.sh` with an env token.
- Actionability: they knew what to change.

If a finding is technically correct and they call it noise, it is still a miss for the $5k product.
