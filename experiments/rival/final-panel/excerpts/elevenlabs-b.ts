export declare namespace AudioIsolationClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class AudioIsolationClient {
    protected readonly _options: NormalizedClientOptions<AudioIsolationClient.Options>;
    constructor(options?: AudioIsolationClient.Options);
    /**
     * Removes background noise from audio.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     */
    convert(request: Vendor.BodyAudioIsolationV1AudioIsolationPost, requestOptions?: AudioIsolationClient.RequestOptions): core.HttpResponsePromise<ReadableStream<Uint8Array>>;
    private __convert;
    /**
     * Returns a list of all your audio isolation generations.
     *
     * @param {Vendor.AudioIsolationListRequest} request
     * @param {AudioIsolationClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.audioIsolation.list({
     *         pageSize: 1,

export declare class BadRequestError extends errors.VendorError {
    constructor(body?: unknown, rawResponse?: core.RawResponse);
}
