# customers

Use this command family when the task is about customer records.

- `customers list`: GET /v1/customers/
- `customers create`: POST /v1/customers/
- `customers get`: GET /v1/customers/{id}
- `customers update`: PATCH /v1/customers/{id}
- `customers delete`: DELETE /v1/customers/{id}

Prefer `--json` for agents. Use `--jsonl` for lists.
Do not invent identifiers. If a required path parameter is missing, ask.
