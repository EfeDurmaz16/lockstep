"use strict";
// Synthetic.
Object.defineProperty(exports, "__esModule", { value: true });
exports.withBase = void 0;
const BASE_URL = "https://api.example.test";
function withBase(path) {
    return `${BASE_URL}${path}`;
}
exports.withBase = withBase;
