import type { BaseClientOptions, BaseRequestOptions } from "../../../../BaseClient.js";
import { type NormalizedClientOptionsWithAuth } from "../../../../BaseClient.js";
import * as core from "../../../../core/index.js";
import * as Natural from "../../../index.js";
export declare namespace PartiesClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class PartiesClient {
    protected readonly _options: NormalizedClientOptionsWithAuth<PartiesClient.Options>;
    constructor(options?: PartiesClient.Options);
        get(requestOptions?: PartiesClient.RequestOptions): core.HttpResponsePromise<Natural.MyPartyDetail>;
    private __get;
        update(request?: Natural.UpdMyPartyParams, requestOptions?: PartiesClient.RequestOptions): core.HttpResponsePromise<Natural.UpdMyParty>;
    private __update;
        listMembers(request?: Natural.ListMembersPartiesRequest, requestOptions?: PartiesClient.RequestOptions): Promise<core.Page<Natural.ListMembersPartiesResponseDataItem, Natural.ListMembersPartiesResponse>>;
        getCompliance(request: Natural.GetCompliancePartiesRequest, requestOptions?: PartiesClient.RequestOptions): core.HttpResponsePromise<Natural.GetCompliancePartiesResponse>;
    private __getCompliance;
        setHandle(request: Natural.SetHandlePartiesRequest, requestOptions?: PartiesClient.RequestOptions): core.HttpResponsePromise<Natural.SetHandlePartiesResponse>;
    private __setHandle;
        getLimits(requestOptions?: PartiesClient.RequestOptions): core.HttpResponsePromise<Natural.GetLimitsPartiesResponse>;
    private __getLimits;
        setLimits(request?: Natural.SetLimitsPartiesRequest, requestOptions?: PartiesClient.RequestOptions): core.HttpResponsePromise<Natural.SetLimitsPartiesResponse>;
    private __setLimits;
        disableLimits(requestOptions?: PartiesClient.RequestOptions): core.HttpResponsePromise<Natural.DisableLimitsPartiesResponse>;
    private __disableLimits;
        removeMember(request: Natural.RemoveMemberPartiesRequest, requestOptions?: PartiesClient.RequestOptions): core.HttpResponsePromise<Natural.RemoveMemberPartiesResponse>;
    private __removeMember;
}
