<?php
// Source: https://github.com/ory/client-php at f26691609f1d4b9a0a153255c757fa65205b4366, lib/Api/ApiKeysApi.php
// (openapi-generator 7.17.0). Lines 29-36, 128-150, 799-806, 913-939 and 990-997 copied; docblocks, the
// required-parameter check, the response handling and the form-parameter branch are cut. License: Apache-2.0 (LICENSE).
namespace Ory\Client\Api;

use GuzzleHttp\Client;
use GuzzleHttp\ClientInterface;
use GuzzleHttp\Psr7\Request;
use Ory\Client\Configuration;
use Ory\Client\ObjectSerializer;

class ApiKeysApi
{
    protected $client;
    protected $config;

    public function __construct(
        ?ClientInterface $client = null,
        ?Configuration $config = null
    ) {
        $this->client = $client ?: new Client();
        $this->config = $config ?: Configuration::getDefaultConfiguration();
    }

    public function adminDeleteImportedApiKeyWithHttpInfo($keyId, string $contentType = 'application/json')
    {
        $request = $this->adminDeleteImportedApiKeyRequest($keyId, $contentType);
        $options = [];
        $response = $this->client->send($request, $options);
        return [null, $response->getStatusCode(), $response->getHeaders()];
    }

    public function adminDeleteImportedApiKeyRequest($keyId, string $contentType = 'application/json')
    {
        $resourcePath = '/v2alpha1/admin/importedApiKeys/{key_id}';
        $queryParams = [];
        $httpBody = '';
        // path params
        if ($keyId !== null) {
            $resourcePath = str_replace(
                '{' . 'key_id' . '}',
                ObjectSerializer::toPathValue($keyId),
                $resourcePath
            );
        }
        $headers = [];
        $operationHost = $this->config->getHost();
        $query = ObjectSerializer::buildQuery($queryParams);
        return new Request(
            'DELETE',
            $operationHost . $resourcePath . ($query ? "?{$query}" : ''),
            $headers,
            $httpBody
        );
    }
}
