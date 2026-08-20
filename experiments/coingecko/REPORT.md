# CoinGecko Demo Level 2

Started 2026-08-20. Not a customer.

## Spec

`demo-api.json` 200. 61 GET operations, 14 resources, 52 schemas, apiKey auth in the spec. Server `https://api.coingecko.com/api/v3`.

## HTTP

Research fetch the same day: `GET /ping` 200 (`gecko_says`). `GET /simple/price?ids=bitcoin&vs_currencies=usd` 200 (`bitcoin`). No API key.

A later generated compare on this machine received **429**. Do not treat that as a client lie.

## Official SDKs

`@coingecko/coingecko-typescript` 7.1.0 and `coingecko-sdk` 3.1.0 both require `demoAPIKey` / `demo_api_key` (or pro) to construct. They send `x-cg-demo-api-key` on every request when set, including ping.

No CoinGecko key is in this repo. Official compare was not run. That is an environment limit, not a finding.

## Generated

Class name `CoinGeckoDemoClient`. Executed after the earlier 429 cleared:

| Call | HTTP | Generated | Body |
| --- | ---: | ---: | --- |
| `ping.list` | 200 | 200 | `gecko_says` matched |
| `simple.simple_price({ ids: bitcoin, vs_currencies: usd })` | 200 | 200 | `bitcoin` matched |

0 findings. Official compare still needs a demo key. Do not invent a CoinGecko SDK bug.
