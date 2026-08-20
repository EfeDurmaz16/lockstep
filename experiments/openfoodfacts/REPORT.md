# Open Food Facts Level 2

Executed 2026-08-20. Re-run the same day with honest HTTP vs published-client compare. No authentication.

## HTTP

| Path | Status | Notes |
| --- | ---: | --- |
| `/api/v2/product/3017620422003` | 200 | envelope `code,product,status,status_verbose` |
| `/api/v2/attribute_groups` | 200 | JSON array |
| `/api/v2/search?page_size=1&sort_by=product_name` | 200 then HTML | First read returned JSON. A later probe in the same hour got HTML. Do not hammer search. |

User-Agent sent. Rate limits were respected.

## Official Python (`openfoodfacts` 5.3.0)

Compared to **raw HTTP**, not to `HTTP.product`.

| Step | Result | Cause |
| --- | --- | --- |
| product get | informational | `envelope unwrap: published body equals HTTP.product; missing code, status, status_verbose` |
| text_search vs v2 search | high | `path: expected /api/v2/search, observed /cgi/search.pl` |

`API.product.get` returns the inner product object. The previous write-up compared official to `HTTP.product` and called that a match. That hid the finding.

`text_search` still calls `GET /cgi/search.pl?search_terms=...&json=1`. The OpenAPI v2 operation is `GET /api/v2/search`. Live wire recorded the cgi path.

This is published-client vs HTTP. It is not a claim that Open Food Facts shipped a broken serializer. Do not add these rows to the wild-drift 70.

## Generated

Generated TypeScript matched the HTTP envelope on product get, attribute_groups, and v2 search. 0 generated findings.

## How to re-run

```bash
OFF_PYTHON=/path/to/python-with-openfoodfacts pnpm build
node experiments/openfoodfacts/official-http.mjs
```

The script exits 0 when Lockstep reports at least one mismatch.
