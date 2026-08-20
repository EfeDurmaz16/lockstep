# Open Food Facts Level 2

Executed 2026-08-20. No authentication. Harbor is not evidence here. Polar is not evidence here.

## HTTP

| Path | Status | Notes |
| --- | ---: | --- |
| `/api/v2/product/3017620422003` | 200 | envelope `code,product,status,status_verbose` |
| `/api/v2/attribute_groups` | 200 | JSON array, 6 groups |
| `/api/v2/search?page_size=1&sort_by=product_name` | 200 | `count,page,products` |

User-Agent sent. Rate limits were respected.

## Official Python

`openfoodfacts` 5.3.0. `API(user_agent=...).product.get(code, fields=...)` returns the **product object**, not the HTTP envelope.

Official product get matched `HTTP.product`. `text_search` uses `/cgi/search.pl`, not `GET /api/v2/search`. That is a published-client path difference, not compared as a body lie.

## Generated

Class name is `OpenFoodFactsClient`. Root OpenAPI is 13 operations and `$ref`s sibling YAML, so schemas are thin.

Apples-to-apples:

- product get matched HTTP
- attribute_groups matched HTTP
- search matched HTTP

Wire showed `user-agent: lockstep-generated/0.1`.

0 findings on those three generated reads. Do not invent an Open Food Facts SDK bug.

## Spec note

The v2 root file is not a bundled document. Lockstep does not resolve sibling `$ref` files yet. That is a Lockstep parser limit, not an OFF API bug.
