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
    "kind": "list-filter",
    "ask": "List admin-apps-approved with a filter.",
    "resource": "admin-apps-approved"
  },
  {
    "kind": "cursor",
    "ask": "Follow the cursor to the next page of admin-apps-approved.",
    "resource": "admin-apps-approved"
  }
]
```

## Client source

```ts
adminAppsApproved: {
    /**
     * admin-apps-approved.list
     * @param query Query parameters.
     * operationId: admin_apps_approved_list
     * @example
     * await client.adminAppsApproved.list()
     */
    list: (query?: { token: string; limit?: number; cursor?: string; team_id?: string; enterprise_id?: string }, opts?: RequestOptions) => Promise<{
  ok: boolean;
}>;
    /**
     * Walk every page
     * @param query Query parameters.
     * operationId: admin_apps_approved_list
     * @example
     * for await (const row of client.adminAppsApproved.paginate()) {}
     */
    paginate: (query?: { token: string; limit?: number; cursor?: string; team_id?: string; enterprise_id?: string }) => AsyncGenerator<unknown>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Walk every page
     * @param query Query parameters.
     * operationId: admin_apps_approved_list
     * @example
     * for await (const row of client.adminAppsApproved.listAll()) {}
     */
    listAll: (query?: { token: string; limit?: number; cursor?: string; team_id?: string; enterprise_id?: string }) => AsyncGenerator<unknown>;
  };

    this.adminAppsApproved = {
    list: (query, opts) => listFn(query, opts),
    paginate: (query?: { token: string; limit?: number; cursor?: string; team_id?: string; enterprise_id?: string }) => paginateAdmin_apps_approved_listFn(query),
    listAll: (query?: { token: string; limit?: number; cursor?: string; team_id?: string; enterprise_id?: string }) => listAllAdmin_apps_approved_listFn(query),
    };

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
  constructor(aborted = false) {
    super(0, { error: aborted ? "aborted" : "timeout" }, {}, undefined, undefined, "timeout");
    this.name = "TimeoutError";
    this.aborted = aborted;
  }
}

export class NotFoundError extends ApiError {
  readonly type = "not_found";
}

export class ConflictError extends ApiError {
  readonly type = "conflict";
}
```
