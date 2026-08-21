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

export type RequestOptions = {
  /**
   * Sets a timeout, in milliseconds, on HTTP requests made by an SDK method. If
   * `fetchOptions.signal` is set then it will take precedence over this option.
   */
  timeoutMs?: number;
  /**
   * Set or override a retry policy on HTTP calls.
   */
  retries?: RetryConfig;
  /**
   * Specifies the status codes which should be retried using the given retry policy.
   */
  retryCodes?: string[];
  /**
   * Overrides the base server URL that will be used by an operation.
   */
  serverURL?: string | URL;
  /**
   * @deprecated `fetchOptions` has been flattened into `RequestOptions`.
   *
   * Sets various request options on the `fetch` call made by an SDK method.
   *
   * @see {@link https://api.example.com
   */
  fetchOptions?: Omit<RequestInit, "method" | "body">;
} & Omit<RequestInit, "method" | "body">;

type RequestConfig = {
  method: string;
  path: string;
  baseURL?: string | URL | undefined;
  query?: string;
  body?: RequestInit["body"];
  headers?: HeadersInit;
  security?: SecurityState | null;
  uaHeader?: string;
  userAgent?: string | undefined;
  timeoutMs?: number;
};

const gt: unknown = typeof globalThis === "undefined" ? null : globalThis;
const webWorkerLike = typeof gt === "object"
  && gt != null
  && "importScripts" in gt
