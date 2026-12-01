<?php
// Source: https://github.com/getbrevo/brevo-php at bca763842f77608ef6b4336f1f47c9ead9a8fb81, src/Core/Client/HttpMethod.php
// (Fern 2.21.0), copied whole. License: MIT (composer.json).

namespace Brevo\Core\Client;

enum HttpMethod
{
    case GET;
    case POST;
    case PUT;
    case PATCH;
    case DELETE;
    case HEAD;
}
