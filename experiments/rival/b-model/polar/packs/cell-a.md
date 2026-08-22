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
export class Customers extends ClientSDK {
  private _members?: VendorMembers;
  get members(): VendorMembers {
    return (this._members ??= new VendorMembers(this._options));
  }

  /**
   * List Customers
   *
   * @remarks
   * List customers.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async list(
    request: CustomersListRequest,
    options?: RequestOptions,
  ): Promise<PageIterator<CustomersListResponse, { page: number }>> {
    return unwrapResultIterator(customersList(
      this,
      request,
      options,
    ));
  }

  /**
   * Create Customer
   *
   * @remarks
   * Create a customer.
   *
   * **Scopes**: `customers:write`
   */
  async create(
    request: CustomerCreate,
    options?: RequestOptions,
  ): Promise<Customer> {
    return unwrapAsync(customersCreate(
      this,
      request,
      options,
    ));
  }

  /**
   * Export Customers
   *
   * @remarks
   * Export customers as a CSV file.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async export(
    request: CustomersExportRequest,
    options?: RequestOptions,
  ): Promise<string> {
    return unwrapAsync(customersExport(
      this,
      request,
      options,
    ));
  }

  /**
   * Get Customer
   *
   * @remarks
   * Get a customer by ID.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async get(
    request: CustomersGetRequest,
    options?: RequestOptions,
  ): Promise<Customer> {
    return unwrapAsync(customersGet(
      this,
      request,
      options,
    ));
  }

  /**
   * Delete Customer
   *
   * @remarks
   * Delete a customer.
   *
   * This action cannot be undone and will immediately:
   * - Cancel any active subscriptions for the customer
   * - Revoke all their benefits
   * - Clear any `external_id`
   *
   * Use it only in the context of deleting a user within your
   * own service. Otherwise, use more granular API endpoints to cancel
   * a specific subscription or revoke certain benefits.
   *
   * Note: The customers information will nonetheless be retained for historic
   * orders and subscriptions.
   *
   * Set `anonymize=true` to also anonymize PII for GDPR compliance.
   *
   * **Scopes**: `customers:write`
   */
  async delete(
    request: CustomersDeleteRequest,
    options?: RequestOptions,
  ): Promise<void> {
    return unwrapAsync(customersDelete(
      this,
      request,
      options,
    ));
  }

  /**
   * Update Customer
   *
   * @remarks
   * Update a customer.
   *
   * **Scopes**: `customers:write`
   */
  async update(
    request: CustomersUpdateRequest,
    options?: RequestOptions,
  ): Promise<Customer> {
    return unwrapAsync(customersUpdate(
      this,
      request,
      options,
    ));
  }

  /**
   * Get Customer by External ID
   *
   * @remarks
   * Get a customer by external ID.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async getExternal(
    request: CustomersGetExternalRequest,
    options?: RequestOptions,
  ): Promise<Customer> {
    return unwrapAsync(customersGetExternal(
      this,
      request,
      options,
    ));
  }

  /**
   * Delete Customer by External ID
   *
   * @remarks
   * Delete a customer by external ID.
   *
   * Immediately cancels any active subscriptions and revokes any active benefits.
   *
   * Set `anonymize=true` to also anonymize PII for GDPR compliance.
   *
   * **Scopes**: `customers:write`
   */
  async deleteExternal(
    request: CustomersDeleteExternalRequest,
    options?: RequestOptions,
  ): Promise<void> {
    return unwrapAsync(customersDeleteExternal(
      this,
      request,
      options,
    ));
  }

  /**
   * Update Customer by External ID
   *
   * @remarks
   * Update a customer by external ID.
   *
   * **Scopes**: `customers:write`
   */
  async updateExternal(
    request: CustomersUpdateExternalRequest,
    options?: RequestOptions,
  ): Promise<Customer> {
    return unwrapAsync(customersUpdateExternal(
      this,
      request,
      options,
    ));
  }

  /**
   * Get Customer State
   *
   * @remarks
   * Get a customer state by ID.
   *
   * The customer state includes information about
   * the customer's active subscriptions and benefits.
   *
   * It's the ideal endpoint to use when you need to get a full overview
   * of a customer's status.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async getState(
    request: CustomersGetStateRequest,
    options?: RequestOptions,
  ): Promise<CustomerState> {
    return unwrapAsync(customersGetState(
      this,
      request,
      options,
    ));
  }

  /**
   * Get Customer State by External ID
   *
   * @remarks
   * Get a customer state by external ID.
   *
   * The customer state includes information about
   * the customer's active subscriptions and benefits.
   *
   * It's the ideal endpoint to use when you need to get a full overview
   * of a customer's status.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async getStateExternal(
    request: CustomersGetStateExternalRequest,
    options?: RequestOptions,
  ): Promise<CustomerState> {
    return unwrapAsync(customersGetStateExternal(
      this,
      request,
      options,
    ));
  }

  /**
   * List Customer Payment Methods
   *
   * @remarks
   * Get saved payment methods of a customer.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async listPaymentMethods(
    request: CustomersListPaymentMethodsRequest,
    options?: RequestOptions,
  ): Promise<
    PageIterator<CustomersListPaymentMethodsResponse, { page: number }>
  > {
    return unwrapResultIterator(customersListPaymentMethods(
      this,
      request,
      options,
    ));
  }

  /**
   * List Customer Payment Methods by External ID
   *
   * @remarks
   * Get saved payment methods of a customer by external ID.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async listPaymentMethodsExternal(
    request: CustomersListPaymentMethodsExternalRequest,
    options?: RequestOptions,
  ): Promise<
    PageIterator<CustomersListPaymentMethodsExternalResponse, { page: number }>
  > {
    return unwrapResultIterator(customersListPaymentMethodsExternal(
      this,
      request,
      options,
    ));
  }
}

export declare class AlreadyActiveSubscriptionError extends VendorError {
    error: "AlreadyActiveSubscriptionError";
    detail: string;
    /** The original data that was passed to this error instance. */
    data$: AlreadyActiveSubscriptionErrorData;
    constructor(err: AlreadyActiveSubscriptionErrorData, httpMeta: {
        response: Response;
        request: Request;
        body: string;
    });
}
export declare const AlreadyActiveSubscriptionError$inboundSchema: z.ZodMiniType<AlreadyActiveSubscriptionError, unknown>;
```
