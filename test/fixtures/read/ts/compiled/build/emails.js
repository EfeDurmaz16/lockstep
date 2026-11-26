"use strict";
// Synthetic. A compiled resource class.
Object.defineProperty(exports, "__esModule", { value: true });
exports.Emails = void 0;
class Emails {
    constructor(acme) {
        this.acme = acme;
    }
    send(payload) {
        return this.acme.fetchRequest("/emails", { method: "POST", body: JSON.stringify(payload) });
    }
}
exports.Emails = Emails;
