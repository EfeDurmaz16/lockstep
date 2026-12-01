<?php
// Source: https://github.com/ory/client-php at f26691609f1d4b9a0a153255c757fa65205b4366, lib/ObjectSerializer.php
// (openapi-generator 7.17.0). Lines 156-159, 337-346 and 554-558 copied; buildQuery is cut after its guard.
// License: Apache-2.0 (LICENSE).
namespace Ory\Client;

class ObjectSerializer
{
    public static function toPathValue($value)
    {
        return rawurlencode(self::toString($value));
    }

    public static function toString($value)
    {
        if ($value instanceof \DateTime) { // datetime in ISO8601 format
            return $value->format(self::$dateTimeFormat);
        } elseif (is_bool($value)) {
            return $value ? 'true' : 'false';
        } else {
            return (string) $value;
        }
    }

    public static function buildQuery(array $params, $encoding = PHP_QUERY_RFC3986): string
    {
        if (!$params) {
            return '';
        }
        return http_build_query($params, '', '&', $encoding);
    }
}
