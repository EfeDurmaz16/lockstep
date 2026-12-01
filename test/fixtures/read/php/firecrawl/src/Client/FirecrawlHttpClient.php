<?php
// Source: https://github.com/firecrawl/firecrawl-php at 992a68f908526ae7e3c62eaee81618c6e203e35e,
// src/Client/FirecrawlHttpClient.php. Lines 5, 11-12, 15, 20-40, 47-50, 65-68, 80-85, 93-96, 98-100 and 106 copied;
// docblocks, headers, retries and error handling are cut, the closing lines added. License: MIT (composer.json).
namespace Firecrawl\Client;

use GuzzleHttp\Client as GuzzleClient;
use GuzzleHttp\ClientInterface;
use GuzzleHttp\RequestOptions;

final class FirecrawlHttpClient
{
    private readonly ClientInterface $httpClient;
    private readonly string $baseUrl;

    public function __construct(
        private readonly string $apiKey,
        string $baseUrl,
        float $timeoutSeconds,
        private readonly int $maxRetries,
        private readonly float $backoffFactor,
        ?ClientInterface $httpClient = null,
    ) {
        $this->baseUrl = rtrim($baseUrl, '/');

        $this->httpClient = $httpClient ?? new GuzzleClient([
            RequestOptions::TIMEOUT => $timeoutSeconds,
            RequestOptions::CONNECT_TIMEOUT => min($timeoutSeconds, 30),
            RequestOptions::HTTP_ERRORS => false,
        ]);
    }

    public function post(string $path, array $body, array $extraHeaders = []): array
    {
        return $this->request('POST', $this->baseUrl . $path, $body, $extraHeaders);
    }

    public function delete(string $path): array
    {
        return $this->request('DELETE', $this->baseUrl . $path);
    }

    private function request(
        string $method,
        string $url,
        array $body = [],
        array $extraHeaders = [],
    ): array {
        $options = [
            RequestOptions::HTTP_ERRORS => false,
        ];

        if ($method === 'POST' && $body !== []) {
            $options[RequestOptions::JSON] = $body;
        }

        $response = $this->httpClient->request($method, $url, $options);
        return json_decode((string) $response->getBody(), true);
    }
}
