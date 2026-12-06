// A tiny stand-in for resend-node, written for the docs model tests: a client class whose fields are
// resources, each method sending one request. Not the real package.
export class Resend {
  readonly emails = new Emails(this);
  readonly segments = new Segments(this);
  constructor(readonly key?: string) {}

  async post(path: string, body: unknown): Promise<unknown> {
    return fetch(`https://api.resend.com${path}`, { method: "POST", body: JSON.stringify(body) });
  }

  async get(path: string): Promise<unknown> {
    return fetch(`https://api.resend.com${path}`, { method: "GET" });
  }
}

export class Emails {
  constructor(private readonly resend: Resend) {}

  async send(payload: { from: string; to: string[]; subject: string; html?: string }): Promise<unknown> {
    return this.resend.post("/emails", payload);
  }

  async get(id: string): Promise<unknown> {
    return this.resend.get(`/emails/${id}`);
  }
}

export class Segments {
  constructor(private readonly resend: Resend) {}

  async list(): Promise<unknown> {
    return this.resend.get("/segments");
  }
}
