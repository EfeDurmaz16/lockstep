// @ts-nocheck
// Source: https://github.com/openai/openai-node at 015ddc917420df528d19866c135634cd7e5f8e3a, src/resources/files.ts
// Lines 133, 163-180, 298-303 copied verbatim; the closing lines are added. License: Apache-2.0.
export class Files extends APIResource {
  create(body: FileCreateParams, options?: RequestOptions): APIPromise<FileObject> {
    return this._client.post(
      '/files',
      resolveResourceRequestOptions(options, (options) =>
        multipartFormRequestOptions({ body, ...options, __security: { bearerAuth: true } }, this._client),
      ),
    );
  }

  /**
   * Returns information about a specific file.
   */
  retrieve(fileID: string, options?: RequestOptions): APIPromise<FileObject> {
    return this._client.get(
      path`/files/${fileID}`,
      resolveResourceRequestOptions(options, (options) => ({ ...options, __security: { bearerAuth: true } })),
    );
  }
  delete(fileID: string, options?: RequestOptions): APIPromise<FileDeleted> {
    return this._client.delete(
      path`/files/${fileID}`,
      resolveResourceRequestOptions(options, (options) => ({ ...options, __security: { bearerAuth: true } })),
    );
  }
}
