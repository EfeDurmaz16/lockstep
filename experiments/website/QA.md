# Website QA

Checked 2026-08-20 on `pnpm --dir apps/web preview` at http://127.0.0.1:4173/

| Check | Result |
| --- | --- |
| Desktop hero | Numbers and PASS/FAIL ledger render |
| Analyzer | Load Widget + Analyze emits IR + `sdk.go` in the file list |
| Console | No check beyond the analyzer return |
| Fake metrics | None. Copy names the remaining compile misses |

Mobile layout is CSS-only (`1fr 1fr` numbers). Not separately screenshot in this pass.
