<?php
// Source: https://github.com/firecrawl/firecrawl-php at 992a68f908526ae7e3c62eaee81618c6e203e35e,
// src/Client/FirecrawlClient.php. Lines 5, 32, 41-46, 103-113 and 144-149 copied; the other operations and the
// factory methods are cut, the closing line added. License: MIT (composer.json).
namespace Firecrawl\Client;

final class FirecrawlClient
{
    private readonly FirecrawlHttpClient $http;

    private function __construct(FirecrawlHttpClient $http)
    {
        $this->http = $http;
    }

    public function scrape(string $url, ?ScrapeOptions $options = null): Document
    {
        $body = ['url' => $url];
        if ($options !== null) {
            $body = array_merge($body, $options->toArray());
        }

        $response = $this->http->post('/v2/scrape', $body);

        return Document::fromArray($response['data'] ?? $response);
    }

    public function stopInteractiveBrowser(string $jobId): BrowserDeleteResponse
    {
        return BrowserDeleteResponse::fromArray(
            $this->http->delete("/v2/scrape/{$jobId}/interact"),
        );
    }
}
