<?php
// Shape of https://github.com/getbrevo/brevo-php at bca763842f77608ef6b4336f1f47c9ead9a8fb81 (the same Fern runtime file intercom-php ships, namespace renamed), src/Core/Client/BaseApiRequest.php
// (Fern 2.21.0), copied whole without its docblock. License: MIT (composer.json).

namespace Intercom\Core\Client;

abstract class BaseApiRequest
{
    public function __construct(
        public readonly string      $baseUrl,
        public readonly string      $path,
        public readonly HttpMethod  $method,
        public readonly array       $headers = [],
        public readonly array       $query = [],
    ) {
    }
}
