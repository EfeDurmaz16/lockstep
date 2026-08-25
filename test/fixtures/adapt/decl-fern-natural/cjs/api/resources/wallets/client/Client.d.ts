import type { BaseClientOptions, BaseRequestOptions } from "../../../../BaseClient.js";
import { type NormalizedClientOptionsWithAuth } from "../../../../BaseClient.js";
import * as core from "../../../../core/index.js";
import * as Natural from "../../../index.js";
export declare namespace WalletsClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class WalletsClient {
    protected readonly _options: NormalizedClientOptionsWithAuth<WalletsClient.Options>;
    constructor(options?: WalletsClient.Options);
        list(request?: Natural.ListWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.Wallet>;
    private __list;
        create(request: Natural.CreateWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.CreateWalletsResponse>;
    private __create;
        get(request: Natural.GetWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.WalletDetail>;
    private __get;
        update(request: Natural.UpdateWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.UpdateWalletsResponse>;
    private __update;
        setDefault(request: Natural.SetDefaultWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.SetDefaultWalletsResponse>;
    private __setDefault;
        freeze(request: Natural.FreezeWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.FreezeWalletsResponse>;
    private __freeze;
        unfreeze(request: Natural.UnfreezeWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.UnfreezeWalletsResponse>;
    private __unfreeze;
        listAgents(request: Natural.ListAgentsWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.ListAgentsWalletsResponse>;
    private __listAgents;
        attachAgent(request: Natural.AttachAgentWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.AttachAgentWalletsResponse>;
    private __attachAgent;
        setAgentDefaultWallet(request: Natural.SetAgentDefaultWalletWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.SetAgentDefaultWalletWalletsResponse>;
    private __setAgentDefaultWallet;
        detachAgent(request: Natural.DetachAgentWalletsRequest, requestOptions?: WalletsClient.RequestOptions): core.HttpResponsePromise<Natural.DetachAgentWalletsResponse>;
    private __detachAgent;
}
