import { Client } from "./client";
import { HistoryOptions, PaginationParameters } from "./interfaces/request";

export class User {
  constructor(private client: Client) {}

  get() {
    return this.client.get("/user");
  }

  getForms(pagination?: PaginationParameters) {
    return this.client.get("/user/forms", {
      params: {
        ...pagination,
      },
    });
  }

  getHistory(options?: HistoryOptions) {
    return this.client.postForm("/user/history", options);
  }

  logout() {
    return this.client.get("/v1/user/logout");
  }
}
