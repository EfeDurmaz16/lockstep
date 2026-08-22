files: {
    /**
     * List Files
     * @param query Query parameters.
     * @example
     * await client.files.list()
     */
    list: (query?: FilesListParams, headers?: { "Vendor-version"?: string | number | boolean; "x-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<FileListResponse>;
    /**
     * Upload File
     * @param body Request body.
     * @example
     * await client.files.create({ ... })
     */
    create: (body: FilesCreateBody, headers?: { "Vendor-version"?: string | number | boolean }, opts?: RequestOptions) => Promise<FileMetadataSchema>;
    /**
     * Get File Metadata
     * @param file_id Path parameter.
     */
    get_file_metadata_v1_files_file_id_get: (file_id: string, headers?: { "Vendor-version"?: string | number | boolean; "x-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<FileMetadataSchema>;
    /**
     * Delete File
     * @param file_id Path parameter.
     */
    delete_file_v1_files_file_id_delete: (file_id: string, headers?: { "Vendor-version"?: string | number | boolean; "x-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<FileDeleteResponse>;
    /**
     * Get File Metadata
     * @param file_id Path parameter.
     */
    beta_get_file_metadata_v1_files_file_id_get: (file_id: string, headers?: { "Vendor-beta"?: string | number | boolean; "Vendor-version"?: string | number | boolean; "x-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<BetaFileMetadataSchema>;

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
