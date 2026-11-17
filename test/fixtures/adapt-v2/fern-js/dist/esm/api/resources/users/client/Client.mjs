var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    return new (P || (P = Promise))(function (resolve, reject) {
        function step(result) { result.done ? resolve(result.value) : Promise.resolve(result.value).then((v) => step(generator.next(v)), reject); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
import * as core from "../../../../core/index.mjs";
import { FeesClient } from "../resources/fees/client/Client.mjs";
export class UsersClient {
    constructor(options = {}) {
        this._options = options;
    }
    get fees() {
        var _a;
        return ((_a = this._fees) !== null && _a !== void 0 ? _a : (this._fees = new FeesClient(this._options)));
    }
    retrieve(request, requestOptions) {
        return this.__retrieve(request, requestOptions);
    }
    __retrieve(request, requestOptions) {
        return __awaiter(this, void 0, void 0, function* () {
            const { id } = request !== null && request !== void 0 ? request : {};
            const _response = yield core.fetcher({
                url: core.url.join(this._options.baseUrl, `users/${core.url.encodePathParam(id)}`),
                method: "GET",
                headers: this._options.headers,
            });
            if (_response.ok) {
                return { data: _response.body };
            }
            return core.handleNonStatusCodeError(_response.error, undefined, "GET", "/users/{id}");
        });
    }
}
