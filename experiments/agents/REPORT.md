# Agent bakeoff

Harbor reference API. 20 scripted tasks. No paid LLM was run.

Question: do generated CLI, `--json`, skills, or MCP expose the operation a scripted agent would need?

This measures discoverability, not model skill.

| Surface | Tasks exposed |
| --- | ---: |
| Raw HTTP / OpenAPI | 20 / 20 |
| CLI | 20 / 20 |
| CLI --json | 20 / 20 |
| Skills | 20 / 20 |
| MCP tools | 20 / 20 |

| Task | HTTP | CLI | JSON | Skills | MCP |
| --- | --- | --- | --- | --- | --- |
| Is the API up? | yes | yes | yes | yes | yes |
| List customers | yes | yes | yes | yes | yes |
| Fetch customer cus_1 | yes | yes | yes | yes | yes |
| Create a customer | yes | yes | yes | yes | yes |
| Set a phone to null | yes | yes | yes | yes | yes |
| List orders | yes | yes | yes | yes | yes |
| Get the next page of orders | yes | yes | yes | yes | yes |
| Filter paid orders | yes | yes | yes | yes | yes |
| Create an order | yes | yes | yes | yes | yes |
| Fetch an order | yes | yes | yes | yes | yes |
| Add a line item | yes | yes | yes | yes | yes |
| List line items | yes | yes | yes | yes | yes |
| Create a shipment | yes | yes | yes | yes | yes |
| Fetch a shipment | yes | yes | yes | yes | yes |
| Call list without a token | yes | yes | yes | yes | yes |
| Fetch a missing customer | yes | yes | yes | yes | yes |
| Create then fetch a customer | yes | yes | yes | yes | yes |
| List orders then fetch the first id | yes | yes | yes | yes | yes |
| Ship a paid order | yes | yes | yes | yes | yes |
| List cancelled orders | yes | yes | yes | yes | yes |

Conclusion: CLI and MCP expose the same Harbor operations the IR already has.
Skills mention paths. That is not evidence that a model does the task better.
Stop investing in agent surfaces until a real model bakeoff is funded.
