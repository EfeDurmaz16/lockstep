// @ts-nocheck
// Source: https://github.com/getbrevo/brevo-node at 4318c60e99e7426f293940a03918b7e61c6924da, src/api/resources/emailCampaigns/client/Client.ts
// Lines 19, 293-348 copied verbatim; the closing lines are added. License: no license file at the sha.
export class EmailCampaignsClient {
    private async __getEmailCampaign(
        request: Brevo.GetEmailCampaignRequest,
        requestOptions?: EmailCampaignsClient.RequestOptions,
    ): Promise<core.WithRawResponse<Brevo.GetEmailCampaignResponse>> {
        const { campaignId, statistics, excludeHtmlContent } = request;
        const _queryParams: Record<string, unknown> = {
            statistics: statistics != null ? statistics : undefined,
            excludeHtmlContent,
        };
        const _authRequest: core.AuthRequest = await this._options.authProvider.getAuthRequest();
        const _headers: core.Fetcher.Args["headers"] = mergeHeaders(
            _authRequest.headers,
            this._options?.headers,
            requestOptions?.headers,
        );
        const _response = await core.fetcher({
            url: core.url.join(
                (await core.Supplier.get(this._options.baseUrl)) ??
                    (await core.Supplier.get(this._options.environment)) ??
                    environments.BrevoEnvironment.Default,
                `emailCampaigns/${core.url.encodePathParam(campaignId, errors.BrevoError)}`,
            ),
            method: "GET",
            headers: _headers,
            queryString: core.url
                .queryBuilder()
                .addMany(_queryParams)
                .mergeAdditional(requestOptions?.queryParams)
                .build(),
            timeoutMs: (requestOptions?.timeoutInSeconds ?? this._options?.timeoutInSeconds ?? 60) * 1000,
            maxRetries: requestOptions?.maxRetries ?? this._options?.maxRetries,
            abortSignal: requestOptions?.abortSignal,
            fetchFn: this._options?.fetch,
            logging: this._options.logging,
        });
        if (_response.ok) {
            return { data: _response.body as Brevo.GetEmailCampaignResponse, rawResponse: _response.rawResponse };
        }

        if (_response.error.reason === "status-code") {
            switch (_response.error.statusCode) {
                case 400:
                    throw new Brevo.BadRequestError(_response.error.body as unknown, _response.rawResponse);
                case 404:
                    throw new Brevo.NotFoundError(_response.error.body as unknown, _response.rawResponse);
                default:
                    throw new errors.BrevoError({
                        statusCode: _response.error.statusCode,
                        body: _response.error.body,
                        rawResponse: _response.rawResponse,
                    });
            }
        }

        return handleNonStatusCodeError(_response.error, _response.rawResponse, "GET", "/emailCampaigns/{campaignId}");
    }
}
