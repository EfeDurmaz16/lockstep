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
export declare abstract class Methods {
    readonly admin: {
        apps: {
approved: {
                /**
                 * @description List approved apps for an org or workspace.
                 * @see {@link https://api.example.com `admin.apps.approved.list` API reference}.
                 */
                list: MethodWithRequiredArgument<AdminAppsApprovedListArguments, AdminAppsApprovedListResponse>;
            };
            /**
             * @description Clear an app resolution.
             * @see {@link https://api.example.com
        };
    };
}

    abstract readonly code: ErrorCode;
    constructor(message: string, options?: ErrorOptions);
}
export declare class WebAPIPlatformError extends VendorError {
    readonly code = ErrorCode.PlatformError;
    readonly data: WebAPICallResult & {
        error: string;
    };
    constructor(result: WebAPICallResult & {
        error: string;
    });
}
export declare class WebAPIRequestError extends VendorError {
    readonly code = ErrorCode.RequestError;
    readonly original: Error;
    constructor(original: Error);
}
export declare class WebAPIHTTPError extends VendorError {
    readonly code = ErrorCode.HTTPError;
    readonly statusCode: number;
    readonly statusMessage: string;
    readonly headers: Record<string, string>;
    readonly body?: any;
    constructor(statusCode: number, statusMessage: string, headers: Record<string, string>, body?: any);
}
export declare class WebAPIRateLimitedError extends VendorError {
    readonly code = ErrorCode.RateLimitedError;
    readonly retryAfter: number;
    constructor(retryAfter: number);
}
```
