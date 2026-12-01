// @ts-nocheck: a scanner fixture, read as text and never compiled.
// Synthetic. "/v1/comments/in/a/comment" must not be indexed.
import { Base } from "./base/client";
import type { Page } from "../pagination/page";
const STRIP = /["'`]\/v1\/regex/g;
/* "/v1/block/comment" */
export class Customers extends Base {
  retrieve(id: string) {
    return this.get(`/v1/customers/${id}`);
  }
  sources(id: string) {
    return this.request("/v1/customers/" + id + "/sources");
  }
  headers() {
    return { "Content-Type": "application/json", accept: "text/event-stream", when: "%Y/%m/%d", file: "lib/x.js", na: "N/A" };
  }
  links() {
    return ["https://docs.example.com/v1/guide/start", "https://api.example.com/v1/charges", "terminal/refunds"];
  }
}
