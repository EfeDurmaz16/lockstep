# customers

Use this command family when the task is about customer records.

- `customers list`: GET /v1/customers - List customers
- `customers create`: POST /v1/customers - Create a customer
- `customers get`: GET /v1/customers/{id} - Fetch a customer
- `customers update`: PATCH /v1/customers/{id} - Update a customer

Prefer `--json` for agents. Use `--jsonl` for lists.
Do not invent identifiers. If a required path parameter is missing, ask.
