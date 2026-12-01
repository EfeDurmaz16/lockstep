<?php
// Source: https://github.com/Shopify/shopify-api-php at 3c6a324dfd351cdfc43a6c7b2ef7e330c8c23634, src/Rest/Base.php.
// Lines 5, 8-9, 19-20, 168-191, 206-212 and 233-262 copied (the $maxIds lines cut); the post and put arms, the response checks, the entity
// ids and the custom prefix are cut, the closing lines added. License: MIT (LICENSE).
namespace Shopify\Rest;

use Shopify\Auth\Session;
use Shopify\Clients\Rest;

abstract class Base extends stdClass
{
    protected static function request(
        string $httpMethod,
        string $operation,
        Session $session,
        array $ids = [],
        array $params = [],
        array $body = [],
        ?self $entity = null
    ): RestResponse {
        $path = static::getPath($httpMethod, $operation, $ids, $entity);

        $client = new Rest($session->getShop(), $session->getAccessToken());
        switch ($httpMethod) {
            case "get":
                $response = $client->get(
                    path: $path,
                    query: $params,
                );
                break;
            case "delete":
                $response = $client->delete(
                    path: $path,
                    query: $params,
                );
                break;
        }
        return $response;
    }

    private static function getPath(
        string $httpMethod,
        string $operation,
        array $ids,
        ?self $entity = null
    ): ?string {
        $match = null;
        foreach (static::$PATHS as $path) {
            if ($httpMethod !== $path["http_method"] || $operation !== $path["operation"]) {
                continue;
            }
            $match = preg_replace_callback(
                '/(<([^>]+)>)/',
                function ($matches) use ($ids) {
                    return $ids[$matches[2]];
                },
                (string) $path["path"]
            );
        }

        return $match;
    }
}
