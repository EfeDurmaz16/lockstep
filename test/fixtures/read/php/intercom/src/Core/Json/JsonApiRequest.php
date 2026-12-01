<?php
// Shape of https://github.com/getbrevo/brevo-php at bca763842f77608ef6b4336f1f47c9ead9a8fb81 (the same Fern runtime file intercom-php ships, namespace renamed), src/Core/Json/JsonApiRequest.php
// (Fern 2.21.0), copied whole without its docblock. License: MIT (composer.json).

namespace Intercom\Core\Json;

use Intercom\Core\Client\BaseApiRequest;
use Intercom\Core\Client\HttpMethod;

class JsonApiRequest extends BaseApiRequest
{
    public function __construct(
        string $baseUrl,
        string $path,
        HttpMethod $method,
        array $headers = [],
        array $query = [],
        public readonly mixed $body = null
    ) {
        parent::__construct($baseUrl, $path, $method, $headers, $query);
    }
}
