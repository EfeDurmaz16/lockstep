<?php
// Source: https://github.com/getbrevo/brevo-php at bca763842f77608ef6b4336f1f47c9ead9a8fb81, src/Account/AccountClient.php
// (Fern 2.21.0). Lines 3-12, 18, 29-34, 46-52, 99-108, 168-195 copied; docblocks and the response handling are
// cut and the closing lines added. The repository root holds .fernignore (copied here as the marker). License: MIT (composer.json).
namespace Brevo\Account;

use Brevo\Core\Client\RawClient;
use Brevo\Core\Json\JsonApiRequest;
use Brevo\Environments;
use Brevo\Core\Client\HttpMethod;

class AccountClient
{
    private array $options;

    private RawClient $client;

    public function __construct(
        RawClient $client,
        ?array $options = null,
    ) {
        $this->client = $client;
        $this->options = $options ?? [];
    }

    public function getAccount(?array $options = null): ?GetAccountResponse
    {
        $options = array_merge($this->options, $options ?? []);
        $response = $this->client->sendRequest(
            new JsonApiRequest(
                baseUrl: $options['baseUrl'] ?? $this->client->options['baseUrl'] ?? Environments::Default_->value,
                path: "account",
                method: HttpMethod::GET,
            ),
            $options,
        );
        return GetAccountResponse::fromJson($response->getBody()->getContents());
    }

    public function getAccountActivity(GetAccountActivityRequest $request = new GetAccountActivityRequest(), ?array $options = null): ?GetAccountActivityResponse
    {
        $options = array_merge($this->options, $options ?? []);
        $query = [];
        if ($request->startDate != null) {
            $query['startDate'] = $request->startDate;
        }
        $response = $this->client->sendRequest(
            new JsonApiRequest(
                baseUrl: $options['baseUrl'] ?? $this->client->options['baseUrl'] ?? Environments::Default_->value,
                path: "organization/activities",
                method: HttpMethod::GET,
                query: $query,
            ),
            $options,
        );
        return GetAccountActivityResponse::fromJson($response->getBody()->getContents());
    }
}
