import { normalizeClientOptionsWithAuth } from "./BaseClient.mjs";
import { FeesClient } from "./api/resources/fees/client/Client.mjs";
import { UsersClient } from "./api/resources/users/client/Client.mjs";
export class AcmeClient {
    constructor(options = {}) {
        this._options = normalizeClientOptionsWithAuth(options);
    }
    get fees() {
        var _a;
        return ((_a = this._fees) !== null && _a !== void 0 ? _a : (this._fees = new FeesClient(this._options)));
    }
    get users() {
        var _a;
        return ((_a = this._users) !== null && _a !== void 0 ? _a : (this._users = new UsersClient(this._options)));
    }
}
