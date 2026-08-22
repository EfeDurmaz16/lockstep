# orders

Use this command family when the task is about order records.

- `orders list`: GET /v1/orders - List orders
- `orders create`: POST /v1/orders - Create an order
- `orders get`: GET /v1/orders/{id} - Fetch an order
- `orders list`: GET /v1/orders/{id}/items - List line items
- `orders items`: POST /v1/orders/{id}/items - Add a line item

Prefer `--json` for agents. Use `--jsonl` for lists.
Do not invent identifiers. If a required path parameter is missing, ask.
