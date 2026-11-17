# Polar-slice code-mode MCP session

Date 2026-11-17. Spec polar-slice. Agent used only generated `search` and `execute`. Tools: search, execute.

Completion 10/10.

| Task | Ask | Result |
| --- | --- | --- |
| p01 | Find the customer list operation | ok |
| p02 | Fetch the first seeded customer | ok |
| p03 | List products | ok |
| p04 | Fetch the first seeded product | ok |
| p05 | List orders then fetch the first id | ok |
| p06 | Search for a name that is not in the catalog | ok |
| p07 | Call health without inventing a path | ok |
| p08 | Create a customer then fetch it | ok |
| p09 | List checkouts | ok |
| p10 | Fetch the first seeded order | ok |

Second real spec. HTTP is the polar-slice reference server, not Polar sandbox.

Search for a missing operation id returns empty. Tool count unchanged: search + execute.
