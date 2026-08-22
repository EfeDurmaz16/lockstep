# Compare instrument B-walker

Date 2026-08-22. docs-run specs; first C1 opponent per family; IR-derived tasks; adapt-mapped vendor driver; published clients skip without a same-shaped spec.

This row is discoverability, not usability. The agent is a surface walker. It sees method names on one client and the task ask. It does not see the family. Wrong guesses are counted before the first success.

First Polar published cell (walker, 2026-08-22): 2/5, 24 wrong guesses. B walked the object tree and ranked alias tokens. Polar 0.49.0 get takes { id }; the first positional call returned an HTTP error and later shapes were skipped. The two finished tasks were missing and rate-limit. That number is not a Polar SDK score.
Polar re-run (adapt driver): still 2/5, now 0 wrong guesses. The driver invoked customers.get, customers.list, and customers.create. The three misses are Polar inbound validation against the polar-slice Customer (id and email), not missing methods.
K10 slices (stripe 16, polar 16, cloudflare 16, square 16, adyen 12) were frozen in the kit campaign. Using them is not spec-shopping.

| Spec | Opponent | Family | completed | attempted | wrong guesses | source reads | note |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| harbor | openapi-generator-ts | free-generator | 7 | 7 | 5 | 0 |  |
| harbor | polar | commercial-generator | 0 | 0 | 0 | 0 | skip: polar has no same-shaped spec in the docs-run set |
| harbor | stripe | handwritten-mature | 0 | 0 | 0 | 0 | skip: stripe has no same-shaped spec in the docs-run set |
| harbor | resend | handwritten-small | 0 | 0 | 0 | 0 | skip: resend has no same-shaped spec in the docs-run set |
| harbor | raw-fetch | no-sdk | 7 | 7 | 1 | 0 |  |
| harbor | lockstep | lockstep | 7 | 7 | 1 | 0 |  |
| polar-slice | openapi-generator-ts | free-generator | 0 | 0 | 0 | 0 | openapi-generator failed: 	at org.openapitools.codegen.OpenAPIGenerator.main(OpenAPIGenerator.java:66) |
| polar-slice | polar | commercial-generator | 2 | 5 | 0 | 0 |  |
| polar-slice | stripe | handwritten-mature | 0 | 0 | 0 | 0 | skip: stripe has no same-shaped spec in the docs-run set |
| polar-slice | resend | handwritten-small | 0 | 0 | 0 | 0 | skip: resend has no same-shaped spec in the docs-run set |
| polar-slice | raw-fetch | no-sdk | 5 | 5 | 2 | 0 |  |
| polar-slice | lockstep | lockstep | 5 | 5 | 0 | 0 |  |
| pokeapi-slice | openapi-generator-ts | free-generator | 0 | 0 | 0 | 0 | openapi-generator failed: 	at org.openapitools.codegen.OpenAPIGenerator.main(OpenAPIGenerator.java:66) |
| pokeapi-slice | polar | commercial-generator | 0 | 0 | 0 | 0 | skip: polar has no same-shaped spec in the docs-run set |
| pokeapi-slice | stripe | handwritten-mature | 0 | 0 | 0 | 0 | skip: stripe has no same-shaped spec in the docs-run set |
| pokeapi-slice | resend | handwritten-small | 0 | 0 | 0 | 0 | skip: resend has no same-shaped spec in the docs-run set |
| pokeapi-slice | raw-fetch | no-sdk | 3 | 3 | 0 | 0 |  |
| pokeapi-slice | lockstep | lockstep | 3 | 3 | 0 | 0 |  |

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

## polar-slice / polar

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | SDKValidationError | 0 | customers.get |
| list-filter | List customers with a filter. | ResponseValidationError | 0 | customers.list |
| create-read | Create a customers record then read it back. | create-read failed | 0 | customers.create |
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
