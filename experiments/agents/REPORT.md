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

A later code-mode session ran the 20 tasks through generated `search` and `execute` against the Harbor reference server. Completion 20/20. Tools stayed at two. See `mcp-session.md`.

Polar-slice (second real spec) ran 10 tasks the same way against the polar-slice reference server. Completion 10/10. Search for a missing operation id returned empty. See `polar-slice-session.md`.

Claim 3: Harbor execute JSON equals the SDK for customer get and list. A 404 through `callTool` is `isError: true`. Unknown tool and missing code stay protocol errors.
