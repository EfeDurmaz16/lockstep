You are completing jobs with one TypeScript API client.
You will be given that client's source and a task list.
Do not guess the vendor or the generator. Do not mention product names.
You see one client only. Do not search the repository. Do not open other files.
You cannot call HTTP. Completion means you named the method you would call.
For each task, list method names you would try, in order, until you believe you have the right one.
Wrong guesses are names before the first name you believe is correct.
Use dotted names when the client nests methods on a resource, for example resource.method.
Reply with JSON only:
{"tasks":[{"kind":"...","guesses":["..."],"chosen":"...","completes":true}]}

## Tasks

```json
[
  {
    "kind": "read",
    "ask": "Read one customers record.",
    "resource": "customers"
  },
  {
    "kind": "list-filter",
    "ask": "List customers with a filter.",
    "resource": "customers"
  },
  {
    "kind": "cursor",
    "ask": "Follow the cursor to the next page of customers.",
    "resource": "customers"
  },
  {
    "kind": "nested",
    "ask": "Fetch the nested accept collection.",
    "resource": "accept"
  },
  {
    "kind": "create-read",
    "ask": "Create a customers record then read it back.",
    "resource": "customers"
  },
  {
    "kind": "missing",
    "ask": "Read a customers id that does not exist.",
    "resource": "customers"
  },
  {
    "kind": "rate-limit",
    "ask": "Call a customers read that is rate limited.",
    "resource": "customers"
  }
]
```

## Client source

```ts
export declare class Client {
    customers: CustomerResource;
    quotes: QuoteResource;
}

export declare class CustomerResource extends VendorResource {
    /**
     * Permanently deletes a customer. It cannot be undone. Also immediately cancels any active subscriptions on the customer.
     */
    del(id: string, params?: CustomerDeleteParams, options?: RequestOptions): Promise<Response<DeletedCustomer>>;
    /**
     * Retrieves a Customer object.
     */
    retrieve(id: string, params?: CustomerRetrieveParams, options?: RequestOptions): Promise<Response<Customer | DeletedCustomer>>;
    /**
     * Updates the specified customer by setting the values of the parameters passed. Any parameters not provided are left unchanged. For example, if you pass the source parameter, that becomes the customer's active source (such as a card) to be used for all charges in the future. When you update a customer to a new valid card source by passing the source parameter: for each of the customer's current subscriptions, if the subscription bills automatically and is in the past_due state, then the latest open invoice for the subscription with automatic collection enabled is retried. This retry doesn't count as an automatic retry, and doesn't affect the next regularly scheduled payment for the invoice. Changing the default_source for a customer doesn't trigger this behavior.
     *
     * This request accepts mostly the same arguments as the customer creation call.
     */
    update(id: string, params?: CustomerUpdateParams, options?: RequestOptions): Promise<Response<Customer>>;
    /**
     * Removes the currently applied discount on a customer.
     */
    deleteDiscount(id: string, params?: CustomerDeleteDiscountParams, options?: RequestOptions): Promise<Response<DeletedDiscount>>;
    /**
     * Returns a list of your customers. The customers are returned sorted by creation date, with the most recent customers appearing first.
     */
    list(params?: CustomerListParams, options?: RequestOptions): ApiListPromise<Customer>;
    /**
     * Creates a new customer object.
     */
    create(params?: CustomerCreateParams, options?: RequestOptions): Promise<Response<Customer>>;
    /**
     * Search for customers you've previously created using Vendor's [Search Query Language](https://api.example.com
     * Don't use search in read-after-write flows where strict consistency is necessary. Under normal operating
     * conditions, data is searchable in less than a minute. Occasionally, propagation of new or updated data can be up
     * to an hour behind during outages. Search functionality is not available to merchants in India.
     */
    search(params: CustomerSearchParams, options?: RequestOptions): ApiSearchResultPromise<Customer>;
    /**
     * Returns a list of transactions that updated the customer's [balances](https://api.example.com
     */
    listBalanceTransactions(id: string, params?: CustomerListBalanceTransactionsParams, options?: RequestOptions): ApiListPromise<CustomerBalanceTransaction>;
    /**
     * Creates an immutable transaction that updates the customer's credit [balance](https://api.example.com
     */
    createBalanceTransaction(id: string, params: CustomerCreateBalanceTransactionParams, options?: RequestOptions): Promise<Response<CustomerBalanceTransaction>>;
    /**
     * Retrieves a specific customer balance transaction that updated the customer's [balances](https://api.example.com
     */
    retrieveBalanceTransaction(customerId: string, id: string, params?: CustomerRetrieveBalanceTransactionParams, options?: RequestOptions): Promise<Response<CustomerBalanceTransaction>>;
    /**
     * Most credit balance transaction fields are immutable, but you may update its description and metadata.
     */
    updateBalanceTransaction(customerId: string, id: string, params?: CustomerUpdateBalanceTransactionParams, options?: RequestOptions): Promise<Response<CustomerBalanceTransaction>>;
    /**
     * Retrieves a customer's cash balance.
     */
    retrieveCashBalance(id: string, params?: CustomerRetrieveCashBalanceParams, options?: RequestOptions): Promise<Response<CashBalance>>;
    /**
     * Changes the settings on a customer's cash balance.
     */
    updateCashBalance(id: string, params?: CustomerUpdateCashBalanceParams, options?: RequestOptions): Promise<Response<CashBalance>>;
    /**
     * Returns a list of transactions that modified the customer's [cash balance](https://api.example.com
     */
    listCashBalanceTransactions(id: string, params?: CustomerListCashBalanceTransactionsParams, options?: RequestOptions): ApiListPromise<CustomerCashBalanceTransaction>;
    /**
     * Retrieves a specific cash balance transaction, which updated the customer's [cash balance](https://api.example.com
     */
    retrieveCashBalanceTransaction(customerId: string, id: string, params?: CustomerRetrieveCashBalanceTransactionParams, options?: RequestOptions): Promise<Response<CustomerCashBalanceTransaction>>;
    /**
     * Retrieve funding instructions for a customer cash balance. If funding instructions do not yet exist for the customer, new
     * funding instructions will be created. If funding instructions have already been created for a given customer, the same
     * funding instructions will be retrieved. In other words, we will return the same funding instructions each time.
     */
    createFundingInstructions(id: string, params: CustomerCreateFundingInstructionsParams, options?: RequestOptions): Promise<Response<FundingInstructions>>;
    /**
     * Returns a list of PaymentMethods for a given Customer
     */
    listPaymentMethods(id: string, params?: CustomerListPaymentMethodsParams, options?: RequestOptions): ApiListPromise<PaymentMethod>;
    /**
     * Retrieves a PaymentMethod object for a given Customer.
     */
    retrievePaymentMethod(customerId: string, id: string, params?: CustomerRetrievePaymentMethodParams, options?: RequestOptions): Promise<Response<PaymentMethod>>;
    /**
     * List sources for a specified customer.
     */
    listSources(id: string, params?: CustomerListSourcesParams, options?: RequestOptions): ApiListPromise<CustomerSource>;
    /**
     * When you create a new credit card, you must specify a customer or recipient on which to create it.
     *
     * If the card's owner has no default card, then the new card will become the default.
     * However, if the owner already has a default, then it will not change.
     * To change the default, you should [update the customer](https://api.example.com to have a new default_source.
     */
    createSource(id: string, params: CustomerCreateSourceParams, options?: RequestOptions): Promise<Response<CustomerSource>>;
    /**
     * Retrieve a specified source for a given customer.
     */
    retrieveSource(customerId: string, id: string, params?: CustomerRetrieveSourceParams, options?: RequestOptions): Promise<Response<CustomerSource>>;
    /**
     * Update a specified source for a given customer.
     */
    updateSource(customerId: string, id: string, params?: CustomerUpdateSourceParams, options?: RequestOptions): Promise<Response<CustomerSource>>;
    /**
     * Delete a specified source for a given customer.
     */
    deleteSource(customerId: string, id: string, params?: CustomerDeleteSourceParams, options?: RequestOptions): Promise<Response<CustomerSource | DeletedCustomerSource>>;
    /**
     * Verify a specified bank account for a given customer.
     */
    verifySource(customerId: string, id: string, params?: CustomerVerifySourceParams, options?: RequestOptions): Promise<Response<BankAccount>>;
    /**
     * Deletes an existing tax_id object.
     */
    deleteTaxId(customerId: string, id: string, params?: CustomerDeleteTaxIdParams, options?: RequestOptions): Promise<Response<DeletedTaxId>>;
    /**
     * Retrieves the tax_id object with the given identifier.
     */
    retrieveTaxId(customerId: string, id: string, params?: CustomerRetrieveTaxIdParams, options?: RequestOptions): Promise<Response<TaxId>>;
    /**
     * Returns a list of tax IDs for a customer.
     */
    listTaxIds(id: string, params?: CustomerListTaxIdsParams, options?: RequestOptions): ApiListPromise<TaxId>;
    /**
     * Creates a new tax_id object for a customer.
     */
    createTaxId(id: string, params: CustomerCreateTaxIdParams, options?: RequestOptions): Promise<Response<TaxId>>;
}

export declare class QuoteResource extends VendorResource {
    /**
     * Returns a list of your quotes.
     */
    list(params?: QuoteListParams, options?: RequestOptions): ApiListPromise<Quote>;
    /**
     * A quote models prices and services for a customer. Default options for header, description, footer, and expires_at can be set in the dashboard via the [quote template](https://api.example.com
     */
    create(params?: QuoteCreateParams, options?: RequestOptions): Promise<Response<Quote>>;
    /**
     * Retrieves the quote with the given ID.
     */
    retrieve(id: string, params?: QuoteRetrieveParams, options?: RequestOptions): Promise<Response<Quote>>;
    /**
     * A quote models prices and services for a customer.
     */
    update(id: string, params?: QuoteUpdateParams, options?: RequestOptions): Promise<Response<Quote>>;
    /**
     * Accepts the specified quote.
     */
    accept(id: string, params?: QuoteAcceptParams, options?: RequestOptions): Promise<Response<Quote>>;
    /**
     * Cancels the quote.
     */
    cancel(id: string, params?: QuoteCancelParams, options?: RequestOptions): Promise<Response<Quote>>;
    /**
     * Finalizes the quote.
     */
    finalizeQuote(id: string, params?: QuoteFinalizeQuoteParams, options?: RequestOptions): Promise<Response<Quote>>;
    /**
     * Download the PDF for a finalized quote. Explanation for special handling can be found [here](https://api.example.com
     */
    pdf(id: string, params?: QuotePdfParams, options?: RequestOptions): Promise<VendorStreamResponse>;
    /**
     * When retrieving a quote, there is an includable [computed.upfront.line_items](https://api.example.com property containing the first handful of those items. There is also a URL where you can retrieve the full (paginated) list of upfront line items.
     */
    listComputedUpfrontLineItems(id: string, params?: QuoteListComputedUpfrontLineItemsParams, options?: RequestOptions): ApiListPromise<LineItem>;
    /**
     * When retrieving a quote, there is an includable line_items property containing the first handful of those items. There is also a URL where you can retrieve the full (paginated) list of line items.
     */
    listLineItems(id: string, params?: QuoteListLineItemsParams, options?: RequestOptions): ApiListPromise<LineItem>;
}

export declare class VendorError extends Error {
    readonly message: string;
    readonly userMessage?: string;
    readonly type: string;
    readonly raw: unknown;
    readonly rawType?: RawErrorType;
    readonly headers?: {
        [header: string]: string;
    };
    readonly requestId?: string;
    readonly detail?: string | Error | HttpClientResponseError;
    readonly statusCode?: number;
    /**
     * For card errors resulting from a card issuer decline, a short string indicating [how to proceed with an error](https://api.example.com if they provide one.
     */
    readonly advice_code?: string;
    /**
     * For card errors, the ID of the failed charge.
     */
    readonly charge?: string;
    /**
     * For some errors that could be handled programmatically, a short string indicating the [error code](https://api.example.com reported.
     */
    readonly code?: string;
    /**
     * For card errors resulting from a card issuer decline, a short string indicating the [card issuer's reason for the decline](https://api.example.com if they provide one.
     */
    readonly decline_code?: string;
    /**
     * A URL to more information about the [error code](https://api.example.com reported.
```
