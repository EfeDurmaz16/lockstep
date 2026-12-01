<?php
// Excerpt of Shopify/shopify-api-php@3c6a324dfd351cdfc43a6c7b2ef7e330c8c23634, MIT License,
// Copyright (c) 2021-present, Shopify Inc. src/Rest/Base.php lines 5-9, 19-20, 168-195 and 233-267,
// with the get arm only and the error branches left out.

namespace Shopify\Rest;

use stdClass;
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
        }
        return $response;
    }

    private static function getPath(string $httpMethod, string $operation, array $ids, ?self $entity = null): ?string
    {
        $match = null;
        foreach (static::$PATHS as $path) {
            if ($httpMethod !== $path["http_method"] || $operation !== $path["operation"]) {
                continue;
            }
            $urlIds = $ids;
            $match = preg_replace_callback(
                '/(<([^>]+)>)/',
                function ($matches) use ($urlIds) {
                    return $urlIds[$matches[2]];
                },
                (string) $path["path"]
            );
        }
        return $match;
    }
}
