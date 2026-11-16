import { Client } from "./client";

const formPath = (formId: string) => `/form/${formId}`;

export class Form {
  constructor(private client: Client) {}

  get(formId: string) {
    return this.client.get(formPath(formId));
  }

  getQuestions(formId: string, query?: string) {
    const url = query ? `/form/${formId}/questions?${query}` : `/form/${formId}/questions`;
    return this.client.get(url);
  }

  createWebhook(formId: string, webhookURL: string) {
    return this.client.postForm(`${formPath(formId)}/webhooks`, { webhookURL });
  }

  delete(formId: string) {
    return this.client.delete("/form/" + formId);
  }

  // The path comes from the caller, so it cannot be read statically.
  raw(pathFromCaller: () => string) {
    return this.client.get(pathFromCaller());
  }
}
