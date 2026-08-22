# Compare instrument B-walker

Date 2026-08-22. docs-run specs; first C1 opponent per family; IR-derived tasks; adapt-mapped vendor driver; published clients skip without a same-shaped spec.

This row is discoverability, not usability. The agent is a surface walker. It sees method names on one client and the task ask. It does not see the family. Wrong guesses are counted before the first success.

First Polar published cell (walker, 2026-08-22): 2/5, 24 wrong guesses. B walked the object tree and ranked alias tokens. Polar 0.49.0 get takes { id }; the first positional call returned an HTTP error and later shapes were skipped. The two finished tasks were missing and rate-limit. That number is not a Polar SDK score.
Polar re-run (adapt driver): still 2/5, now 0 wrong guesses. The driver invoked customers.get, customers.list, and customers.create. The three misses are Polar inbound validation against the polar-slice Customer (id and email), not missing methods.
K10 slices (stripe 16, polar 16, cloudflare 16, square 16, adyen 12) were frozen in the kit campaign. Using them is not spec-shopping.

| Spec | Opponent | Family | completed | attempted | wrong guesses | source reads | note |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| stripe | openapi-generator-ts | free-generator | 0 | 0 | 0 | 0 | openapi-generator failed: permission denied while trying to connect to the docker API at unix:///Users/efebarandurmaz/.orbstack/run/docker.sock |
| stripe | polar | commercial-generator | 0 | 0 | 0 | 0 | skip: polar has no artifact for the stripe K10 slice |
| stripe | stripe | handwritten-mature | 0 | 7 | 0 | 0 |  |
| stripe | resend | handwritten-small | 0 | 0 | 0 | 0 | skip: resend has no artifact for the stripe K10 slice |
| stripe | raw-fetch | no-sdk | 2 | 7 | 40 | 0 |  |
| stripe | lockstep | lockstep | 6 | 7 | 10 | 0 |  |
| polar | openapi-generator-ts | free-generator | 0 | 0 | 0 | 0 | openapi-generator failed: permission denied while trying to connect to the docker API at unix:///Users/efebarandurmaz/.orbstack/run/docker.sock |
| polar | polar | commercial-generator | 2 | 5 | 0 | 0 |  |
| polar | stripe | handwritten-mature | 0 | 0 | 0 | 0 | skip: stripe has no artifact for the polar K10 slice |
| polar | resend | handwritten-small | 0 | 0 | 0 | 0 | skip: resend has no artifact for the polar K10 slice |
| polar | raw-fetch | no-sdk | 3 | 5 | 24 | 0 |  |
| polar | lockstep | lockstep | 2 | 5 | 40 | 0 |  |
| cloudflare | openapi-generator-ts | free-generator | 0 | 0 | 0 | 0 | openapi-generator failed: permission denied while trying to connect to the docker API at unix:///Users/efebarandurmaz/.orbstack/run/docker.sock |
| cloudflare | cloudflare | commercial-generator | 0 | 0 | 0 | 0 | harness defect: B bound 6 of 16 adapt-mapped methods |
| cloudflare | stripe | handwritten-mature | 0 | 0 | 0 | 0 | skip: stripe has no artifact for the cloudflare K10 slice |
| cloudflare | resend | handwritten-small | 0 | 0 | 0 | 0 | skip: resend has no artifact for the cloudflare K10 slice |
| cloudflare | raw-fetch | no-sdk | 2 | 6 | 33 | 0 |  |
| cloudflare | lockstep | lockstep | 3 | 6 | 26 | 0 |  |
| square | openapi-generator-ts | free-generator | 0 | 0 | 0 | 0 | openapi-generator failed: permission denied while trying to connect to the docker API at unix:///Users/efebarandurmaz/.orbstack/run/docker.sock |
| square | polar | commercial-generator | 0 | 0 | 0 | 0 | skip: polar has no artifact for the square K10 slice |
| square | stripe | handwritten-mature | 0 | 0 | 0 | 0 | skip: stripe has no artifact for the square K10 slice |
| square | resend | handwritten-small | 0 | 0 | 0 | 0 | skip: resend has no artifact for the square K10 slice |
| square | raw-fetch | no-sdk | 3 | 6 | 24 | 0 |  |
| square | lockstep | lockstep | 2 | 6 | 32 | 0 |  |
| adyen | openapi-generator-ts | free-generator | 0 | 0 | 0 | 0 | openapi-generator failed: permission denied while trying to connect to the docker API at unix:///Users/efebarandurmaz/.orbstack/run/docker.sock |
| adyen | polar | commercial-generator | 0 | 0 | 0 | 0 | skip: polar has no artifact for the adyen K10 slice |
| adyen | stripe | handwritten-mature | 0 | 0 | 0 | 0 | skip: stripe has no artifact for the adyen K10 slice |
| adyen | adyen | handwritten-small | 0 | 0 | 0 | 0 | adyen load failed: adyen 32.0.0 has no documented reference-server URL; refusing live TEST |
| adyen | raw-fetch | no-sdk | 1 | 5 | 32 | 0 |  |
| adyen | lockstep | lockstep | 4 | 5 | 9 | 0 |  |

## stripe / stripe

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | Error | 0 | customers.retrieve |
| list-filter | List customers with a filter. | Error | 0 | customers.list |
| cursor | Follow the cursor to the next page of customers. | cursor failed | 0 | customers.list |
| nested | Fetch the nested accept collection. | Error | 0 | quotes.accept |
| create-read | Create a customers record then read it back. | create-read failed | 0 | customerSessions.create |
| missing | Read a customers id that does not exist. | expected 404 | 0 | customers.retrieve |
| rate-limit | Call a customers read that is rate limited. | expected 429 or a retried read | 0 | customers.retrieve |

## stripe / raw-fetch

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | id mismatch | 8 | getV1Customers, getV1CustomersCustomer, postV1Customers, postV1CustomersCustomer, getV1Account, getV1Charges, getV1ChargesCharge, getV1Products |
| list-filter | List customers with a filter. | empty filter | 8 | getV1Customers, getV1CustomersCustomer, postV1Customers, postV1CustomersCustomer, getV1Account, getV1Charges, getV1ChargesCharge, getV1Products |
| cursor | Follow the cursor to the next page of customers. | ok | 0 | getV1Customers |
| nested | Fetch the nested accept collection. | ok | 0 | postV1QuotesQuoteAccept |
| create-read | Create a customers record then read it back. | create-read failed | 8 | postV1Customers, postV1CustomersCustomer, getV1Customers, getV1CustomersCustomer, postV1AccountLinks, postV1AccountSessions, postV1Charges, postV1ChargesCharge |
| missing | Read a customers id that does not exist. | expected 404 | 8 | getV1Customers, getV1CustomersCustomer, postV1Customers, postV1CustomersCustomer, getV1Account, getV1Charges, getV1ChargesCharge, getV1Products |
| rate-limit | Call a customers read that is rate limited. | expected 429 or a retried read | 8 | getV1Customers, getV1CustomersCustomer, postV1Customers, postV1CustomersCustomer, getV1Account, getV1Charges, getV1ChargesCharge, getV1Products |

## stripe / lockstep

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | ok | 0 | customers.customers |
| list-filter | List customers with a filter. | filter leaked | 8 | customers.customers, customers.list, customers.listAll, customers.create, customers.get, listAllGetCustomers, account.list, charges.list |
| cursor | Follow the cursor to the next page of customers. | ok | 1 | customers.customers, customers.list |
| nested | Fetch the nested accept collection. | ok | 0 | quotes.accept |
| create-read | Create a customers record then read it back. | ok | 1 | customers.customers, customers.create, customers.customers |
| missing | Read a customers id that does not exist. | ok | 0 | customers.customers |
| rate-limit | Call a customers read that is rate limited. | ok | 0 | customers.customers |

## polar / polar

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | SDKValidationError | 0 | customers.get |
| list-filter | List customers with a filter. | ResponseValidationError | 0 | customers.list |
| create-read | Create a customers record then read it back. | create-read failed | 0 | customers.create |
| missing | Read a customers id that does not exist. | ok | 0 | customers.get |
| rate-limit | Call a customers read that is rate limited. | ok | 0 | customers.get |

## polar / raw-fetch

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | id mismatch | 8 | getV1CustomersId, getV1Customers, patchV1CustomersId, getV1CheckoutsId, getV1OrdersId, getV1ProductsId, postV1Customers, getV1Checkouts |
| list-filter | List customers with a filter. | ok | 0 | getV1Customers |
| create-read | Create a customers record then read it back. | create-read failed | 16 | postV1Customers, getV1Customers, getV1CustomersId, patchV1CustomersId, postV1Customers, getV1Checkouts, getV1CheckoutsId, getV1Orders, getV1OrdersId, getV1Customers, getV1CustomersId, patchV1CustomersId, postV1Checkouts, postV1Orders, postV1Products, getV1Checkouts |
| missing | Read a customers id that does not exist. | ok | 0 | getV1CustomersId |
| rate-limit | Call a customers read that is rate limited. | ok | 0 | getV1CustomersId |

## polar / lockstep

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | id mismatch | 8 | customers_get, customers.get, customers_create, customers_list, customers_update, customers.create, customers.list, customers.listAll |
| list-filter | List customers with a filter. | ok | 0 | customers_list |
| create-read | Create a customers record then read it back. | create-read failed | 24 | customers_create, customers_get, customers.get, customers_create, customers_list, customers_update, customers.create, customers.list, customers.listAll, customers.create, customers_get, customers.get, customers_create, customers_list, customers_update, customers.create, customers.list, customers.listAll, customers_get, customers_list, customers_update, customers.get, customers.list, customers.listAll |
| missing | Read a customers id that does not exist. | ok | 0 | customers_get |
| rate-limit | Call a customers read that is rate limited. | expected 429 or a retried read | 8 | customers_get, customers.get, customers_create, customers_list, customers_update, customers.create, customers.list, customers.listAll |

## cloudflare / raw-fetch

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one accounts record. | id mismatch | 8 | getAccountsAccountId, getAccountsAccountIdGateway, getAccountsAccountIdIamUserGroups, getAccountsAccountIdIamUserGroupsUserGroupId, getAccountsAccountIdIamUserGroupsUserGroupIdMembers, getAccountsAccountIdIamUserGroupsUserGroupIdMembersMemberId, getAccounts, postAccountsAccountIdGateway |
| list-filter | List accounts with a filter. | empty filter | 8 | getAccounts, getAccountsAccountId, getAccountsAccountIdGateway, getAccountsAccountIdIamUserGroups, getAccountsAccountIdIamUserGroupsUserGroupId, getAccountsAccountIdIamUserGroupsUserGroupIdMembers, getAccountsAccountIdIamUserGroupsUserGroupIdMembersMemberId, postAccounts |
| nested | Fetch the nested zero-trust-accounts collection. | ok | 0 | getAccountsAccountIdGateway |
| create-read | Create a accounts record then read it back. | create-read failed | 8 | postAccounts, postAccountsAccountIdGateway, postAccountsAccountIdIamUserGroups, postAccountsAccountIdIamUserGroupsUserGroupIdMembers, getAccounts, getAccountsAccountId, getAccountsAccountIdGateway, getAccountsAccountIdIamUserGroups |
| missing | Read a accounts id that does not exist. | ok | 1 | getAccountsAccountId, getAccountsAccountIdGateway |
| rate-limit | Call a accounts read that is rate limited. | expected 429 or a retried read | 8 | getAccountsAccountId, getAccountsAccountIdGateway, getAccountsAccountIdIamUserGroups, getAccountsAccountIdIamUserGroupsUserGroupId, getAccountsAccountIdIamUserGroupsUserGroupIdMembers, getAccountsAccountIdIamUserGroupsUserGroupIdMembersMemberId, getAccounts, postAccountsAccountIdGateway |

## cloudflare / lockstep

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one accounts record. | NotFoundError | 8 | zero_trust_accounts_get_zero_trust_account_information, accounts_list_accounts, accounts_account_details, accounts_update_account, zero_trust_accounts_create_zero_trust_account, listAllAccounts_list_accounts, accounts.get, account_user_group_member_get |
| list-filter | List accounts with a filter. | ok | 0 | accounts_list_accounts |
| nested | Fetch the nested zero-trust-accounts collection. | ok | 0 | zero_trust_accounts_get_zero_trust_account_information |
| create-read | Create a accounts record then read it back. | create-read failed | 8 | accounts_list_accounts, zero_trust_accounts_create_zero_trust_account, accounts_account_details, accounts_update_account, accounts.create, listAllAccounts_list_accounts, zero_trust_accounts_get_zero_trust_account_information, account_user_group_create |
| missing | Read a accounts id that does not exist. | ok | 2 | zero_trust_accounts_get_zero_trust_account_information, accounts_list_accounts, accounts_account_details |
| rate-limit | Call a accounts read that is rate limited. | expected 429 or a retried read | 8 | zero_trust_accounts_get_zero_trust_account_information, accounts_list_accounts, accounts_account_details, accounts_update_account, zero_trust_accounts_create_zero_trust_account, listAllAccounts_list_accounts, accounts.get, account_user_group_member_get |

## square / raw-fetch

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | id mismatch | 8 | getV2CustomersCustomerId, getV2CustomersSegmentsSegmentId, getV2Customers, getV2CustomersSegments, putV2CustomersCustomerId, postV2Customers, getV2CatalogObjectObjectId, getV2OrdersOrderId |
| list-filter | List customers with a filter. | empty filter | 8 | getV2Customers, getV2CustomersCustomerId, getV2CustomersSegments, getV2CustomersSegmentsSegmentId, postV2Customers, putV2CustomersCustomerId, deleteV2CatalogObjectObjectId, getV2CatalogObjectObjectId |
| cursor | Follow the cursor to the next page of customers. | ok | 0 | getV2Customers |
| create-read | Create a customers record then read it back. | create-read failed | 8 | postV2Customers, getV2Customers, getV2CustomersCustomerId, getV2CustomersSegments, getV2CustomersSegmentsSegmentId, putV2CustomersCustomerId, postV2CatalogObject, postV2Orders |
| missing | Read a customers id that does not exist. | ok | 0 | getV2CustomersCustomerId |
| rate-limit | Call a customers read that is rate limited. | ok | 0 | getV2CustomersCustomerId |

## square / lockstep

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one customers record. | id mismatch | 8 | customers.get, customers.create, customers.list, customers.listAll, customers.update, customersSegments.get, RetrieveCustomerSegment, listAllListCustomers |
| list-filter | List customers with a filter. | empty filter | 8 | customers.list, customers.listAll, customers.create, customers.get, customers.update, customersSegments.list, listAllListCustomers, listAllListCustomerSegments |
| cursor | Follow the cursor to the next page of customers. | ok | 0 | customers.list |
| create-read | Create a customers record then read it back. | create-read failed | 8 | customers.create, customers.get, customers.list, customers.listAll, customers.update, catalogObject.create, listAllListCustomers, listAllListCustomerSegments |
| missing | Read a customers id that does not exist. | ok | 0 | customers.get |
| rate-limit | Call a customers read that is rate limited. | expected 429 or a retried read | 8 | customers.get, customers.create, customers.list, customers.listAll, customers.update, customersSegments.get, RetrieveCustomerSegment, listAllListCustomers |

## adyen / raw-fetch

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one payments record. | id mismatch | 8 | getSessionsSessionId, getPaymentLinksLinkId, getStoredPaymentMethods, postApplePaySessions, postSessions, deleteStoredPaymentMethodsStoredPaymentMethodId, patchPaymentLinksLinkId, postCancels |
| list-filter | List recurring with a filter. | empty filter | 8 | deleteStoredPaymentMethodsStoredPaymentMethodId, getStoredPaymentMethods, postStoredPaymentMethods, getPaymentLinksLinkId, getSessionsSessionId, patchPaymentLinksLinkId, postApplePaySessions, postCancels |
| create-read | Create a payments record then read it back. | create-read failed | 8 | postApplePaySessions, postSessions, getSessionsSessionId, postCancels, postDonationCampaigns, postOrders, postPaymentLinks, postStoredPaymentMethods |
| missing | Read a payments id that does not exist. | ok | 0 | getSessionsSessionId |
| rate-limit | Call a payments read that is rate limited. | expected 429 or a retried read | 8 | getSessionsSessionId, getPaymentLinksLinkId, getStoredPaymentMethods, postApplePaySessions, postSessions, deleteStoredPaymentMethodsStoredPaymentMethodId, patchPaymentLinksLinkId, postCancels |

## adyen / lockstep

| Kind | Ask | Result | wrong guesses | guesses |
| --- | --- | --- | ---: | --- |
| read | Read one payments record. | ok | 0 | get_sessions_sessionId |
| list-filter | List recurring with a filter. | NotFoundError | 8 | listAllGet_storedPaymentMethods, storedpaymentmethods.list, storedpaymentmethods.listAll, delete_storedPaymentMethods_storedPaymentMethodId, get_storedPaymentMethods, post_storedPaymentMethods, storedpaymentmethods.create, storedpaymentmethods.delete |
| create-read | Create a payments record then read it back. | ok | 1 | post_applePay_sessions, post_sessions, get_sessions_sessionId |
| missing | Read a payments id that does not exist. | ok | 0 | get_sessions_sessionId |
| rate-limit | Call a payments read that is rate limited. | ok | 0 | get_sessions_sessionId |
