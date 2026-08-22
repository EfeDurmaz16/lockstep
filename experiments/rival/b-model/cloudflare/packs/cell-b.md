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
    "ask": "Read one accounts record.",
    "resource": "accounts"
  },
  {
    "kind": "list-filter",
    "ask": "List accounts with a filter.",
    "resource": "accounts"
  },
  {
    "kind": "nested",
    "ask": "Fetch the nested zero-trust-accounts collection.",
    "resource": "zero-trust-accounts"
  },
  {
    "kind": "create-read",
    "ask": "Create a accounts record then read it back.",
    "resource": "accounts"
  },
  {
    "kind": "missing",
    "ask": "Read a accounts id that does not exist.",
    "resource": "accounts"
  },
  {
    "kind": "rate-limit",
    "ask": "Call a accounts read that is rate limited.",
    "resource": "accounts"
  }
]
```

## Client source

```ts
export class BaseAccounts extends APIResource {
  static override readonly _key: readonly ['accounts'] = Object.freeze(['accounts'] as const);

  /**
   * Create an account (only available for tenant admins at this time)
   *
   * @example
   * ```ts
   * const account = await client.accounts.create({
   *   name: 'name',
   * });
   * ```
   */
  create(body: AccountCreateParams, options?: RequestOptions): APIPromise<Account> {
    return (
      this._client.post('/accounts', { body, ...options }) as APIPromise<{ result: Account }>
    )._thenUnwrap((obj) => obj.result);
  }

  /**
   * Update an existing account.
   *
   * @example
   * ```ts
   * const account = await client.accounts.update({
   *   account_id: '023e105f4ecef8ad9ca31a8372d0c353',
   *   id: '023e105f4ecef8ad9ca31a8372d0c353',
   *   name: 'Demo Account',
   *   type: 'standard',
   * });
   * ```
   */
  update(params: AccountUpdateParams, options?: RequestOptions): APIPromise<Account> {
    const { account_id, ...body } = params;
    return (
      this._client.put(path`/accounts/${account_id}`, { body, ...options }) as APIPromise<{ result: Account }>
    )._thenUnwrap((obj) => obj.result);
  }

  /**
   * List all accounts you have ownership or verified access to.
   *
   * @example
   * ```ts
   * // Automatically fetches more pages as needed.
   * for await (const account of client.accounts.list()) {
   *   // ...
   * }
   * ```
   */
  list(
    query: AccountListParams | null | undefined = {},
    options?: RequestOptions,
  ): PagePromise<AccountsV4PagePaginationArray, Account> {
    return this._client.getAPIList('/accounts', V4PagePaginationArray<Account>, { query, ...options });
  }

  /**
   * Delete a specific account (only available for tenant admins at this time). This
   * is a permanent operation that will delete any zones or other resources under the
   * account
   *
   * @example
   * ```ts
   * const account = await client.accounts.delete({
   *   account_id: 'account_id',
   * });
   * ```
   */
  delete(params: AccountDeleteParams, options?: RequestOptions): APIPromise<AccountDeleteResponse | null> {
    const { account_id } = params;
    return (
      this._client.delete(path`/accounts/${account_id}`, options) as APIPromise<{
        result: AccountDeleteResponse | null;
      }>
    )._thenUnwrap((obj) => obj.result);
  }

  /**
   * Get information about a specific account that you are a member of.
   *
   * @example
   * ```ts
   * const account = await client.accounts.get({
   *   account_id: '023e105f4ecef8ad9ca31a8372d0c353',
   * });
   * ```
   */
  get(params: AccountGetParams, options?: RequestOptions): APIPromise<Account> {
    const { account_id } = params;
    return (
      this._client.get(path`/accounts/${account_id}`, options) as APIPromise<{ result: Account }>
    )._thenUnwrap((obj) => obj.result);
  }
}

export declare class VendorError extends Error {
}
export declare class APIError<TStatus extends number | undefined = number | undefined, THeaders extends Headers | undefined = Headers | undefined, TError extends Object | undefined = Object | undefined> extends VendorError {
    /** HTTP status for the response that caused the error */
    readonly status: TStatus;
    /** HTTP headers for the response that caused the error */
    readonly headers: THeaders;
    /** JSON body of the response that caused the error */
    readonly error: TError;
    readonly errors: Array<Shared.ErrorData>;
    constructor(status: TStatus, error: TError, message: string | undefined, headers: THeaders);
    private static makeMessage;
    static generate(status: number | undefined, errorResponse: Object | undefined, message: string | undefined, headers: Headers | undefined): APIError;
}
export declare class APIUserAbortError extends APIError<undefined, undefined, undefined> {
    constructor({ message }?: {
        message?: string;
    });
}
export declare class APIConnectionError extends APIError<undefined, undefined, undefined> {
    constructor({ message, cause }: {
        message?: string | undefined;
        cause?: Error | undefined;
    });
}
export declare class APIConnectionTimeoutError extends APIConnectionError {
    constructor({ message }?: {
        message?: string;
    });
}
export declare class BadRequestError extends APIError<400, Headers> {
}
export declare class AuthenticationError extends APIError<401, Headers> {
}
export declare class PermissionDeniedError extends APIError<403, Headers> {
}
export declare class NotFoundError extends APIError<404, Headers> {
}
export declare class ConflictError extends APIError<409, Headers> {
}
```
