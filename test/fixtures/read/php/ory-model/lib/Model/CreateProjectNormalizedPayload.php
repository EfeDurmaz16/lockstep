<?php
// Excerpt of ory/client-php@f26691609f1d4b9a0a153255c757fa65205b4366, Apache License 2.0.
// lib/Model/CreateProjectNormalizedPayload.php lines 30-34, 1077-1080, 1108-1111, 2321-2323, 2415-2422 and
// the setIfExists body (lines 2655-2662); the $container and $openAPINullables lines are written for the
// excerpt; the other setIfExists lines and the accessors are left out.

namespace Ory\Client\Model;

use \ArrayAccess;
use \Ory\Client\ObjectSerializer;

class CreateProjectNormalizedPayload implements ModelInterface, ArrayAccess, \JsonSerializable
{
    protected $container = [];
    protected static array $openAPINullables = ['kratosCourierHttpRequestConfigBody' => true];

    protected static function openAPINullables(): array
    {
        return self::$openAPINullables;
    }

    public static function isNullable(string $property): bool
    {
        return self::openAPINullables()[$property] ?? false;
    }

    public function __construct(?array $data = null)
    {
        $this->setIfExists('accountExperienceContactUrl', $data ?? [], null);
        $this->setIfExists('kratosCourierHttpRequestConfigAuthBasicAuthUser', $data ?? [], null);
        $this->setIfExists('kratosCourierHttpRequestConfigAuthType', $data ?? [], 'empty (no authentication)');
        $this->setIfExists('kratosCourierHttpRequestConfigBody', $data ?? [], null);
        $this->setIfExists('kratosCourierHttpRequestConfigHeaders', $data ?? [], null);
        $this->setIfExists('kratosCourierHttpRequestConfigMethod', $data ?? [], 'POST');
        $this->setIfExists('kratosCourierHttpRequestConfigUrl', $data ?? [], null);
        $this->setIfExists('kratosCourierSmtpConnectionUri', $data ?? [], null);
        $this->setIfExists('kratosCourierSmtpFromAddress', $data ?? [], null);
    }

    private function setIfExists(string $variableName, array $fields, $defaultValue): void
    {
        if (self::isNullable($variableName) && array_key_exists($variableName, $fields) && is_null($fields[$variableName])) {
            $this->openAPINullablesSetToNull[] = $variableName;
        }

        $this->container[$variableName] = $fields[$variableName] ?? $defaultValue;
    }
}
