<?php
// Excerpt of Shopify/shopify-api-php@3c6a324dfd351cdfc43a6c7b2ef7e330c8c23634, MIT License,
// Copyright (c) 2021-present, Shopify Inc. src/Rest/Admin2022_04/AbandonedCheckout.php lines 7-12,
// 65-68 and 84-99, with the class line written for the excerpt; doc comments left out.

declare(strict_types=1);

namespace Shopify\Rest\Admin2022_04;

use Shopify\Auth\Session;
use Shopify\Rest\Base;

class AbandonedCheckout extends Base
{
    protected static array $PATHS = [
        ["http_method" => "get", "operation" => "checkouts", "ids" => [], "path" => "checkouts.json"],
        ["http_method" => "get", "operation" => "checkouts", "ids" => [], "path" => "checkouts.json"]
    ];

    public static function checkouts(
        Session $session,
        array $urlIds = [],
        array $params = []
    ): ?array {
        $response = parent::request(
            "get",
            "checkouts",
            $session,
            [],
            $params,
            [],
        );

        return $response->getDecodedBody();
    }
}
