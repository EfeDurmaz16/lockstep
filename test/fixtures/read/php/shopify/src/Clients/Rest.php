<?php
// Source: https://github.com/Shopify/shopify-api-php at 3c6a324dfd351cdfc43a6c7b2ef7e330c8c23634, src/Clients/Http.php
// (class Http, which Rest extends; here named Rest so Base.php's `new Rest` reaches it). Lines 5-13, 17-20, 48-57,
// 137-146, 163-175, 186-196 and 217 copied; the retry loop, the user agent and the body are cut, the closing
// lines added. License: MIT (LICENSE).
namespace Shopify\Clients;

use Psr\Http\Client\ClientExceptionInterface;
use GuzzleHttp\Psr7\Request;
use GuzzleHttp\Psr7\Uri;
use Shopify\Context;

class Rest
{
    public const METHOD_GET = 'GET';
    public const METHOD_DELETE = 'DELETE';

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

    public function delete(string $path, array $headers = [], array $query = [], ?int $tries = null): HttpResponse
    {
        return $this->request(
            path: $path,
            method: self::METHOD_DELETE,
            headers: $headers,
            query: $query,
            tries: $tries,
        );
    }

    protected function request(
        string $path,
        string $method,
        $body = null,
        array $headers = [],
        array $query = [],
        ?int $tries = null
    ) {
        $client = Context::$HTTP_CLIENT_FACTORY->client();

        $url = (new Uri())
            ->withScheme('https')
            ->withHost($this->domain)
            ->withPath($this->getRequestPath($path))
            ->withQuery($query);

        $request = new Request($method, $url, $headers);

        return HttpResponse::fromResponse($client->sendRequest($request));
    }
}
