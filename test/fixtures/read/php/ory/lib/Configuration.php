<?php
// Source: https://github.com/ory/client-php at f26691609f1d4b9a0a153255c757fa65205b4366, lib/Configuration.php
// (openapi-generator 7.17.0). Lines 29, 41, 97, 312-315 and 462-469 copied; the other settings are cut.
// License: Apache-2.0 (LICENSE).
namespace Ory\Client;

class Configuration
{
    private static $defaultConfiguration;

    protected $host = 'https://playground.projects.oryapis.com';

    public function getHost()
    {
        return $this->host;
    }

    public static function getDefaultConfiguration()
    {
        if (self::$defaultConfiguration === null) {
            self::$defaultConfiguration = new Configuration();
        }

        return self::$defaultConfiguration;
    }
}
