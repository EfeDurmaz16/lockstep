<?php
// Source: https://github.com/intercom/intercom-php at 97747bb186608a621f072ec3b76a5f55685cc037, src/Calls/CallsClient.php
// (Fern). Lines 3, 6, 11-13, 16, 18, 23, 34, 39, 151-163 and 202-214 copied; docblocks, the other methods and the
// response handling are cut, and the constructor and closing lines added. License: MIT (composer.json).
namespace Intercom\Calls;

use Intercom\Core\Client\RawClient;
use Intercom\Core\Json\JsonApiRequest;
use Intercom\Environments;
use Intercom\Core\Client\HttpMethod;
use Intercom\Calls\Requests\ShowCallRequest;
use Intercom\Calls\Requests\ShowCallRecordingRequest;

class CallsClient
{
    private array $options;

    private RawClient $client;

    public function __construct(RawClient $client, ?array $options = null)
    {
        $this->client = $client;
        $this->options = $options ?? [];
    }

    public function showCall(ShowCallRequest $request, ?array $options = null): ?Call
    {
        $options = array_merge($this->options, $options ?? []);
        $response = $this->client->sendRequest(
            new JsonApiRequest(
                baseUrl: $options['baseUrl'] ?? $this->client->options['baseUrl'] ?? Environments::UsProduction->value,
                path: "calls/" . RawClient::encodePathParam($request->getCallId()),
                method: HttpMethod::GET,
            ),
            $options,
        );
        return $response;
    }

    public function showCallRecording(ShowCallRecordingRequest $request, ?array $options = null): ?Call
    {
        $options = array_merge($this->options, $options ?? []);
        $response = $this->client->sendRequest(
            new JsonApiRequest(
                baseUrl: $options['baseUrl'] ?? $this->client->options['baseUrl'] ?? Environments::UsProduction->value,
                path: "calls/" . RawClient::encodePathParam($request->getCallId()) . "/recording",
                method: HttpMethod::GET,
            ),
            $options,
        );
        return $response;
    }
}
