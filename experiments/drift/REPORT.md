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

- ts null_email: detected (ts failed while HTTP succeeded: get user.email: expected string)
- py null_email: detected (email: expected string, observed null)
- ts rename_field: detected (ts failed while HTTP succeeded: get user.email: missing required field)
- py rename_field: detected (email renamed to email_address)
- ts wrong_method: detected (ts failed while HTTP succeeded: POST /users/usr_1 failed: 404)
- py wrong_method: detected (py failed while HTTP succeeded: POST /users/usr_1 failed: 404)
- ts wrong_path: detected (ts failed while HTTP succeeded: GET /user/usr_1 failed: 404)
- py wrong_path: detected (py failed while HTTP succeeded: GET /user/usr_1 failed: 404)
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
