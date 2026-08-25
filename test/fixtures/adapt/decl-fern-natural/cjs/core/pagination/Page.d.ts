import type { HttpResponsePromise, RawResponse } from "../fetcher/index.js";
export declare class Page<T, R = unknown> implements AsyncIterable<T> {
    data: T[];
    rawResponse: RawResponse;
    response: R;
    private _hasNextPage;
    private getItems;
    private loadNextPage;
    constructor({ response, rawResponse, hasNextPage, getItems, loadPage, }: {
        response: R;
        rawResponse: RawResponse;
        hasNextPage: (response: R) => boolean;
        getItems: (response: R) => T[];
        loadPage: (response: R) => HttpResponsePromise<R>;
    });
        getNextPage(): Promise<this>;
        hasNextPage(): boolean;
    private iterMessages;
    [Symbol.asyncIterator](): AsyncIterator<T, void, unknown>;
}
