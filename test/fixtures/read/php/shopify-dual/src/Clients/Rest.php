<?php
// Excerpt of Shopify/shopify-api-php@3c6a324dfd351cdfc43a6c7b2ef7e330c8c23634, MIT License,
// Copyright (c) 2021-present, Shopify Inc. src/Clients/Rest.php lines 5-11, 19-26 and 34-60,
// with the access-token checks and the response wrapper left out.

namespace Shopify\Clients;

class Rest extends Http
{
    public function __construct(string $domain, private ?string $accessToken = null)
    {
        parent::__construct($domain);
    }

    protected function request(string $path, string $method, $body = null, array $headers = [], array $query = [], ?int $tries = null)
    {
        $headers['X-Shopify-Access-Token'] = $this->accessToken;
        return parent::request($path, $method, $body, $headers, $query, $tries);
    }

    protected function getRequestPath(string $path): string
    {
        $path = parent::getRequestPath($path);
        $path = preg_replace("/\.json$/", "", $path) . ".json";
        $apiVersion = Context::$API_VERSION;
        if (strpos($path, "/admin") !== 0) {
            $path = "/admin/api/$apiVersion$path";
        }
        return $path;
    }
}
