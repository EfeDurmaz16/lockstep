// @ts-nocheck
// Source: https://github.com/kinde-oss/management-api-js at f73777c3d20dfb30926e8e96bb899cb53198e988, lib/api/sdk.gen.ts
// Lines 598-653 copied verbatim; the closing lines are added. License: MIT.
export class ApiKeys {
  /**
   * Get API keys
   *
   * Returns a list of API keys.
   *
   * <div>
   * <code>read:api_keys</code>
   * </div>
   *
   */
  public static getApiKeys<ThrowOnError extends boolean = false>(
    options?: Options<GetApiKeysData, ThrowOnError>,
  ) {
    return (options?.client ?? client).get<
      GetApiKeysResponses,
      GetApiKeysErrors,
      ThrowOnError,
      "data"
    >({
      responseStyle: "data",
      security: [{ scheme: "bearer", type: "http" }],
      url: "/api/v1/api_keys",
      ...options,
    });
  }

  /**
   * Create API key
   *
   * Create a new API key.
   *
   * <div>
   * <code>create:api_keys</code>
   * </div>
   *
   */
  public static createApiKey<ThrowOnError extends boolean = false>(
    options: Options<CreateApiKeyData, ThrowOnError>,
  ) {
    return (options.client ?? client).post<
      CreateApiKeyResponses,
      CreateApiKeyErrors,
      ThrowOnError,
      "data"
    >({
      responseStyle: "data",
      security: [{ scheme: "bearer", type: "http" }],
      url: "/api/v1/api_keys",
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...options.headers,
      },
    });
  }
}
