# Drift lab

Hypothesis: Client mutations that change JSON bodies or fail the request are visible to HTTP-vs-client compare.

| Metric | Value |
| --- | --- |
| Clean clients | PASS |
| Mutations introduced | 10 |
| Detected | 8 |
| Missed | 2 |
| False positives | 0 |

## Trials

- ts null_email: detected (value drift: expected {"id":"usr_1","email":"ada@example.com","name":"Ada"}, observed undefined)
- py null_email: detected (email: expected string, observed null)
- ts rename_field: detected (value drift: expected {"id":"usr_1","email":"ada@example.com","name":"Ada"}, observed undefined)
- py rename_field: detected (email: expected "ada@example.com", observed undefined)
- ts wrong_method: detected (value drift: expected {"id":"usr_1","email":"ada@example.com","name":"Ada"}, observed undefined)
- py wrong_method: detected (value drift: expected {"id":"usr_1","email":"ada@example.com","name":"Ada"}, observed undefined)
- ts wrong_path: detected (value drift: expected {"id":"usr_1","email":"ada@example.com","name":"Ada"}, observed undefined)
- py wrong_path: detected (value drift: expected {"id":"usr_1","email":"ada@example.com","name":"Ada"}, observed undefined)
- ts drop_content_type: missed
- py drop_content_type: missed

Conclusion: Detected 8/10. Missed: ts:drop_content_type, py:drop_content_type.

Action: Misses are mutations that still return the same JSON (or fail both sides the same way). Add schema or request-shape checks for those.

Clean report:

```
oracle: http
ok: true

all surfaces agreed with HTTP.
```
