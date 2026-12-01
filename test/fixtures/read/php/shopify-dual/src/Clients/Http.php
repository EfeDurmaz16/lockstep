<?php
// Excerpt of Shopify/shopify-api-php@3c6a324dfd351cdfc43a6c7b2ef7e330c8c23634, MIT License,
// Copyright (c) 2021-present, Shopify Inc. src/Clients/Http.php lines 5-15, 48-57, 163-217 and 240-247,
// with the user agent, body, retry and logging code left out.

namespace Shopify\Clients;

use GuzzleHttp\Psr7\Request;
use GuzzleHttp\Psr7\Uri;
use Shopify\Context;

class Http
{
    public const METHOD_GET = 'GET';

    public function __construct(private string $domain)
    {
    }

    public function get(string $path, array $headers = [], array $query = [], ?int $tries = null): HttpResponse
    {
        return $this->request(
            path: $path,
            method: self::METHOD_GET,
            headers: $headers,
            query: $query,
            tries: $tries,
        );
    }

    protected function request(string $path, string $method, $body = null, array $headers = [], array $query = [], ?int $tries = null)
    {
        $client = Context::$HTTP_CLIENT_FACTORY->client();
        $query = preg_replace("/%5B[0-9]+%5D/", "%5B%5D", http_build_query($query));
        $url = (new Uri())
            ->withScheme('https')
            ->withHost($this->domain)
            ->withPath($this->getRequestPath($path))
            ->withQuery($query);
        $request = new Request($method, $url, $headers);
        $response = HttpResponse::fromResponse($client->sendRequest($request));
        return $response;
    }

    protected function getRequestPath(string $path): string
    {
        if (strpos($path, '/') !== 0) {
            $path = "/$path";
        }
        return $path;
    }
}
