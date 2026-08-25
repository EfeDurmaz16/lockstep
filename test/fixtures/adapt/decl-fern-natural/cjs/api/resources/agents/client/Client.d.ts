import type { BaseClientOptions, BaseRequestOptions } from "../../../../BaseClient.js";
import { type NormalizedClientOptionsWithAuth } from "../../../../BaseClient.js";
import * as core from "../../../../core/index.js";
import * as Natural from "../../../index.js";
export declare namespace AgentsClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class AgentsClient {
    protected readonly _options: NormalizedClientOptionsWithAuth<AgentsClient.Options>;
    constructor(options?: AgentsClient.Options);
        list(request?: Natural.ListAgentsRequest, requestOptions?: AgentsClient.RequestOptions): Promise<core.Page<Natural.ListAgentsResponseDataItem, Natural.Agent>>;
        create(request: Natural.NewAgentParams, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.NewAgent>;
    private __create;
        get(request: Natural.GetAgentsRequest, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.AgentDetail>;
    private __get;
        remove(request: Natural.RemoveAgentsRequest, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.DelAgent>;
    private __remove;
        update(request: Natural.UpdAgentParams, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.UpdAgent>;
    private __update;
        listCustomers(request: Natural.ListCustomersAgentsRequest, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.ListCustomersAgentsResponse>;
    private __listCustomers;
        createCustomer(request: Natural.CreateCustomerAgentsRequest, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.CreateCustomerAgentsResponse>;
    private __createCustomer;
        removeCustomer(request: Natural.RemoveCustomerAgentsRequest, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.RemoveCustomerAgentsResponse>;
    private __removeCustomer;
        listInvitations(request?: Natural.ListInvitationsAgentsRequest, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.ListInvitationsAgentsResponse>;
    private __listInvitations;
        revokeInvitation(request: Natural.RevokeInvitationAgentsRequest, requestOptions?: AgentsClient.RequestOptions): core.HttpResponsePromise<Natural.RevokeInvitationAgentsResponse>;
    private __revokeInvitation;
}
