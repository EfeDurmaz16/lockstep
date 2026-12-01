<?php
// Source: https://github.com/docusign/docusign-esign-php-client at b31ffbbb6e956bc7beb4955625def62e5e6bae60,
// src/Api/AccountsApi.php (Swagger Codegen 2.4.21, .swagger-codegen/VERSION copied as the marker). Lines 2054-2057,
// 2091-2098 and 2833-2884 copied; docblocks, headers, query options and the error handling are cut, the class
// lines added. License: MIT (LICENSE).
namespace DocuSign\eSign\Api;

use DocuSign\eSign\Client\ApiClient;

class AccountsApi
{
    protected ApiClient $apiClient;

    public function __construct(?ApiClient $apiClient = null)
    {
        $this->apiClient = $apiClient ?? new ApiClient();
    }

    public function updateResourcePath(string $resourcePath, string $baseName, string $paramName): string
    {
        return str_replace(
            "{" . $baseName . "}",
            $this->apiClient->getSerializer()->toPathValue($paramName),
            $resourcePath
        );
    }

    public function deleteWithHttpInfo($account_id, ?\DocuSign\eSign\Api\AccountsApi\DeleteOptions $options = null): array
    {
        // verify the required parameter 'account_id' is set
        if ($account_id === null) {
            throw new \InvalidArgumentException('Missing the required parameter $account_id when calling delete');
        }
        // parse inputs
        $resourcePath = "/v2.1/accounts/{accountId}";
        $httpBody = $_tempBody ?? ''; // $_tempBody is the method argument, if present
        $queryParams = $headerParams = $formParams = [];

        // path params
        if ($account_id !== null) {
            $resourcePath = self::updateResourcePath($resourcePath, "accountId", $account_id);
        }

        // default format to json
        $resourcePath = str_replace("{format}", "json", $resourcePath);

        list($response, $statusCode, $httpHeader) = $this->apiClient->callApi(
            $resourcePath,
            'DELETE',
            $queryParams,
            $httpBody,
            $headerParams,
            null,
            '/v2.1/accounts/{accountId}'
        );

        return [null, $statusCode, $httpHeader];
    }
}
