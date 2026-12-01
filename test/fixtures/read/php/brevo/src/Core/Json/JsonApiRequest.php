<?php
// Source: https://github.com/getbrevo/brevo-php at bca763842f77608ef6b4336f1f47c9ead9a8fb81, src/Core/Json/JsonApiRequest.php
// (Fern 2.21.0), copied whole without its docblock. License: MIT (composer.json).

namespace Brevo\Core\Json;

use Brevo\Core\Client\BaseApiRequest;
use Brevo\Core\Client\HttpMethod;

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
