You are scoring anonymized TypeScript API-client excerpts.
Do not guess the vendor or the generator. Do not mention product names.
You will not be told which sample is handwritten.
For each pair score Sample A and Sample B on readability (1-10) and ergonomics (1-10).
Say which sample you would ship: a, b, both, or neither. One short sentence why, in your own words.
Say which sample you believe is hand written: a, b, or unsure. One short sentence why.
Reply with JSON only: {"scores":[{"pair":1,"readabilityA":n,"readabilityB":n,"ergonomicsA":n,"ergonomicsB":n,"ship":"a|b|both|neither","handwritten":"a|b|unsure","note":"...","handwrittenWhy":"..."}]}

## Pair 1

### Sample A

```ts
customers: {
    /**
     * List customers
     * operationId: listCustomers
     * @example
     * await client.customers.list()
     */
    list: (opts?: RequestOptions) => Promise<Array<Customer>>;
    /**
     * Create a customer
     * @param body Request body.
     * operationId: createCustomer
     * @example
     * await client.customers.create({"email":"user1@example.com","name":"name_1","phone":"phone_1"})
     */
    create: (body: NewCustomer, opts?: RequestOptions) => Promise<Customer>;
    /**
     * Fetch a customer
     * @param id Path parameter.
     * operationId: getCustomer
     * @example
     * await client.customers.get("customer_1")
     */
    get: (id: string, opts?: RequestOptions) => Promise<Customer>;
    /**
     * Update a customer
     * @param id Path parameter.
     * @param body Request body.
     * operationId: updateCustomer
     * @example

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
```

### Sample B

```ts
export function instanceOfCustomer(value) {
    if (!('id' in value) || value['id'] === undefined)
        return false;
    if (!('email' in value) || value['email'] === undefined)
        return false;
    if (!('name' in value) || value['name'] === undefined)
        return false;
    if (!('createdAt' in value) || value['createdAt'] === undefined)
        return false;
    return true;
}
export function CustomerFromJSON(json) {
    return CustomerFromJSONTyped(json, false);
}
export function CustomerFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'id': json['id'],
        'email': json['email'],
        'name': json['name'],
        'phone': json['phone'] == null ? undefined : json['phone'],
        'createdAt': json['created_at'],
    };
}
export function CustomerToJSON(json) {
    return CustomerToJSONTyped(json, false);
}
export function CustomerToJSONTyped(value, ignoreDiscriminator = false) {

export interface ModelError {
    /**
     * 
     * @type {string}
     * @memberof ModelError
     */
    error: string;
}

export function instanceOfModelError(value: object): value is ModelError {
    if (!('error' in value) || value['error'] === undefined) return false;
    return true;
}

export function ModelErrorFromJSON(json: any): ModelError {
    return ModelErrorFromJSONTyped(json, false);
}

export function ModelErrorFromJSONTyped(json: any, ignoreDiscriminator: boolean): ModelError {
    if (json == null) {
        return json;
    }
    return {
        
        'error': json['error'],
    };
}
```

