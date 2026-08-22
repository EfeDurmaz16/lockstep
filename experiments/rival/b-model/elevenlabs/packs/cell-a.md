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
    "ask": "Read one agent-testing record.",
    "resource": "agent-testing"
  },
  {
    "kind": "list-filter",
    "ask": "List agent-testing with a filter.",
    "resource": "agent-testing"
  },
  {
    "kind": "cursor",
    "ask": "Follow the cursor to the next page of agent-testing.",
    "resource": "agent-testing"
  },
  {
    "kind": "nested",
    "ask": "Fetch the nested agents-insights collection.",
    "resource": "agents-insights"
  },
  {
    "kind": "create-read",
    "ask": "Create a agents-platform record then read it back.",
    "resource": "agents-platform"
  },
  {
    "kind": "missing",
    "ask": "Read a agent-testing id that does not exist.",
    "resource": "agent-testing"
  },
  {
    "kind": "rate-limit",
    "ask": "Call a agent-testing read that is rate limited.",
    "resource": "agent-testing"
  }
]
```

## Client source

```ts
convaiAgentTesting: {
    /**
     * Get Agent Response Test By Id
     * @param test_id Path parameter.
     */
    get: (test_id: string, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<GetResponseUnitTestResponseModel | GetToolCallUnitTestResponseModel | GetSimulationTestResponseModel>;
    /**
     * List Agent Response Tests
     * @param query Query parameters.
     * @example
     * await client.convaiAgentTesting.list()
     */
    list: (query?: AgentTestingListParams, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<GetTestsPageResponseModel>;
    /**
     * Update Agent Response Test
     * @param test_id Path parameter.
     * @param body Request body.
     */
    update: (test_id: string, body: UpdateResponseUnitTestRequest | UpdateToolCallUnitTestRequest | UpdateSimulationTestRequest, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<GetResponseUnitTestResponseModel | GetToolCallUnitTestResponseModel | GetSimulationTestResponseModel>;
    /**
     * Delete Agent Response Test
     * @param test_id Path parameter.
     */
    delete: (test_id: string, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<unknown>;
    /**
     * List Agent Response Tests (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.convaiAgentTesting.paginate()) {}
     */
    paginate: (query?: AgentTestingListParams) => AsyncGenerator<UnitTestSummaryResponseModel>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List Agent Response Tests (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.convaiAgentTesting.listAll()) {}
     */
    listAll: (query?: AgentTestingListParams) => AsyncGenerator<UnitTestSummaryResponseModel>;
  };

    this.convaiAgentTesting = {
    get: (test_id, headers, opts) => getFn(test_id, headers, opts),
    list: (query, headers, opts) => listFn(query, headers, opts),
    update: (test_id, body, headers, opts) => updateFn(test_id, body, headers, opts),
    delete: (test_id, headers, opts) => delete_Fn(test_id, headers, opts),
    paginate: (query?: AgentTestingListParams) => paginate_chat_response_tests_routeFn(query),
    listAll: (query?: AgentTestingListParams) => listAll_chat_response_tests_routeFn(query),
    };

  convaiAgentsTopics: {
    /**
     * Get Agent Conversation Topics
     * @param agent_id Path parameter.
     * @param query Query parameters.
     */
    list: (agent_id: string, query?: AgentsInsightsListParams, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<GetAgentTopicsResponseModel>;
  };

    this.convaiAgentsTopics = {
    list: (agent_id, query, headers, opts) => listFn_2(agent_id, query, headers, opts),
    };

  convaiTags: {
    /**
     * Get Conversation Tag
     * @param tag_id Path parameter.
     */
    get: (tag_id: string, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<ConversationTagResponseModel>;
    /**
     * List Conversation Tags
     * @param query Query parameters.
     * @example
     * await client.convaiTags.list()
     */
    list: (query?: AgentsPlatformListParams, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<GetConversationTagsPageResponseModel>;
    /**
     * Create Conversation Tag
     * @param body Request body.
     * @example
     * await client.convaiTags.create({ ... })
     */
    create: (body: CreateConversationTagRequestModel, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<ConversationTagResponseModel>;
    /**
     * Update Conversation Tag
     * @param tag_id Path parameter.
     * @param body Request body.
     */
    update: (tag_id: string, body: PatchConversationTagRequestModel, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<ConversationTagResponseModel>;
    /**
     * List Conversation Tags (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.convaiTags.paginate()) {}
     */
    paginate: (query?: AgentsPlatformListParams) => AsyncGenerator<ConversationTagResponseModel>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List Conversation Tags (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.convaiTags.listAll()) {}
     */
    listAll: (query?: AgentsPlatformListParams) => AsyncGenerator<ConversationTagResponseModel>;
  };

    this.convaiTags = {
    get: (tag_id, headers, opts) => getFn_2(tag_id, headers, opts),
    list: (query, headers, opts) => listFn_3(query, headers, opts),
    create: (body, headers, opts) => createFn_2(body, headers, opts),
    update: (tag_id, body, headers, opts) => updateFn_2(tag_id, body, headers, opts),
    paginate: (query?: AgentsPlatformListParams) => paginate_conversation_tags_routeFn(query),
    listAll: (query?: AgentsPlatformListParams) => listAll_conversation_tags_routeFn(query),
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
