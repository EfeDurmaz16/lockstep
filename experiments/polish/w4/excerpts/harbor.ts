export class HarborClient {
constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const listFn = HarborClient.prototype.listCustomers.bind(this);
    const createFn = HarborClient.prototype.createCustomer.bind(this);
    const getFn = HarborClient.prototype.getCustomer.bind(this);
    const updateFn = HarborClient.prototype.updateCustomer.bind(this);
    const paginateCustomersFn = HarborClient.prototype.paginateCustomers.bind(this);
    const listAllCustomersFn = HarborClient.prototype.listAllCustomers.bind(this);
    this.customers = {
    list: (opts) => listFn(opts),
    create: (body, opts) => createFn(body, opts),
    get: (id, opts) => getFn(id, opts),

customers: {
    /**
     * List customers
     * @returns ok
     * @example
     * await client.customers.list()
     */
    list: (opts?: RequestOptions) => Promise<Array<Customer>>;
    /**
     * Create a customer
     * @param body Request body.
     * @returns created
     * @example
     * await client.customers.create({ ... })
     */
    create: (body: NewCustomer, opts?: RequestOptions) => Promise<Customer>;
    /**
     * Fetch a customer
     * @param id Path parameter.
     * @returns ok
     */
    get: (id: string, opts?: RequestOptions) => Promise<Customer>;
    /**
     * Update a customer
     * @param id Path parameter.
     * @param body Request body.
     * @returns ok
     */
    update: (id: string, body: NewCustomer, opts?: RequestOptions) => Promise<Customer>;
    /**
     * List customers (all pages)
     * @returns ok
     * @example
     * for await (const row of client.customers.paginate()) {}
     */
    paginate: () => AsyncGenerator<Customer>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List customers (all pages)
     * @returns ok

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string>;
  readonly code?: string;
  readonly type?: string;
  readonly requestId?: string;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string, code?: string, type?: string) {
    super(requestId ? `${status} ${requestId}` : String(status));
    Object.assign(this, { name: "ApiError", status, body, headers, requestId, code: code ?? errorCode(body), type });
  }
}

export class AuthenticationError extends ApiError {
  readonly type = "authentication_error";
