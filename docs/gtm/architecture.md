# Architecture one-pager

```text
OpenAPI document
        │
     parse.ts
        │
      ir.ts     ← source of truth
        │
   generate.ts
     ├── sdk.ts
     ├── sdk.py
     ├── agent/ (CLI and MCP server over the kit table)
     ├── README.md
     └── skills/<resource>/SKILL.md
        │
    harness.ts
     HTTP ──► observations
     TS   ──► observations
     PY   ──► observations
        │
     compare()  → report + cause
```

HTTP is the oracle. Language clients are suspects. A green unit test on one client is not conformance.
