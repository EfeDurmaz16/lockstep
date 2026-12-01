// @ts-nocheck
// Source: https://github.com/ActiveCampaign/postmark.js at dc6e49a48eea1a1b3445258befa09e0365e60160, src/client/ServerClient.ts
// Lines 93, 193-196, 205-207, 216-218 copied verbatim, then the closing brace of the class. License: MIT.
export default class ServerClient extends BaseClient {
    public getBounces(filter: BounceFilteringParameters = new BounceFilteringParameters(), callback?: Callback<Bounces>): Promise<Bounces> {
        this.setDefaultPaginationValues(filter);
        return this.processRequestWithoutBody(ClientOptions.HttpMethod.GET, "/bounces", filter, callback);
    }
    public getBounce(id: number, callback?: Callback<Bounce>): Promise<Bounce> {
        return this.processRequestWithoutBody(ClientOptions.HttpMethod.GET, `/bounces/${id}`, {}, callback);
    }
    public getBounceDump(id: number, callback?: Callback<BounceDump>): Promise<BounceDump> {
        return this.processRequestWithoutBody(ClientOptions.HttpMethod.GET, `/bounces/${id}/dump`, {}, callback);
    }
}
