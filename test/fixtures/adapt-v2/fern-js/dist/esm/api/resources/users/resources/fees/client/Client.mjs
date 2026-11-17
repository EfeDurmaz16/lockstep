var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    return new (P || (P = Promise))(function (resolve, reject) {
        function step(result) { result.done ? resolve(result.value) : Promise.resolve(result.value).then((v) => step(generator.next(v)), reject); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
import * as core from "../../../../../../core/index.mjs";

export class FeesClient {
    constructor(options = {}) {
        this._options = options;
    }

    list(request, requestOptions) {
        return this.__list(request, requestOptions);
    }
    __list(request, requestOptions) {
        return __awaiter(this, void 0, void 0, function* () {
            const { userId } = request !== null && request !== void 0 ? request : {};
            const _response = yield core.fetcher({
                url: core.url.join(this._options.baseUrl, `users/${core.url.encodePathParam(userId)}/fees`),
                method: "GET",
                headers: this._options.headers,
            });
            if (_response.ok) {
                return { data: _response.body };
            }
            return core.handleNonStatusCodeError(_response.error, undefined, "GET", "/users/{userId}/fees");
        });
    }
}
