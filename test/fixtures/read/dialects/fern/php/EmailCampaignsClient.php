<?php
// Source: https://github.com/getbrevo/brevo-php at bca763842f77608ef6b4336f1f47c9ead9a8fb81, src/EmailCampaigns/EmailCampaignsClient.php
// Lines 31-32, 297-335 copied verbatim; the closing lines are added. License: MIT (composer.json).
class EmailCampaignsClient implements EmailCampaignsClientInterface
{
    public function getEmailCampaign(int $campaignId, GetEmailCampaignRequest $request = new GetEmailCampaignRequest(), ?array $options = null): ?GetEmailCampaignResponse
    {
        $options = array_merge($this->options, $options ?? []);
        $query = [];
        if ($request->statistics != null) {
            $query['statistics'] = $request->statistics;
        }
        if ($request->excludeHtmlContent != null) {
            $query['excludeHtmlContent'] = $request->excludeHtmlContent;
        }
        try {
            $response = $this->client->sendRequest(
                new JsonApiRequest(
                    baseUrl: $options['baseUrl'] ?? $this->client->options['baseUrl'] ?? Environments::Default_->value,
                    path: "emailCampaigns/{$campaignId}",
                    method: HttpMethod::GET,
                    query: $query,
                ),
                $options,
            );
            $statusCode = $response->getStatusCode();
            if ($statusCode >= 200 && $statusCode < 400) {
                $json = $response->getBody()->getContents();
                if (empty($json)) {
                    return null;
                }
                return GetEmailCampaignResponse::fromJson($json);
            }
        } catch (JsonException $e) {
            throw new BrevoException(message: "Failed to deserialize response: {$e->getMessage()}", previous: $e);
        } catch (ClientExceptionInterface $e) {
            throw new BrevoException(message: $e->getMessage(), previous: $e);
        }
        throw new BrevoApiException(
            message: 'API request failed',
            statusCode: $statusCode,
            body: $response->getBody()->getContents(),
        );
    }
}
