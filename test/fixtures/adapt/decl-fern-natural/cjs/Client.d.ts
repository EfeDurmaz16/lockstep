import { AgentsClient } from "./api/resources/agents/client/Client.js";
import { PartiesClient } from "./api/resources/parties/client/Client.js";
import { WalletsClient } from "./api/resources/wallets/client/Client.js";
import type { BaseClientOptions, BaseRequestOptions } from "./BaseClient.js";
import { type NormalizedClientOptionsWithAuth } from "./BaseClient.js";
import * as core from "./core/index.js";
export declare namespace NaturalClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class NaturalClient {
    protected readonly _options: NormalizedClientOptionsWithAuth<NaturalClient.Options>;
    protected _agents: AgentsClient | undefined;
    protected _parties: PartiesClient | undefined;
    protected _wallets: WalletsClient | undefined;
    constructor(options?: NaturalClient.Options);
    get agents(): AgentsClient;
    get parties(): PartiesClient;
    get wallets(): WalletsClient;
    fetch(input: Request | string | URL, init?: RequestInit, requestOptions?: core.PassthroughRequest.RequestOptions): Promise<Response>;
}
