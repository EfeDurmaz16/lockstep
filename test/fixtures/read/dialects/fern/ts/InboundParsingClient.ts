// @ts-nocheck
// Source: https://github.com/getbrevo/brevo-node at 4318c60e99e7426f293940a03918b7e61c6924da, src/api/resources/inboundParsing/client/Client.ts
// Lines 18, 194-221 copied verbatim; the closing lines are added. License: no license file at the sha.
export class InboundParsingClient {
    private async __getInboundEmailAttachment(
        request: Brevo.GetInboundEmailAttachmentRequest,
        requestOptions?: InboundParsingClient.RequestOptions,
    ): Promise<core.WithRawResponse<core.BinaryResponse>> {
        const { downloadToken } = request;
        const _authRequest: core.AuthRequest = await this._options.authProvider.getAuthRequest();
        const _headers: core.Fetcher.Args["headers"] = mergeHeaders(
            _authRequest.headers,
            this._options?.headers,
            requestOptions?.headers,
        );
        const _response = await core.fetcher<core.BinaryResponse>({
            url: core.url.join(
                (await core.Supplier.get(this._options.baseUrl)) ??
                    (await core.Supplier.get(this._options.environment)) ??
                    environments.BrevoEnvironment.Default,
                `inbound/attachments/${core.url.encodePathParam(downloadToken, errors.BrevoError)}`,
            ),
            method: "GET",
            headers: _headers,
            queryString: core.url.queryBuilder().mergeAdditional(requestOptions?.queryParams).build(),
            responseType: "binary-response",
            timeoutMs: (requestOptions?.timeoutInSeconds ?? this._options?.timeoutInSeconds ?? 60) * 1000,
            maxRetries: requestOptions?.maxRetries ?? this._options?.maxRetries,
            abortSignal: requestOptions?.abortSignal,
            fetchFn: this._options?.fetch,
            logging: this._options.logging,
        });
    }
}
