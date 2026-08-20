# Jikan published client vs HTTP

External validation. Not a customer. Not added to the 70-incident headline.

## What we ran

`jikanpy` 4.3.2 against live `https://api.jikan.moe`. GET only. No token.

| Surface | Request | Status |
| --- | --- | --- |
| HTTP | `GET /v4/anime/1` | 200 |
| jikanpy 4.3.2 | `GET /v3/anime/1` | 410 Gone (`v3 has been discontinued`) |

Independent reproduction: curl for HTTP, `Jikan().anime(1)` for the package.

Lockstep compare names `path: expected /v4/anime/1, observed /v3/anime/1`.

Local HTTP proof is `test/published-request.test.ts` (real server, adapter not named `sdk.py`).

## How to rerun

```bash
python3 -m pip install 'jikanpy==4.3.2'
pnpm lockstep audit --config examples/jikan/lockstep.yaml --out lockstep-audit/jikan
```

v4 can 504. Retry. Do not POST.
