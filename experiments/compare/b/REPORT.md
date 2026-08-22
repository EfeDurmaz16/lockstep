# Compare instrument B-walker

Date 2026-08-22. docs-run and K10 specs; vendor cells on a spec-derived server are NOT COMPARABLE; comparable cells are lockstep, raw-fetch, and openapi-generator from the 7.19.0 jar.

This row is discoverability, not usability. The agent is a surface walker. It sees method names on one client and the task ask. It does not see the family. Wrong guesses are counted before the first success.

Vendor cells on a spec-derived reference server are NOT COMPARABLE. The server is derived from the spec. The vendor client targets the live API. A fair vendor comparison is the audit path, not this instrument.

First Polar published cell (walker, 2026-08-22): 2/5, 24 wrong guesses. B walked the object tree and ranked alias tokens. Polar 0.49.0 get takes { id }; the first positional call returned an HTTP error and later shapes were skipped. The two finished tasks were missing and rate-limit. That number is not a Polar SDK score.
Polar re-run (adapt driver): still 2/5, now 0 wrong guesses. The driver invoked customers.get, customers.list, and customers.create. The three misses are Polar inbound validation against the polar-slice Customer (id and email), not missing methods. Kept as history. Not a Polar SDK score.
K10 slices (stripe 16, polar 16, cloudflare 16, square 16, adyen 12) were frozen in the kit campaign. Using them is not spec-shopping.

## lockstep vs raw-fetch

These cells are comparable: same spec, same reference server.

No lockstep losses against raw-fetch in this run.
No lockstep wins against raw-fetch in this run.

| Spec | lockstep | raw-fetch | Winner |
| --- | ---: | ---: | --- |
| harbor | 7/7 | 7/7 | tie |
| polar-slice | 5/5 | 5/5 | tie |
| pokeapi-slice | 3/3 | 3/3 | tie |

| Spec | Opponent | Family | result | wrong guesses | source reads | note |
| --- | --- | --- | --- | --- | ---: | --- |
| harbor | openapi-generator-ts | free-generator | 7/7 | 5 | 0 |  |
| harbor | polar | commercial-generator | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| harbor | stripe | handwritten-mature | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| harbor | resend | handwritten-small | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| harbor | raw-fetch | no-sdk | 7/7 | 1 | 0 |  |
| harbor | lockstep | lockstep | 7/7 | 1 | 0 |  |
| polar-slice | openapi-generator-ts | free-generator | openapi-generator failed: | Error count: 13, Warning count: 0 |  |  | openapi-generator failed: | Error count: 13, Warning count: 0 |
| polar-slice | polar | commercial-generator | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| polar-slice | stripe | handwritten-mature | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| polar-slice | resend | handwritten-small | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| polar-slice | raw-fetch | no-sdk | 5/5 | 2 | 0 |  |
| polar-slice | lockstep | lockstep | 5/5 | 0 | 0 |  |
| pokeapi-slice | openapi-generator-ts | free-generator | openapi-generator failed: | Error count: 2, Warning count: 0 |  |  | openapi-generator failed: | Error count: 2, Warning count: 0 |
| pokeapi-slice | polar | commercial-generator | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| pokeapi-slice | stripe | handwritten-mature | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| pokeapi-slice | resend | handwritten-small | NOT COMPARABLE |  |  | NOT COMPARABLE: the server is derived from the spec, the vendor client targets the live API |
| pokeapi-slice | raw-fetch | no-sdk | 3/3 | 0 | 0 |  |
| pokeapi-slice | lockstep | lockstep | 3/3 | 0 | 0 |  |

## harbor / openapi-generator-ts

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | ok | 1 | customers.listCustomers, customers.getCustomer |
| list-filter | List orders with a filter. | ok | 0 | orders.listOrders |
| cursor | Follow the cursor to the next page of orders. | ok | 0 | orders.listOrders |
| nested | Fetch the nested orders collection. | ok | 0 | orders.listOrderItems |
| create-read | Create a customers record then read it back. | ok | 2 | customers.listCustomers, customers.createCustomer, customers.listCustomers, customers.getCustomer |
| missing | Read a customers id that does not exist. | ok | 1 | customers.listCustomers, customers.getCustomer |
| rate-limit | Call a customers read that is rate limited. | ok | 1 | customers.listCustomers, customers.getCustomer |

## harbor / raw-fetch

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | ok | 0 | getV1CustomersId |
| list-filter | List orders with a filter. | ok | 0 | getV1Orders |
| cursor | Follow the cursor to the next page of orders. | ok | 0 | getV1Orders |
| nested | Fetch the nested orders collection. | ok | 0 | getV1OrdersIdItems |
| create-read | Create a customers record then read it back. | ok | 1 | postV1Customers, getV1Customers, getV1CustomersId |
| missing | Read a customers id that does not exist. | ok | 0 | getV1CustomersId |
| rate-limit | Call a customers read that is rate limited. | ok | 0 | getV1CustomersId |

## harbor / lockstep

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | ok | 0 | customers.get |
| list-filter | List orders with a filter. | ok | 0 | orders.list |
| cursor | Follow the cursor to the next page of orders. | ok | 0 | orders.list |
| nested | Fetch the nested orders collection. | ok | 1 | orders.items, orders.get |
| create-read | Create a customers record then read it back. | ok | 0 | customers.create, customers.get |
| missing | Read a customers id that does not exist. | ok | 0 | customers.get |
| rate-limit | Call a customers read that is rate limited. | ok | 0 | customers.get |

## polar-slice / raw-fetch

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | ok | 0 | getV1CustomersId |
| list-filter | List customers with a filter. | ok | 1 | deleteV1CustomersId, getV1Customers |
| create-read | Create a customers record then read it back. | ok | 1 | postV1Customers, getV1Customers, getV1CustomersId |
| missing | Read a customers id that does not exist. | ok | 0 | getV1CustomersId |
| rate-limit | Call a customers read that is rate limited. | ok | 0 | getV1CustomersId |

## polar-slice / lockstep

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | ok | 0 | customers_get |
| list-filter | List customers with a filter. | ok | 0 | customers_list |
| create-read | Create a customers record then read it back. | ok | 0 | customers_create, customers_get |
| missing | Read a customers id that does not exist. | ok | 0 | customers_get |
| rate-limit | Call a customers read that is rate limited. | ok | 0 | customers_get |

## pokeapi-slice / raw-fetch

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one pokemon record. | ok | 0 | getPokemonId |
| missing | Read a pokemon id that does not exist. | ok | 0 | getPokemonId |
| rate-limit | Call a pokemon read that is rate limited. | ok | 0 | getPokemonId |

## pokeapi-slice / lockstep

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one pokemon record. | ok | 0 | pokemon.get |
| missing | Read a pokemon id that does not exist. | ok | 0 | pokemon.get |
| rate-limit | Call a pokemon read that is rate limited. | ok | 0 | pokemon.get |
