<?php
// Source: https://github.com/intercom/intercom-php at 97747bb186608a621f072ec3b76a5f55685cc037, src/Core/Client/RawClient.php
// (Fern). Lines 1-3, 19, 81-91 and 256-276 copied; the request builder, docblocks and the other members are cut and
// the closing lines added. License: MIT (composer.json).
namespace Intercom\Core\Client;

class RawClient
{
    public function sendRequest(
        BaseApiRequest $request,
        ?array         $options = null,
    ): ResponseInterface {
        $opts = $options ?? [];
        $httpRequest = $this->buildRequest($request, $opts);
        return $this->client->send($httpRequest, null, null);
    }

    /**
     * Percent-encodes a value for use inside a single URL path segment.
     */
    public static function encodePathParam(mixed $value): string
    {
        if (is_bool($value)) {
            return $value ? 'true' : 'false';
        }
        if (is_null($value)) {
            return '';
        }
        if (is_scalar($value)) {
            return rawurlencode((string)$value);
        }
        if (is_object($value) && method_exists($value, '__toString')) {
            return rawurlencode((string)$value);
        }
        return rawurlencode(JsonEncoder::encode($value));
    }
}
