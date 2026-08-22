# Rival mechanical column (R3)

Date 2026-08-22.

Nothing new was run. Every cell is copied from the C4 files named in the last column. Fern and Vercel were not C1 opponents, so those cells are missing.

D is a fact, not a win. A lower vendor coverage number can be curation of internal or deprecated operations.

Vendor type truth and failure quality on a spec-derived server stay NOT COMPARABLE.

| Axis | Lockstep | Speakeasy (polar) | Stainless (cloudflare) | Stainless (openai) | Stainless (anthropic) | Fern (elevenlabs) | Free generator (openapi-ts Harbor) | Source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D coverage | 12/12 Harbor ops | 16/16 | 16/16 | no matching frozen spec | no matching frozen spec | missing from C4 | 16 methods / 12 ops, fact | [mech D](../compare/mech/REPORT.md) |
| F four claims | present | absent | absent | absent | absent | missing from C4 | absent | [mech F](../compare/mech/REPORT.md) |
| G type truth | Harbor types match observed wire | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | missing from C4 | extra_field 1, missing_required 1 | [mech G](../compare/mech/REPORT.md) |
| H 401 | typed AuthenticationError | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | missing from C4 | typed RequiredError | [mech H](../compare/mech/REPORT.md) |
| H 404 | typed NotFoundError | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | missing from C4 | typed RequiredError | [mech H](../compare/mech/REPORT.md) |
| H 409 | typed ConflictError | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | missing from C4 | typed RequiredError | [mech H](../compare/mech/REPORT.md) |
| H 429 | typed RateLimitError | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | missing from C4 | typed RequiredError | [mech H](../compare/mech/REPORT.md) |
| H timeout | typed TimeoutError | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | NOT COMPARABLE | missing from C4 | typed RequiredError | [mech H](../compare/mech/REPORT.md) |
| I weight KiB | 144 | 50864 | 110168 | 21120 | 14488 | missing from C4 | 276 | [mech I](../compare/mech/REPORT.md) |
| E freshness median days | no number (Harbor generate 11ms) | 0 | 0 | 378.5 | 134 | missing from C4 | no number | [fresh](../compare/fresh/REPORT.md) |

Vercel Speakeasy is on the rival roster and is not a C4 row. DigitalOcean is Kiota and is not this column.

C4 also scored openai-generator-py (12/12 coverage, 460 KiB, H not executed) and lockstep Harbor generate wall-clock 11ms. Those stay in the source files.
