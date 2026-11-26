"use strict";
// Synthetic. What tsc emits for a CommonJS build: defineProperty re-exports, __exportStar,
// downlevelled async methods and (0, f)(x) calls to imported functions.
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) { return new P(function () {}); };
var __exportStar = (this && this.__exportStar) || function (m, exports) {};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Acme = void 0;
const emails_1 = require("./emails");
const paths_1 = require("./paths");
class Acme {
    constructor(key) {
        this.key = key;
        this.emails = new emails_1.Emails(this);
    }
    fetchRequest(path, options) {
        return __awaiter(this, void 0, void 0, function* () {
            const url = (0, paths_1.withBase)(path);
            const response = yield fetch(url, options);
            return response.json();
        });
    }
}
exports.Acme = Acme;
Object.defineProperty(exports, "Emails", { enumerable: true, get: function () { return emails_1.Emails; } });
Object.defineProperty(exports, "Lazy", { enumerable: true, get: function () { return require("./lazy").Lazy; } });
__exportStar(require("./types"), exports);
