# Harbor code-mode MCP session

Date 2026-08-21. Spec harbor. Agent used only generated `search` and `execute`. Tools: search, execute.

Completion 20/20.

| Task | Ask | Result |
| --- | --- | --- |
| t01 | Is the API up? | ok |
| t02 | List customers | ok |
| t03 | Fetch customer cus_1 | ok |
| t04 | Create a customer | ok |
| t05 | Set a phone to null | ok |
| t06 | List orders | ok |
| t07 | Get the next page of orders | ok |
| t08 | Filter paid orders | ok |
| t09 | Create an order | ok |
| t10 | Fetch an order | ok |
| t11 | Add a line item | ok |
| t12 | List line items | ok |
| t13 | Create a shipment | ok |
| t14 | Fetch a shipment | ok |
| t15 | Call list without a token | ok |
| t16 | Fetch a missing customer | ok |
| t17 | Create then fetch a customer | ok |
| t18 | List orders then fetch the first id | ok |
| t19 | Ship a paid order | ok |
| t20 | List cancelled orders | ok |

Fixes from the transcript: execute sandbox exposes `Client` and `options` so a no-token list is possible. Catalog verbs on orders are `listOrders` / `createOrder`, not `list` / `create`. Shipping a paid order mutates it to shipped, so create a fresh paid order first.

Tool count unchanged: search + execute.
