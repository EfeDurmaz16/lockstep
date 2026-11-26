// File generated from our OpenAPI spec by Stainless. See CONTRIBUTING.md for details.
export class Files {
  constructor(private readonly client: { get(path: string): Promise<unknown>; post(path: string, body: unknown): Promise<unknown> }) {}
  list() {
    return this.client.get("/files");
  }
  create(body: unknown) {
    return this.client.post("/files", body);
  }
  content(fileId: string) {
    return this.client.get(`/files/${fileId}/content`);
  }
}
