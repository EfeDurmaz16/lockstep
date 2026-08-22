benefitGrants: {
    /**
     * List Benefit Grants
     * @param query Query parameters.
     * operationId: benefit-grants:list
     * @example
     * await client.benefitGrants.list()
     */
    list: (query?: { organization_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; is_granted?: boolean | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "granted_at" | "-granted_at" | "revoked_at" | "-revoked_at"> | unknown }, opts?: RequestOptions) => Promise<ListResource_BenefitGrant>;
    /**
     * List Benefit Grants (all pages)
     * @param query Query parameters.
     * operationId: benefit-grants:list
     * @example
     * for await (const row of client.benefitGrants.paginate()) {}
     */
    paginate: (query?: { organization_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; is_granted?: boolean | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "granted_at" | "-granted_at" | "revoked_at" | "-revoked_at"> | unknown }) => AsyncGenerator<BenefitGrant>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List Benefit Grants (all pages)
     * @param query Query parameters.
     * operationId: benefit-grants:list
     * @example
     * for await (const row of client.benefitGrants.listAll()) {}
     */
    listAll: (query?: { organization_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; is_granted?: boolean | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "granted_at" | "-granted_at" | "revoked_at" | "-revoked_at"> | unknown }) => AsyncGenerator<BenefitGrant>;
  };

    this.benefitGrants = {
    list: (query, opts) => listFn(query, opts),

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
}

export class RateLimitError extends ApiError {
  readonly type = "rate_limit_error";
  retryAfter?: number;
}

export class BadRequestError extends ApiError {
  readonly type = "invalid_request";
  param?: string;
}

export class TimeoutError extends ApiError {
  readonly type = "timeout";
  aborted: boolean;
