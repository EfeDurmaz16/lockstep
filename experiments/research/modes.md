# Audit modes

| Mode | Input | What we can learn | What we cannot |
| --- | --- | --- | --- |
| Static | OpenAPI URL | Operations, auth, generate, compile, package versions if named | Whether a client lies |
| Replay | OpenAPI + recorded or synthetic scenarios | Request shape, schema compare | Live behavior |
| Live | OpenAPI + clients + sandbox | Body, status, path, pagination, auth failures | Undocumented paths, streams we do not run |

Live is the gold standard. Harbor is live. Company audits today are static unless they hand us a key.
