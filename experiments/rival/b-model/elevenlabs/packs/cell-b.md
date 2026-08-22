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
export declare class TestsClient {
    protected readonly _options: NormalizedClientOptions<TestsClient.Options>;
    protected _folders: FoldersClient | undefined;
    protected _invocations: InvocationsClient | undefined;
    constructor(options?: TestsClient.Options);
    get folders(): FoldersClient;
    get invocations(): InvocationsClient;
    /**
     * Creates a new agent response test.
     *
     * @param {Vendor.conversationalAi.TestsCreateRequestBody} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.create({
     *         type: "llm",
     *         name: "name"
     *     })
     */
    create(request: Vendor.conversationalAi.TestsCreateRequestBody, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.CreateAgentTestResponseModel>;
    private __create;
    /**
     * Moves multiple tests or folders from one folder to another.
     *
     * @param {Vendor.conversationalAi.BodyBulkMoveTestsToFolderV1ConvaiAgentTestingBulkMovePost} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.move({
     *         entityIds: ["entity_ids"]
     *     })
     */
    move(request: Vendor.conversationalAi.BodyBulkMoveTestsToFolderV1ConvaiAgentTestingBulkMovePost, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<unknown>;
    private __move;
    /**
     * Gets an agent response test by ID.
     *
     * @param {string} test_id - The id of a chat response test. This is returned on test creation.
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.get("TeaqRRdTcIfIu2i7BYfT")
     */
    get(test_id: string, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.conversationalAi.TestsGetResponse>;
    private __get;
    /**
     * Updates an agent response test by ID.
     *
     * @param {string} test_id - The id of a chat response test. This is returned on test creation.
     * @param {Vendor.conversationalAi.TestsUpdateRequestBody} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.update("TeaqRRdTcIfIu2i7BYfT", {
     *         type: "llm",
     *         name: "name"
     *     })
     */
    update(test_id: string, request: Vendor.conversationalAi.TestsUpdateRequestBody, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.conversationalAi.TestsUpdateResponse>;
    private __update;
    /**
     * Deletes an agent response test by ID.
     *
     * @param {string} test_id - The id of a chat response test. This is returned on test creation.
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.delete("TeaqRRdTcIfIu2i7BYfT")
     */
    delete(test_id: string, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<unknown>;
    private __delete;
    /**
     * Gets agent response test summaries for the requested test IDs.
     *
     * @param {Vendor.conversationalAi.ListTestsByIdsRequestModel} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.summaries({
     *         testIds: ["test_id_1", "test_id_2"]
     *     })
     */
    summaries(request: Vendor.conversationalAi.ListTestsByIdsRequestModel, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.GetTestsSummariesByIdsResponseModel>;
    private __summaries;
    /**
     * Lists all agent response tests with pagination support and optional search filtering.
     *
     * @param {Vendor.conversationalAi.TestsListRequest} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.list({
     *         cursor: "cursor",
     *         pageSize: 1,
     *         search: "search",
     *         parentFolderId: "parent_folder_id",
     *         types: ["llm"],
     *         includeFolders: true,
     *         sortMode: "default",
     *         sharingMode: "all"
     *     })
     */
    list(request?: Vendor.conversationalAi.TestsListRequest, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.GetTestsPageResponseModel>;
    private __list;
}

export declare class TestsClient {
    protected readonly _options: NormalizedClientOptions<TestsClient.Options>;
    protected _folders: FoldersClient | undefined;
    protected _invocations: InvocationsClient | undefined;
    constructor(options?: TestsClient.Options);
    get folders(): FoldersClient;
    get invocations(): InvocationsClient;
    /**
     * Creates a new agent response test.
     *
     * @param {Vendor.conversationalAi.TestsCreateRequestBody} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.create({
     *         type: "llm",
     *         name: "name"
     *     })
     */
    create(request: Vendor.conversationalAi.TestsCreateRequestBody, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.CreateAgentTestResponseModel>;
    private __create;
    /**
     * Moves multiple tests or folders from one folder to another.
     *
     * @param {Vendor.conversationalAi.BodyBulkMoveTestsToFolderV1ConvaiAgentTestingBulkMovePost} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.move({
     *         entityIds: ["entity_ids"]
     *     })
     */
    move(request: Vendor.conversationalAi.BodyBulkMoveTestsToFolderV1ConvaiAgentTestingBulkMovePost, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<unknown>;
    private __move;
    /**
     * Gets an agent response test by ID.
     *
     * @param {string} test_id - The id of a chat response test. This is returned on test creation.
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.get("TeaqRRdTcIfIu2i7BYfT")
     */
    get(test_id: string, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.conversationalAi.TestsGetResponse>;
    private __get;
    /**
     * Updates an agent response test by ID.
     *
     * @param {string} test_id - The id of a chat response test. This is returned on test creation.
     * @param {Vendor.conversationalAi.TestsUpdateRequestBody} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.update("TeaqRRdTcIfIu2i7BYfT", {
     *         type: "llm",
     *         name: "name"
     *     })
     */
    update(test_id: string, request: Vendor.conversationalAi.TestsUpdateRequestBody, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.conversationalAi.TestsUpdateResponse>;
    private __update;
    /**
     * Deletes an agent response test by ID.
     *
     * @param {string} test_id - The id of a chat response test. This is returned on test creation.
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.delete("TeaqRRdTcIfIu2i7BYfT")
     */
    delete(test_id: string, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<unknown>;
    private __delete;
    /**
     * Gets agent response test summaries for the requested test IDs.
     *
     * @param {Vendor.conversationalAi.ListTestsByIdsRequestModel} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.summaries({
     *         testIds: ["test_id_1", "test_id_2"]
     *     })
     */
    summaries(request: Vendor.conversationalAi.ListTestsByIdsRequestModel, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.GetTestsSummariesByIdsResponseModel>;
    private __summaries;
    /**
     * Lists all agent response tests with pagination support and optional search filtering.
     *
     * @param {Vendor.conversationalAi.TestsListRequest} request
     * @param {TestsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.tests.list({
     *         cursor: "cursor",
     *         pageSize: 1,
     *         search: "search",
     *         parentFolderId: "parent_folder_id",
     *         types: ["llm"],
     *         includeFolders: true,
     *         sortMode: "default",
     *         sharingMode: "all"
     *     })
     */
    list(request?: Vendor.conversationalAi.TestsListRequest, requestOptions?: TestsClient.RequestOptions): core.HttpResponsePromise<Vendor.GetTestsPageResponseModel>;
    private __list;
}

export declare class TopicsClient {
    protected readonly _options: NormalizedClientOptions<TopicsClient.Options>;
    constructor(options?: TopicsClient.Options);
    /**
     * Returns the latest topic discovery run results for a given agent.
     *
     * @param {string} agent_id - ID of the agent
     * @param {Vendor.conversationalAi.conversations.TopicsGetRequest} request
     * @param {TopicsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.topics.get("agent_id", {
     *         fromUnixSecs: 1,
     *         toUnixSecs: 1
     *     })
     */
    get(agent_id: string, request?: Vendor.conversationalAi.conversations.TopicsGetRequest, requestOptions?: TopicsClient.RequestOptions): core.HttpResponsePromise<Vendor.GetAgentTopicsResponseModel>;
    private __get;
}

export declare class TopicsClient {
    protected readonly _options: NormalizedClientOptions<TopicsClient.Options>;
    constructor(options?: TopicsClient.Options);
    /**
     * Returns the latest topic discovery run results for a given agent.
     *
     * @param {string} agent_id - ID of the agent
     * @param {Vendor.conversationalAi.conversations.TopicsGetRequest} request
     * @param {TopicsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.topics.get("agent_id", {
     *         fromUnixSecs: 1,
     *         toUnixSecs: 1
     *     })
     */
    get(agent_id: string, request?: Vendor.conversationalAi.conversations.TopicsGetRequest, requestOptions?: TopicsClient.RequestOptions): core.HttpResponsePromise<Vendor.GetAgentTopicsResponseModel>;
    private __get;
}

export declare class TagsClient {
    protected readonly _options: NormalizedClientOptions<TagsClient.Options>;
    constructor(options?: TagsClient.Options);
    /**
     * Assign one or more conversation tags to a conversation. Tags that are already assigned are ignored. Tags must belong to the same workspace.
     *
     * @param {string} conversation_id
     * @param {Vendor.conversationalAi.conversations.AssignConversationTagsRequestModel} request
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.assign("conversation_id", {
     *         tagIds: ["tag_ids"]
     *     })
     */
    assign(conversation_id: string, request: Vendor.conversationalAi.conversations.AssignConversationTagsRequestModel, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<void>;
    private __assign;
    /**
     * Remove a single conversation tag from a conversation.
     *
     * @param {string} conversation_id
     * @param {string} tag_id
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.unassign("conversation_id", "tag_id")
     */
    unassign(conversation_id: string, tag_id: string, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<void>;
    private __unassign;
    /**
     * List conversation tags for the workspace, ordered by most recently created first.
     *
     * @param {Vendor.conversationalAi.conversations.TagsListRequest} request
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.list({
     *         pageSize: 1,
     *         cursor: "cursor"
     *     })
     */
    list(request?: Vendor.conversationalAi.conversations.TagsListRequest, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<Vendor.GetConversationTagsPageResponseModel>;
    private __list;
    /**
     * Create a new conversation tag for the workspace.
     *
     * @param {Vendor.conversationalAi.conversations.CreateConversationTagRequestModel} request
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.create({
     *         title: "title"
     *     })
     */
    create(request: Vendor.conversationalAi.conversations.CreateConversationTagRequestModel, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<Vendor.ConversationTagResponseModel>;
    private __create;
    /**
     * Get a conversation tag by ID.
     *
     * @param {string} tag_id
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.get("tag_id")
     */
    get(tag_id: string, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<Vendor.ConversationTagResponseModel>;
    private __get;
    /**
     * Delete a conversation tag. Restricted to the tag owner or a workspace admin.
     *
     * @param {string} tag_id
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.delete("tag_id")
     */
    delete(tag_id: string, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<void>;
    private __delete;
    /**
     * Update a conversation tag's title and/or description. Restricted to the tag owner or a workspace admin.
     *
     * @param {string} tag_id
     * @param {Vendor.conversationalAi.conversations.PatchConversationTagRequestModel} request
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.update("tag_id")
     */
    update(tag_id: string, request?: Vendor.conversationalAi.conversations.PatchConversationTagRequestModel, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<Vendor.ConversationTagResponseModel>;
    private __update;
}

export declare class TagsClient {
    protected readonly _options: NormalizedClientOptions<TagsClient.Options>;
    constructor(options?: TagsClient.Options);
    /**
     * Assign one or more conversation tags to a conversation. Tags that are already assigned are ignored. Tags must belong to the same workspace.
     *
     * @param {string} conversation_id
     * @param {Vendor.conversationalAi.conversations.AssignConversationTagsRequestModel} request
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.assign("conversation_id", {
     *         tagIds: ["tag_ids"]
     *     })
     */
    assign(conversation_id: string, request: Vendor.conversationalAi.conversations.AssignConversationTagsRequestModel, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<void>;
    private __assign;
    /**
     * Remove a single conversation tag from a conversation.
     *
     * @param {string} conversation_id
     * @param {string} tag_id
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.unassign("conversation_id", "tag_id")
     */
    unassign(conversation_id: string, tag_id: string, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<void>;
    private __unassign;
    /**
     * List conversation tags for the workspace, ordered by most recently created first.
     *
     * @param {Vendor.conversationalAi.conversations.TagsListRequest} request
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.list({
     *         pageSize: 1,
     *         cursor: "cursor"
     *     })
     */
    list(request?: Vendor.conversationalAi.conversations.TagsListRequest, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<Vendor.GetConversationTagsPageResponseModel>;
    private __list;
    /**
     * Create a new conversation tag for the workspace.
     *
     * @param {Vendor.conversationalAi.conversations.CreateConversationTagRequestModel} request
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.create({
     *         title: "title"
     *     })
     */
    create(request: Vendor.conversationalAi.conversations.CreateConversationTagRequestModel, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<Vendor.ConversationTagResponseModel>;
    private __create;
    /**
     * Get a conversation tag by ID.
     *
     * @param {string} tag_id
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.get("tag_id")
     */
    get(tag_id: string, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<Vendor.ConversationTagResponseModel>;
    private __get;
    /**
     * Delete a conversation tag. Restricted to the tag owner or a workspace admin.
     *
     * @param {string} tag_id
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.delete("tag_id")
     */
    delete(tag_id: string, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<void>;
    private __delete;
    /**
     * Update a conversation tag's title and/or description. Restricted to the tag owner or a workspace admin.
     *
     * @param {string} tag_id
     * @param {Vendor.conversationalAi.conversations.PatchConversationTagRequestModel} request
     * @param {TagsClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.conversationalAi.conversations.tags.update("tag_id")
     */
    update(tag_id: string, request?: Vendor.conversationalAi.conversations.PatchConversationTagRequestModel, requestOptions?: TagsClient.RequestOptions): core.HttpResponsePromise<Vendor.ConversationTagResponseModel>;
    private __update;
}

export declare class BadRequestError extends errors.VendorError {
    constructor(body?: unknown, rawResponse?: core.RawResponse);
}
```
