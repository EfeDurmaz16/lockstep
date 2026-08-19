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
     ├── cli.ts
     ├── mcp.ts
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
