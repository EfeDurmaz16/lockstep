// @ts-nocheck
// Source: https://github.com/openai/openai-node at 015ddc917420df528d19866c135634cd7e5f8e3a, src/resources/vector-stores/vector-stores.ts
// Lines 152, 336-352 copied verbatim; the closing lines are added. License: Apache-2.0.
export class VectorStores extends APIResource {
  search(
    vectorStoreID: string,
    body: VectorStoreSearchParams,
    options?: RequestOptions,
  ): PagePromise<VectorStoreSearchResponsesPage, VectorStoreSearchResponse> {
    return this._client.getAPIList(
      path`/vector_stores/${vectorStoreID}/search`,
      Page<VectorStoreSearchResponse>,
      resolveResourceRequestOptions(options, (options) => ({
        body,
        method: 'post',
        ...options,
        headers: buildHeaders([{ 'OpenAI-Beta': 'assistants=v2' }, options?.headers]),
        __security: { bearerAuth: true },
      })),
    );
  }
}
