// @ts-nocheck
// Source: https://github.com/Dwolla/dwolla-typescript at 0c72e8f7b26db46f86ea7af7c10b38bbb5558134, src/funcs/accountsFundingSourcesList.ts
// Lines 62-83, 95-101, 114-139 copied verbatim; the closing lines are added. License: no license file at the sha.
async function $do(
  client: DwollaCore,
  request: operations.ListFundingSourcesRequest,
  options?: RequestOptions,
): Promise<
  [
    Result<
      models.FundingSources,
      | errors.ListFundingSourcesForbiddenDwollaV1HalJSONError
      | errors.ListFundingSourcesNotFoundDwollaV1HalJSONError
      | DwollaError
      | ResponseValidationError
      | ConnectionError
      | RequestAbortedError
      | RequestTimeoutError
      | InvalidRequestError
      | UnexpectedClientError
      | SDKValidationError
    >,
    APICall,
  ]
> {
  const pathParams = {
    id: encodeSimple("id", payload.id, {
      explode: false,
      charEncoding: "percent",
    }),
  };
  const path = pathToFunc("/accounts/{id}/funding-sources")(pathParams);
  const context = {
    options: client._options,
    baseURL: options?.serverURL ?? client._baseURL ?? "",
    operationID: "listFundingSources",
    oAuth2Scopes: [],

    resolvedSecurity: requestSecurity,

    securitySource: client._options.security,
    retryConfig: options?.retries
      || client._options.retryConfig
      || { strategy: "none" },
    retryCodes: options?.retryCodes || ["429", "500", "502", "503", "504"],
  };

  const requestRes = client._createRequest(context, {
    security: requestSecurity,
    method: "GET",
    baseURL: options?.serverURL,
    path: path,
    headers: headers,
    query: query,
    body: body,
    userAgent: client._options.userAgent,
    timeoutMs: options?.timeoutMs || client._options.timeoutMs || -1,
  }, options);
}
