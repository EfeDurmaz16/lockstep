export class PolarSliceClient {
constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const listFn = PolarSliceClient.prototype.checkouts_list.bind(this);
    const createFn = PolarSliceClient.prototype.checkouts_create.bind(this);
    const paginateCheckouts_listFn = PolarSliceClient.prototype.paginateCheckouts_list.bind(this);
    const listAllCheckouts_listFn = PolarSliceClient.prototype.listAllCheckouts_list.bind(this);
    this.checkouts = {
    list: (query, opts) => listFn(query, opts),
    create: (body, opts) => createFn(body, opts),
    paginate: (query?: CheckoutsListParams) => paginateCheckouts_listFn(query),
    listAll: (query?: CheckoutsListParams) => listAllCheckouts_listFn(query),
    };

checkouts: {
    /**
     * checkouts.list
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param query Query fields page.
     * @returns Returns items, id, status.
     * @example
     * await client.checkouts.list()
     */
    list: (query?: CheckoutsListParams, opts?: RequestOptions) => Promise<{
  items?: Array<Checkout>;
}>;
    /**
     * checkouts.create
     *
     * Create writes a new checkout and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param body Body fields product_id; required product_id.
     * @returns Returns id, status.
     * @example
     * await client.checkouts.create({ ... })
     */
    create: (body: CheckoutsCreateBody, opts?: RequestOptions) => Promise<Checkout>;
    /**
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.checkouts.paginate()) {}
     */
    paginate: (query?: CheckoutsListParams) => AsyncGenerator<Checkout>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.checkouts.listAll()) {}
     */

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
